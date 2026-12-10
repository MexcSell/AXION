// Evolution step 15, F5 (S15-R7), the go-live preparation. For the commit at refs/heads/<incoming ref> of the agent repo it runs four checks
// (the runner is idle or in a cycle; live and evolve/main are ancestors of the staged commit; the newest live change has its outcome line; the
// golive* tmux sessions are listed, never a failure) and builds the one line the controller pastes (the format is S15-R7's, byte for byte).
// F5 only READS: it never runs the line, never stages, never creates a ref. It writes one F5 event (summary: check_runner, check_merged,
// check_outcome, check_sessions, stale, sha12; the line in textMd) and, when the event is recorded, a small state file in the step's own directory.
//
// stale (controller ruling): true exactly while the shown line cannot go live as it is: the staged ref is missing, or live or evolve/main is not an
// ancestor of the staged commit, or the sha is not a commit in the git dir the line names, or that git dir does not have evolve-step<n> checked out
// (re-review N1: then it is not the step's worktree, and there is no line). It does not depend on the previous run.
// changed: the (live, evolve/main, staged) triple differs from the previous run's, kept in <steps dir>/<n>/golive.state (JSON; not *.json, so the
// step scrubber's union never reads it; written only after the event was stored, and only when all three values were readable). False on the first run.
// The state file also keeps the digest of the last stored event (its summary without `changed`, and the first 12 hex of the sha256 of its line). The
// step tick's timed refresh (`refresh`, an internal option, never an argv flag) stores an event only when `changed` is true or the digest differs,
// so an unchanged go-live line does not fill the step's timeline; F5 from a request or the command line always stores one.
// Every external read (axion-guard status via GUARD_BIN, git, tmux, the runner lock, the state file) goes through `GoliveIo`, so tests use fakes; nothing is run
// through a shell and no free text reaches a command line. Anti-gaming: no task data is read or written here.

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { GUARD_BIN, runnerPaths } from '../config.ts';
import { stepScrubber, scrubSummary } from './scrub.ts';

export type GoliveCheck = { name: 'runner' | 'merged' | 'outcome' | 'sessions'; ok: boolean };
export type Triple = { live: string; main: string; staged: string };
/** golive.state: the triple of the last run whose three values were readable, and the digest of the last stored event (absent in an older file) */
export type GoliveState = Triple & { digest?: string };
/** F5's internal options (never an argv flag): the tick's timed refresh stores an event only on a difference; `wrote` says whether one was stored */
export type F5Options = { onlyOnDifference?: boolean; wrote?: boolean };

/** the digest of an event: its summary without `changed` (sorted keys) and the first 12 hex of the sha256 of its line ('' for none) */
export function eventDigest(summary: Record<string, unknown>, line: string | null): string {
  const keys = Object.keys(summary).filter((k) => k !== 'changed').sort();
  const line12 = createHash('sha256').update(line ?? '').digest('hex').slice(0, 12);
  return `${JSON.stringify(keys.map((k) => [k, summary[k]]))}#${line12}`;
}

const SHA40 = /^[0-9a-f]{40}$/;
const SESSION = /^golive(\d{1,4})([a-z])$/;
/** the server's rule for a golive git dir (GOLIVE_DIR, 200 characters; the same as command.ts's check on the step's golive record): the line holds only this charset */
const GOLIVE_DIR_RE = /^\/[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*$/;
const GOLIVE_DIR_MAX = 200;
export const validGoliveDir = (d: string): boolean => d.length <= GOLIVE_DIR_MAX && GOLIVE_DIR_RE.test(d) && d.split('/').every((x) => x !== '.' && x !== '..');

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
  if (!validGoliveDir(o.worktree) || !validGoliveDir(o.gitDir)) throw new Error('a path is not safe for the line');
  if (!SHA40.test(o.sha)) throw new Error('the commit is not a full sha');
  const kill = o.old === null ? '' : `tmux kill-session -t ${o.old} 2>/dev/null; `;
  return `${kill}TMUX= tmux new -s golive${o.n}${o.letter} 'cd ${o.worktree} && evolve/golive.sh ${o.gitDir} ${o.sha} evolve-step${o.n}; echo "exit $?"; read'`;
}

/**
 * Whether the shown line cannot go live as it is: no staged commit, or live or evolve/main is not an ancestor of it (`isAncestor(a, b)`: a is an
 * ancestor of, or equal to, b), or the sha is not a commit in the git dir the line names (`commitInGitDir`, default true). Not based on a previous run.
 */
export function stale(now: Triple, isAncestor: (a: string, b: string) => boolean, commitInGitDir = true): boolean {
  if (!now.staged || !commitInGitDir) return true;
  return !(now.live && now.main && isAncestor(now.live, now.staged) && isAncestor(now.main, now.staged));
}

