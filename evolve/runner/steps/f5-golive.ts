// Evolution step 15, F5 (S15-R7), the go-live preparation. For the commit at refs/heads/<incoming ref> of the agent repo it runs four checks
// (the runner is idle or in a cycle; live and evolve/main are ancestors of the staged commit; the newest live change has its outcome line; the
// golive* tmux sessions are listed, never a failure) and builds the one line the controller pastes (the format is S15-R7's, byte for byte).
// F5 only READS: it never runs the line, never stages, never creates a ref. It writes one F5 event (summary: check_runner, check_merged,
// check_outcome, check_sessions, stale, sha12; the line in textMd) and, when the event is recorded, a small state file in the step's own directory.
//
// stale: the previous run's (live, evolve/main, staged) triple is kept in <steps dir>/<n>/golive.state (JSON; not *.json, so the step scrubber's
// union never reads it; written only after the event was stored). The new event is `stale` when the staged ref changed, or when live or evolve/main
// moved and the pair is no longer both ancestors of the staged commit: the line the owner copied before is out of date and must be copied again.
// Every external read (axion-guard status via GUARD_BIN, git, tmux, the runner lock, the state file) goes through `GoliveIo`, so tests use fakes; nothing is run
// through a shell and no free text reaches a command line. Anti-gaming: no task data is read or written here.

import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { GUARD_BIN, runnerPaths } from '../config.ts';
import { stepScrubber, scrubSummary } from './scrub.ts';

export type GoliveCheck = { name: 'runner' | 'merged' | 'outcome' | 'sessions'; ok: boolean };
export type Triple = { live: string; main: string; staged: string };

const SHA40 = /^[0-9a-f]{40}$/;
const SESSION = /^golive(\d{1,4})([a-z])$/;
/** characters a path may hold in the line (it sits in single quotes and is split by golive.sh's own shell words) */
const SAFE_PATH = /^\/[A-Za-z0-9_.@%+=:,/-]+$/;

/** golive<n><letter> names, newest first by (n, letter): the order of the numbers, not of the strings (golive9a is older than golive14a) */
function goliveSessions(sessions: string[]): { name: string; n: number; letter: string }[] {
  return sessions.map((s) => SESSION.exec(s)).filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ name: m[0], n: Number(m[1]), letter: m[2] }))
    .sort((a, b) => b.n - a.n || (a.letter < b.letter ? 1 : a.letter > b.letter ? -1 : 0));
}

/** the newest golive* session by name order, or null */
export function oldSession(sessions: string[]): string | null {
  return goliveSessions(sessions)[0]?.name ?? null;
}

/** 'a' when none of golive<n>[a-z] exists, else the letter after the highest one in use; throws a fixed text when z is used */
export function nextLetter(sessions: string[], n: number): string {
  const used = goliveSessions(sessions).filter((s) => s.n === n).map((s) => s.letter);
  if (used.length === 0) return 'a';
  const top = used.reduce((a, b) => (a > b ? a : b));
  if (top === 'z') throw new Error('every golive session letter of this step is in use');
  return String.fromCharCode(top.charCodeAt(0) + 1);
}

/** S15-R7's line, exact; the kill prefix only when an old session exists. Throws on anything that could not sit safely in the line. */
export function goliveLine(o: { n: number; letter: string; old: string | null; worktree: string; gitDir: string; sha: string }): string {
  if (!Number.isInteger(o.n) || o.n < 1 || o.n > 9999) throw new Error('the step number is not valid');
  if (!/^[a-z]$/.test(o.letter)) throw new Error('the session letter is not valid');
  if (o.old !== null && !SESSION.test(o.old)) throw new Error('the old session name is not valid');
  if (!SAFE_PATH.test(o.worktree) || !SAFE_PATH.test(o.gitDir) || o.worktree.split('/').includes('..') || o.gitDir.split('/').includes('..')) throw new Error('a path is not safe for the line');
  if (!SHA40.test(o.sha)) throw new Error('the commit is not a full sha');
  const kill = o.old === null ? '' : `tmux kill-session -t ${o.old} 2>/dev/null; `;
  return `${kill}TMUX= tmux new -s golive${o.n}${o.letter} 'cd ${o.worktree} && evolve/golive.sh ${o.gitDir} ${o.sha} evolve-step${o.n}; echo "exit $?"; read'`;
}

/**
 * Whether the line shown before is out of date: the staged ref changed, or live or evolve/main moved and they are not both ancestors of staged now.
 * `isAncestor(a, b)`: a is an ancestor of (or equal to) b. No previous triple = not stale.
 */