/** the triple differs from the previous run's; false on the first run (no previous) */
export function changed(prev: Triple | null, now: Triple): boolean {
  return prev !== null && (prev.live !== now.live || prev.main !== now.main || prev.staged !== now.staged);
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
  if (i < 0) return true;
  const m = history[i].mission;
  if (!m) return false; // a live end line that names no mission cannot be matched to an outcome: fail closed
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
  /** the sha is a commit in the controller's git dir (git cat-file -e <sha>^{commit}) */
  commitIn(gitDir: string, sha: string): Promise<boolean>;
  /** re-review N1: the branch checked out at the controller's git dir (git symbolic-ref --short HEAD); null when none or unreadable */
  branch(gitDir: string): Promise<string | null>;
  /** the runner history; a missing file is []; any other read error is null (the outcome check then fails) */
  history(): Promise<{ event: string; mission?: string; outcome?: string }[] | null>;
  /** the tmux session names; none (no server, no tmux) = [] */
  sessions(): Promise<string[]>;
  readState(n: number): Promise<GoliveState | null>;
  writeState(n: number, t: GoliveState): Promise<void>;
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

/** the branch checked out at a git dir (`git --git-dir <g> symbolic-ref --short HEAD`, fixed argv); null on a detached HEAD or any failure */
export async function goliveBranch(g: string): Promise<string | null> {
  if (!validGoliveDir(g)) return null;
  const r = await exec('git', ['--git-dir', g, 'symbolic-ref', '--short', 'HEAD']);
  const b = r.stdout.trim();
  return r.code === 0 && /^[A-Za-z0-9._/-]{1,200}$/.test(b) ? b : null;
}

const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));
const isTriple = (x: unknown): x is Triple => {
  const o = x as Record<string, unknown> | null;
  return o !== null && typeof o === 'object' && ['live', 'main', 'staged'].every((k) => typeof o[k] === 'string');
};