export function stale(prev: Triple | null, now: Triple, isAncestor: (a: string, b: string) => boolean): boolean {
  if (prev === null) return false;
  if (prev.staged !== now.staged) return true;
  const moved = prev.live !== now.live || prev.main !== now.main;
  if (!moved) return false;
  return !(isAncestor(now.live, now.staged) && isAncestor(now.main, now.staged));
}

/** the live commit from `axion-guard status`: the `commit:` line directly under `active slot:` (as golive.sh reads it); null unless a full sha */
export function parseLiveCommit(status: string): string | null {
  let inSlot = false;
  for (const line of status.split('\n')) {
    if (/^active slot:/.test(line)) { inSlot = true; continue; }
    if (!inSlot) continue;
    const m = /^\s+commit:\s+(\S+)/.exec(line);
    if (m) return SHA40.test(m[1]) ? m[1] : null;
    if (/^\S/.test(line)) return null;
  }
  return null;
}

/**
 * The newest live `end` line of the runner history and whether a later `outcome` line of the same mission exists and is not a revert. No live end
 * line: nothing to measure, ok. A `reverted` or `revert_filed` outcome is not ok (golive.sh would stop on it: let the revert land first).
 */
export function outcomeCheck(history: { event: string; mission?: string; outcome?: string }[]): boolean {
  let i = -1;
  history.forEach((h, k) => { if (h.event === 'end' && h.outcome === 'live') i = k; });
  if (i < 0 || !history[i].mission) return true;
  const m = history[i].mission;
  const later = history.slice(i + 1).filter((h) => h.event === 'outcome' && h.mission === m);
  return later.length > 0 && !later.some((h) => h.outcome === 'reverted' || h.outcome === 'revert_filed');
}

/** the external reads (every one injectable; the real ones below never use a shell) */
export interface GoliveIo {
  /** the runner lock is free (or this process is the runner and holds it); read from the lock file as `axion-evolve status` does, the lock is never taken */
  runnerFree(fx: RunnerEffects): Promise<boolean>;
  /** the live commit from axion-guard status; null when unreadable */
  liveCommit(): Promise<string | null>;
  /** the full sha of refs/heads/<ref> in the agent repo; null when missing */
  staged(ref: string): Promise<string | null>;
  /** a is an ancestor of (or equal to) b, in the controller's git dir */
  isAncestor(gitDir: string, a: string, b: string): Promise<boolean>;
  /** the tmux session names; none (no server, no tmux) = [] */
  sessions(): Promise<string[]>;
  readState(n: number): Promise<Triple | null>;
  writeState(n: number, t: Triple): Promise<void>;
  /** the step scrubber over everything a step must never name */
  scrub(): (s: string) => string;
}

function exec(cmd: string, args: string[], timeoutMs = 30_000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (e, stdout) => {
      const code = e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout ?? '') });
    });
  });
}

const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));
const isTriple = (x: unknown): x is Triple => {
  const o = x as Record<string, unknown> | null;
  return o !== null && typeof o === 'object' && ['live', 'main', 'staged'].every((k) => typeof o[k] === 'string');
};

export function realIo(o: { stepsDir?: string; repo?: string; root?: string; lockFile?: string; guardBin?: string } = {}): GoliveIo {
  const stepsDir = o.stepsDir ?? join(runnerPaths().root, 'steps');
  const repo = o.repo ?? runnerPaths().repo;
  const lockFile = o.lockFile ?? runnerPaths().lock;
  const stateFile = (n: number) => join(stepsDir, String(n), 'golive.state');
  return {
    async runnerFree(fx) {
      // the probe `axion-evolve status` uses for its `runner lock:` line (cli.ts): a read of the lock file, never the lock itself
      if (fx.holdsLock()) return true;
      const holder = await readFile(lockFile, 'utf8').then((t) => t.split('\n')[0].trim(), () => '');
      return holder === '';
    },
    async liveCommit() {
      const r = await exec(o.guardBin ?? GUARD_BIN, ['status']);
      return r.code === 0 ? parseLiveCommit(r.stdout) : null;
    },
    async staged(ref) {
      if (!/^evolve-step\d{1,4}$/.test(ref)) return null;
      const r = await exec('git', ['--git-dir', repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${ref}^{commit}`]);
      const s = r.stdout.trim();
      return r.code === 0 && SHA40.test(s) ? s : null;
    },
    async isAncestor(gitDir, a, b) {
      if (!SHA40.test(a) || !SHA40.test(b)) return false;
      return (await exec('git', ['--git-dir', gitDir, 'merge-base', '--is-ancestor', a, b])).code === 0;
    },
    async sessions() {
      const r = await exec('tmux', ['ls', '-F', '#{session_name}']);
      return r.code === 0 ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
    },
    async readState(n) {
      try { const v: unknown = JSON.parse(await readFile(stateFile(n), 'utf8')); return isTriple(v) ? { live: v.live, main: v.main, staged: v.staged } : null; } catch { return null; }
    },
    async writeState(n, t) {
      const f = stateFile(n);
      await mkdir(dirname(f), { recursive: true, mode: 0o700 });
      await writeFile(`${f}.tmp`, JSON.stringify(t), { mode: 0o600 });
      await rename(`${f}.tmp`, f);
    },
    scrub: () => stepScrubber(o.root ?? installedRoot(), stepsDir),
  };
}

export const NO_GOLIVE = 'F5: the step has no golive record (the controller sets it with: axion-evolve step golive --number <n> --git-dir <path>); nothing done';

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runWith(fx, args, out, err, realIo());
}

/** F5 with its external reads passed in (tests pass fakes) */
export async function runWith(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void, io: GoliveIo): Promise<number> {
  if (args.length) { err('axion-evolve step run F5 takes no arguments'); return 2; }
  if ((await fx.missions.config()).steps !== true) { err('F5: the live image has no step commands yet (its config does not report steps); nothing changed'); return 1; }
  const st = await fx.missions.stepState();
  if (!st.step || !st.step.golive) { err(NO_GOLIVE); return 2; }
  const io2 = io;
  const { number: n, golive } = st.step;
  const { gitDir, incomingRef } = golive;

  const sha = await io2.staged(incomingRef);
  const live = await io2.liveCommit();
  const main = await fx.liveSha().catch(() => null);
  const sessions = await io2.sessions().catch(() => []);
  const runnerOk = await io2.runnerFree(fx).catch(() => false);
  const outcomeOk = outcomeCheck(await fx.readHistory().catch(() => []));
  const anc = new Map<string, boolean>();
  const ancestors = async (a: string | null, b: string | null): Promise<boolean> => {
    if (!a || !b) return false;
    const k = `${a} ${b}`;
    if (!anc.has(k)) anc.set(k, await io2.isAncestor(gitDir, a, b).catch(() => false));
    return anc.get(k)!;
  };
  const liveIn = await ancestors(live, sha);
  const mainIn = await ancestors(main, sha);
  const checks: GoliveCheck[] = [
    { name: 'runner', ok: runnerOk }, { name: 'merged', ok: liveIn && mainIn }, { name: 'outcome', ok: outcomeOk }, { name: 'sessions', ok: true },
  ];

  const now: Triple = { live: live ?? '', main: main ?? '', staged: sha ?? '' };
  const prev = await io2.readState(n).catch(() => null);
  const isStale = stale(prev, now, (a, b) => anc.get(`${a} ${b}`) ?? false);

  const scrub = io2.scrub();
  let line: string | null = null;
  if (sha) {
    try {
      const l = goliveLine({ n, letter: nextLetter(sessions, n), old: oldSession(sessions), worktree: dirname(gitDir), gitDir, sha });
      // a line the scrubber would change must never be pasted
      if (scrub(l) === l) line = l; else err('F5: the scrubber would change the line; it is not shown');
    } catch (e) { err(`F5: no line: ${e instanceof Error ? e.message : 'not valid'}`.slice(0, 200)); }
  }
  const summary = scrubSummary({
    check_runner: checks[0].ok, check_merged: checks[1].ok, check_outcome: checks[2].ok, check_sessions: true, stale: isStale, sha12: sha ? sha.slice(0, 12) : 'none',
  }, scrub);
  if (!summary) { err('F5: the event summary is not valid; nothing recorded'); return 1; }
  const r = await fx.missions.stepEvent({ number: n, fn: 'F5', actor: 'runner', summary, textMd: line });
  if (!r.ok) { err(`F5: the event was refused (${r.refusal.error})`); return 1; }
  await io2.writeState(n, now).catch(() => { err('F5: the state file could not be written; the next run cannot tell stale'); });

  out(`F5 step ${n}: ${checks.map((c) => `${c.name} ${c.ok ? 'ok' : 'FAILED'}`).join(', ')}${isStale ? '; the line is STALE (copy it again)' : ''}`);
  out(line ?? 'no line: the staged ref is missing or the line is not valid');
  return 0;
}