export function realIo(o: { stepsDir?: string; repo?: string; root?: string; lockFile?: string; historyFile?: string; guardBin?: string } = {}): GoliveIo {
  const stepsDir = o.stepsDir ?? join(runnerPaths().root, 'steps');
  const repo = o.repo ?? runnerPaths().repo;
  const lockFile = o.lockFile ?? runnerPaths().lock;
  const historyFile = o.historyFile ?? runnerPaths().history;
  const stateFile = (n: number) => join(stepsDir, String(n), 'golive.state');
  return {
    async runnerFree(fx) {
      // the probe `axion-evolve status` uses for its `runner lock:` line (cli.ts): a read of the lock file, never the lock itself; only a missing file is free
      if (fx.holdsLock()) return true;
      // free only when the file is missing; any other read error, an empty file or a first line that is no pid reads as held (fail closed)
      try { await readFile(lockFile, 'utf8'); return false; } catch (e) { return (e as { code?: unknown }).code === 'ENOENT'; }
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
    async commitIn(gitDir, sha) {
      if (!validGoliveDir(gitDir) || !SHA40.test(sha)) return false;
      return (await exec('git', ['--git-dir', gitDir, 'cat-file', '-e', `${sha}^{commit}`])).code === 0;
    },
    branch: (gitDir) => goliveBranch(gitDir),
    async history() {
      let text: string;
      try { text = await readFile(historyFile, 'utf8'); } catch (e) { return (e as { code?: unknown }).code === 'ENOENT' ? [] : null; }
      const rows: { event: string; mission?: string; outcome?: string }[] = [];
      for (const l of text.split('\n')) {
        if (!l.trim()) continue;
        try {
          const v = JSON.parse(l) as Record<string, unknown>;
          if (v && typeof v === 'object' && typeof v.event === 'string') rows.push({ event: v.event, mission: typeof v.mission === 'string' ? v.mission : undefined, outcome: typeof v.outcome === 'string' ? v.outcome : undefined });
        } catch { /* a torn line */ }
      }
      return rows;
    },
    async sessions() {
      const r = await exec('tmux', ['ls', '-F', '#{session_name}']);
      return r.code === 0 ? r.stdout.split('\n').map((s) => s.trim()).filter(Boolean) : [];
    },
    async readState(n) {
      try {
        const v: unknown = JSON.parse(await readFile(stateFile(n), 'utf8'));
        if (!isTriple(v)) return null;
        const d = (v as { digest?: unknown }).digest;
        return { live: v.live, main: v.main, staged: v.staged, ...(typeof d === 'string' && d.length <= 2000 ? { digest: d } : {}) };
      } catch { return null; }
    },
    async writeState(n, t) {
      const f = stateFile(n);
      await mkdir(dirname(f), { recursive: true, mode: 0o700 });
      const tmp = `${f}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
      await writeFile(tmp, JSON.stringify(t), { mode: 0o600 });
      await rename(tmp, f);
    },
    scrub: () => stepScrubber(o.root ?? installedRoot(), stepsDir),
  };
}

export const NO_GOLIVE = 'F5: the step has no golive record (the controller sets it with: axion-evolve step golive --number <n> --git-dir <path>); nothing done';

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runWith(fx, args, out, err, realIo());
}

/** the step tick's timed refresh: F5 with no arguments that stores an event only on a difference; the lines are dropped */
export async function refresh(fx: RunnerEffects, io: GoliveIo = realIo()): Promise<{ code: number; wrote: boolean }> {
  const o: F5Options = { onlyOnDifference: true };
  const code = await runWith(fx, [], () => {}, () => {}, io, o);
  return { code, wrote: o.wrote === true };
}

/** F5 with its external reads passed in (tests pass fakes); `opts` is internal (the tick's refresh), never set from an argument */
export async function runWith(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void, io: GoliveIo, opts: F5Options = {}): Promise<number> {
  opts.wrote = false;
  if (args.length) { err('axion-evolve step run F5 takes no arguments'); return 2; }
  if ((await fx.missions.config()).steps !== true) { err('F5: the live image has no step commands yet (its config does not report steps); nothing changed'); return 1; }
  const st = await fx.missions.stepState();
  if (!st.step || !st.step.golive) { err(NO_GOLIVE); return 2; }
  const io2 = io;
  const { number: n, golive } = st.step;
  const { gitDir, incomingRef } = golive;

  // M2: the line names evolve-step<n>, so only that ref's sha may go into it
  const refOk = incomingRef === `evolve-step${n}`;
  if (!refOk) err('F5: the recorded incoming ref is not evolve-step<n>; no line');
  const sha = refOk ? await io2.staged(incomingRef) : null;
  const live = await io2.liveCommit().catch(() => null);
  const main = await fx.liveSha().catch(() => null);
  const sessions = await io2.sessions().catch(() => []);
  const runnerOk = await io2.runnerFree(fx).catch(() => false);
  const hist = await io2.history().catch(() => null);
  const outcomeOk = hist !== null && outcomeCheck(hist);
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

  // M3: the sha must be a commit in the git dir the line names (golive.sh step 1 refuses otherwise); re-review N1: and that git dir must have the
  // step's incoming ref checked out (every worktree shares the objects: the main checkout or another step's worktree would run golive.sh from the wrong tree)
  const haveCommit = sha !== null && await io2.commitIn(gitDir, sha).catch(() => false);
  const onBranch = refOk && (await io2.branch(gitDir).catch(() => null)) === incomingRef;
  const now: Triple = { live: live ?? '', main: main ?? '', staged: sha ?? '' };
  const isStale = stale(now, (a, b) => anc.get(`${a} ${b}`) ?? false, haveCommit && onBranch);
  const prev = await io2.readState(n).catch(() => null);
  // a state with an empty value (written with only a digest) is no previous triple
  const prevT: Triple | null = prev && prev.live && prev.main && prev.staged ? { live: prev.live, main: prev.main, staged: prev.staged } : null;
  const isChanged = !!(live && main && sha) && changed(prevT, now); // an unreadable value is no move

  const scrub = io2.scrub();
  let line: string | null = null;
  if (sha && haveCommit && onBranch) {
    try {
      const l = goliveLine({ n, letter: nextLetter(sessions, n), old: oldSession(sessions), worktree: dirname(gitDir), gitDir, sha });
      // a line the scrubber would change must never be pasted
      if (scrub(l) === l) line = l; else err('F5: the scrubber would change the line; it is not shown');
    } catch (e) { err(`F5: no line: ${e instanceof Error ? e.message : 'not valid'}`.slice(0, 200)); }
  }
  if (sha && !haveCommit) err('F5: the staged commit is not in the recorded git dir; no line');
  if (refOk && !onBranch) err('F5: the recorded git dir does not have evolve-step<n> checked out (it is not the step\'s worktree); no line');
  const staleNow = isStale || line === null; // no line at all cannot go live either
  const summary = scrubSummary({
    check_runner: checks[0].ok, check_merged: checks[1].ok, check_outcome: checks[2].ok, check_sessions: true, stale: staleNow, changed: isChanged, sha12: sha ? sha.slice(0, 12) : 'none',
  }, scrub);
  if (!summary) { err('F5: the event summary is not valid; nothing recorded'); return 1; }
  const digest = eventDigest(summary, line);
  // the tick's timed refresh: nothing moved and the event would equal the last stored one → no event, no state write
  if (opts.onlyOnDifference && !isChanged && prev?.digest === digest) return 0;
  const r = await fx.missions.stepEvent({ number: n, fn: 'F5', actor: 'runner', summary, textMd: line });
  if (!r.ok) { err(`F5: the event was refused (${r.refusal.error})`); return 1; }
  opts.wrote = true;
  // the baseline moves only when all three values were readable (a missing staged ref must not make the next run report a false move); the digest
  // of the stored event is kept either way (with the previous triple, or an empty one, when a value was unreadable)
  const keep: Triple = live && main && sha ? now : prevT ?? { live: '', main: '', staged: '' };
  await io2.writeState(n, { ...keep, digest }).catch(() => { err('F5: the state file could not be written; the next run cannot tell what changed'); });

  out(`F5 step ${n}: ${checks.map((c) => `${c.name} ${c.ok ? 'ok' : 'FAILED'}`).join(', ')}${staleNow ? '; the line is STALE (it cannot go live as it is)' : ''}${isChanged ? '; changed since the last run' : ''}`);
  out(line ?? 'no line: the staged ref is missing or the line is not valid');
  return 0;
}
