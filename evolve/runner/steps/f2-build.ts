// Evolution step 15, F2 (S15-R4), the build: `axion-evolve step run F2 build --base <40-hex> --missions <M-a..M-b|M-x,M-y,...> [--version 2|3 [--old-sets <v1>,<v2>]]`.
// Run by the controller (root, in tmux) outside runner ticks; it never takes runner.lock. It runs build-tasks.ts, as a child process, on a trial Guard
// (AXION_GUARD_ROOT=/var/lib/axion-trial/<n>, AXION_GUARD_PREFIX=axion-t<n>t; build-tasks.ts itself refuses a root under /srv/axion-evolve and the
// live prefix, S4-R29). The request texts come from the mission CLI (stepRequestsText) and are scanned for secrets and emails before anything is
// written. Everything it writes goes to the step's directory (mode 700, files 0600). The child's output goes to <out>/build.log, never to the runner's
// log or to an event. Events carry counts only (S15-R9). The trial images and containers are removed at the end, whatever happened.
// Anti-gaming: no id, text, check name or per-task result in any output, event or error text; skip reasons are counted in fixed buckets.
//
// build-tasks.ts takes --version only with --from-went-live (and --qualified-out and --old-sets only with --version 3), never with --missions. So with
// --version 2|3 F2 hands it a went-live file and a history file of its own making (<out>/went-live.jsonl, <out>/history.jsonl: the candidates after the
// revert and injected filter, 0600), and build-tasks.ts then applies its own selection (the builder's floor, VERSION_FLOOR; the fixed CANDIDATES are added; v2 also caps the
// set at its default --max 20). The range stays binding: F2 refuses (usage, exit 2) a --version run with a mission below the floor, only the candidates'
// request texts are handed over, and the counts take only the skips of F2's own candidates.
//
// Step 16 (S16-R3, R4): `axion-evolve step run F2 build --step <n> --attempt <k>`. Every other value comes from step <n>'s frozen rules (schema 2, a build
// pool not yet pinned; anything else is usage, exit 2). The runner starts it as its own unit (unit.ts startBuildUnit, KillMode=mixed) after it set up the
// trial root (trial.ts). The candidates: the went-live missions of the rules' range whose commits are ancestors of `build.base` in the live repo.git, minus
// reverts, injected demos, the missions below build-tasks' floor and every mission of the base's committed evolve/bench/tasks*.json and reserve*.json;
// above maxCandidates the lowest numbers. build-tasks runs in version 3 --qualified-only mode with the base's tasks-v1.json and tasks-v2.json; the
// qualified file keeps only the candidates' tasks (build-tasks adds fixed missions of its own); reserve.ts --pool turns it into pool.json. It writes
// <step dir>/f2.heartbeat every minute. Its events are the runner's (actor `runner`, each with the attempt), and the last one, on every path once the lock
// is taken (a SIGTERM included: the cleanup runs first), is { stage: 'end', ok, qualified, left, cleanupOk, stopped }; 0 qualified is ok: false.
// A stop: the children run detached in a process group of their own; SIGTERM goes to the whole group (build-tasks, the trial Guard CLI, their docker
// clients), SIGKILL 15 s later, and the spawn answers only once the group is gone. The final sweep then ends 250 s after the stop at the latest (each
// docker call at most 60 s); past that it is cut short and only the end event is written, with cleanupOk: false. All of it fits in TimeoutStopSec=300.

import { spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { secretForms } from '../gates.ts';
import { KNOWN_INJECTED_MISSIONS } from '../selfimprove.ts';
import { VERSION_FLOOR } from '../../bench/build-tasks.ts';
import { scrubSummary, stepScrubber } from './scrub.ts';
import { runnerPaths } from '../config.ts';
import { realProc } from '../effects.ts';
import type { Proc } from '../effects.ts';
import { parseStepRules } from '../stepcli.ts';
import { HEARTBEAT_FILE, HEARTBEAT_MS, sweepTrial, trialPrefix, withDeadline } from './unit.ts';
import type { CleanupResult, Docker } from './unit.ts';
import { TRIAL_BASE } from './trial.ts';
import type { AnyStepRules, StepActor, StepSummary } from '../../../shared/contracts/src/evolve-steps.ts';

export type { CleanupResult, Docker } from './unit.ts';

const MISSION_RE = /^M-\d{1,6}$/;
const MAX_MISSIONS = 2000;
/** build-tasks.ts's selectCandidates drops every went-live mission below this number (its default `from`) */
const MIN_SECRET = 12;
/** the credential markers the gates look for, and the shapes of a token; matched without regard to case */
const MARKERS = ['sk-ant-', 'CLAUDE_CODE_OAUTH', '-----BEGIN'];
const TOKEN_SHAPES = [/\bsk-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /\bAKIA[0-9A-Z]{16}\b/, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/];
/** an address has an alphabetic TLD: a version pin (pkg@18.2.0, pkg@5.1) is no address */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/;
const BUILD_FAILED = 'the build did not finish (see build.log in the step directory)';

/**
 * Secret and email hits in `texts` (a count per kind, never a text): a text counts once per kind. A secret hit is any form of a secret value
 * (length 12 or more, as the gates read them), a credential marker or a token-shaped string.
 */
export function scanTexts(texts: Record<string, string>, secrets: string[]): { secretHits: number; emailHits: number } {
  const forms = [...new Set(secrets.map((s) => s.trim()).filter((s) => s.length >= MIN_SECRET))].flatMap((v) => secretForms(v));
  let secretHits = 0, emailHits = 0;
  for (const text of Object.values(texts)) {
    const lower = text.toLowerCase();
    if (forms.some((f) => text.includes(f) || lower.includes(f.toLowerCase())) || MARKERS.some((m) => lower.includes(m.toLowerCase())) || TOKEN_SHAPES.some((r) => r.test(text))) secretHits++;
    if (EMAIL.test(text)) emailHits++;
  }
  return { secretHits, emailHits };
}

/** where the trial Guard lives, its docker prefix and the step's directory */
export function trialPaths(n: number): { root: string; prefix: string; out: string } {
  return { root: `/var/lib/axion-trial/${n}`, prefix: `axion-t${n}t`, out: `/srv/axion-evolve/steps/${n}` };
}

/** a child: the program, its argv, env and cwd; its stdout and stderr go to the file `log` (mode 0600); the exit code */
export type Spawner = (cmd: string, args: string[], o: { env: Record<string, string>; cwd: string; log: string; onKill: (kill: () => void) => void }) => Promise<number>;
/** where SIGINT and SIGTERM come from (the process; a test passes its own) */
export type Signals = { on(sig: 'SIGINT' | 'SIGTERM', fn: () => void): void; off(sig: 'SIGINT' | 'SIGTERM', fn: () => void): void };

/** everything a test replaces: the defaults are the real thing */
export type F2Deps = {
  uid?: () => number; spawn?: Spawner; docker?: Docker; trialRoot?: string; outDir?: string; installedRoot?: string; signals?: Signals; afterStaleLock?: () => void;
  /** step 16's --step form: git (against the live repo.git only), the live repo.git, the went-live record, the heartbeat interval */
  proc?: Proc; liveRepo?: string; wentLiveFile?: string; heartbeatMs?: number;
  /** the final sweep's budget after a stop (default SWEEP_BUDGET_MS) */
  sweepBudgetMs?: number;
};

/** one docker call may take this long (then SIGKILL, code 124): the final sweep of a stopped build must fit in the unit's TimeoutStopSec */
const DOCKER_CALL_MS = 60_000;
/** after a stop: the child's group gets SIGKILL this long after SIGTERM; the final sweep ends at the stop + SWEEP_BUDGET_MS (both inside TimeoutStopSec=300) */
const KILL_GRACE_MS = 15_000;
const SWEEP_BUDGET_MS = 250_000;

const defaultDocker: Docker = (args) => new Promise((done) => {
  const c = spawn('docker', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  let stdout = '', timedOut = false;
  const timer = setTimeout(() => { timedOut = true; c.kill('SIGKILL'); }, DOCKER_CALL_MS);
  c.stdout.on('data', (b: Buffer) => { stdout += b.toString('utf8'); });
  c.on('error', () => { clearTimeout(timer); done({ code: 127, stdout: '' }); });
  c.on('close', (code) => { clearTimeout(timer); done(timedOut ? { code: 124, stdout: '' } : { code: code ?? 1, stdout }); });
});

/** what groupSpawner needs of a started child (node's ChildProcess has it) */
type ChildLike = { pid?: number; on(ev: 'close', fn: (code: number | null) => void): unknown; on(ev: 'error', fn: (e: Error) => void): unknown };
type SpawnFn = (cmd: string, args: string[], opts: { env: Record<string, string>; cwd: string; stdio: ['ignore', number, number]; detached: true }) => ChildLike;
type KillFn = (pid: number, sig: NodeJS.Signals | 0) => unknown;

/**
 * The child runs detached, in a process group of its own (its pid), so a stop reaches everything it started: build-tasks, the trial Guard CLI and their
 * docker clients. A stop (onKill) sends SIGTERM to the whole group and SIGKILL `graceMs` later. When the child itself has closed, the spawn answers only
 * once its group is gone too (a member left behind is stopped the same way), at most `graceMs` + 5 s after the close, so the final sweep never races a
 * docker client that is still at work. stdout and stderr go to `log` (0600). Exported for tests (a faked spawn and kill).
 */
export function groupSpawner(o: { spawn: SpawnFn; kill: KillFn; graceMs: number; pollMs: number }): Spawner {
  return (cmd, args, so) => new Promise((done) => {
    const fd = openSync(so.log, 'a', 0o600);
    chmodSync(so.log, 0o600);
    let c: ChildLike;
    try { c = o.spawn(cmd, args, { env: so.env, cwd: so.cwd, stdio: ['ignore', fd, fd], detached: true }); } catch { try { closeSync(fd); } catch { /* closed */ } done(1); return; }
    const pid = c.pid;
    /** signals the group; false when it is gone (or there never was one) */
    const group = (sig: NodeJS.Signals | 0): boolean => {
      if (!pid) return false;
      try { o.kill(-pid, sig); return true; } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'EPERM'; }
    };
    let termed = false, killTimer: NodeJS.Timeout | undefined, ended = false;
    const term = (): void => { if (termed) return; termed = true; group('SIGTERM'); killTimer = setTimeout(() => { group('SIGKILL'); }, o.graceMs); };
    const finish = (code: number): void => { if (ended) return; ended = true; clearTimeout(killTimer); try { closeSync(fd); } catch { /* closed already */ } done(code); };
    so.onKill(term);
    c.on('error', () => finish(1));
    c.on('close', (code) => {
      const until = Date.now() + o.graceMs + 5_000;
      const poll = (): void => {
        if (!group(0) || Date.now() >= until) { finish(code ?? 1); return; }
        term();
        setTimeout(poll, o.pollMs);
      };
      poll();
    });
  });
}

const defaultSpawn: Spawner = groupSpawner({ spawn: spawn as unknown as SpawnFn, kill: process.kill.bind(process) as KillFn, graceMs: KILL_GRACE_MS, pollMs: 250 });

/**
 * Removes the docker containers and then the images whose names start with `prefix` (a trial prefix `axion-t<n>t`: any other prefix throws). The core
 * is unit.ts's sweepTrial (the runner's leftover check uses it too); see there.
 */
export async function cleanupTrial(fx: RunnerEffects, prefix: string, docker: Docker = defaultDocker): Promise<CleanupResult> {
  void fx;
  return sweepTrial(prefix, docker);
}

type Parsed = { base: string; missions: string[]; version?: 2 | 3; oldSets?: string[] };
/** step 16's form: the step number and the attempt; every other value comes from the step's frozen rules */
type StepArgs = { step: number; attempt: number };

/** `--step <n> --attempt <k>`, each once and nothing else (n 1 to 9999 without a leading zero, k 1 to 3) */
function parseStepArgs(rest: string[]): StepArgs | string {
  const o: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i];
    if ((k !== '--step' && k !== '--attempt') || k.slice(2) in o || rest[i + 1] === undefined) return 'the --step form takes --step <n> --attempt <k>, each once, and nothing else';
    o[k.slice(2)] = rest[i + 1];
  }
  if (o.step === undefined || o.attempt === undefined) return 'the --step form takes --step <n> --attempt <k>, each once, and nothing else';
  if (!/^[1-9]\d{0,3}$/.test(o.step)) return '--step takes a step number (1 to 9999)';
  if (!/^[1-3]$/.test(o.attempt)) return '--attempt takes 1, 2 or 3';
  return { step: Number(o.step), attempt: Number(o.attempt) };
}

/**
 * `--base <40-hex> --missions <M-a..M-b|M-x,M-y> [--version 2|3 [--old-sets a,b]]`, each at most once, or step 16's `--step <n> --attempt <k>`; the
 * parse, or the text of the problem
 */
function parseArgs(args: string[]): Parsed | StepArgs | string {
  const [sub, ...rest] = args;
  if (sub !== 'build') return 'F2 takes `build` first';
  if (rest.includes('--step')) return parseStepArgs(rest);
  const o: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i];
    if (!k?.startsWith('--') || !['base', 'missions', 'version', 'old-sets'].includes(k.slice(2)) || k.slice(2) in o || rest[i + 1] === undefined) return 'unknown, repeated or incomplete option';
    o[k.slice(2)] = rest[i + 1];
  }
  if (o.base === undefined || !/^[0-9a-f]{40}$/.test(o.base)) return '--base must be a full 40-hex commit id';
  if (o.missions === undefined) return '--missions is required';
  let missions: string[];
  const range = /^(M-\d{1,6})\.\.(M-\d{1,6})$/.exec(o.missions);
  if (range) {
    const a = Number(range[1].slice(2)), b = Number(range[2].slice(2));
    if (a > b || b - a + 1 > MAX_MISSIONS) return `--missions: a range runs upward and covers at most ${MAX_MISSIONS} missions`;
    missions = Array.from({ length: b - a + 1 }, (_, i) => `M-${a + i}`);
  } else {
    missions = o.missions.split(',');
    if (missions.length > MAX_MISSIONS || !missions.every((m) => MISSION_RE.test(m))) return '--missions takes M-a..M-b or M-x,M-y,... (M-<1 to 6 digits>)';
    missions = [...new Set(missions)];
  }
  if (o.version === undefined) return o['old-sets'] === undefined ? { base: o.base, missions } : '--old-sets belongs to --version 3';
  if (o.version !== '3' && o.version !== '2') return '--version takes 2 or 3';
  if (o.version === '2') return o['old-sets'] === undefined ? { base: o.base, missions, version: 2 } : '--old-sets belongs to --version 3';
  const oldSets = (o['old-sets'] ?? '').split(',');
  if (oldSets.length !== 2 || oldSets.some((p) => !isAbsolute(p) || p.includes('\0'))) return '--version 3 needs --old-sets <v1 file>,<v2 file> (two absolute paths)';
  return { base: o.base, missions, version: 3, oldSets };
}

/** build-tasks' historyFacts: `injected` true or a non-empty string */
const isInjected = (v: unknown): boolean => v === true || (typeof v === 'string' && v !== '');

const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

/** the fixed buckets a skip reason is counted in (the text itself is never kept: it names missions and tests) */
const SKIP_BUCKETS: [string, RegExp][] = [
  ['skipNoCommit', /^no commit /], ['skipMerge', /^a merge commit/], ['skipNoRequest', /^no request text/], ['skipTestOnly', /^no product files/],
  ['skipNoOwnTest', /^no test file of its own/], ['skipRevert', /^the revert does not apply/], ['skipJudgeFails', /^every judge test fails/],
  ['skipCredential', /^a credential marker/], ['skipLeftOut', /^left out/],
];

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/** counts from the outputs and the child's stdout line; numbers only */
function countsOf(out: string, version: 2 | 3 | undefined, candidates: ReadonlySet<string>): Record<string, number> {
  const set = readJson(join(out, 'tasks.json')) as { tasks?: unknown[]; skipped?: { why?: unknown }[] } | null;
  const qual = readJson(join(out, 'qualified.json')) as { qualifying?: unknown[] } | null;
  const tasks = Array.isArray(set?.tasks) ? set.tasks.length : 0;
  const s: Record<string, number> = { tasks, qualified: version === 3 && Array.isArray(qual?.qualifying) ? qual.qualifying.length : tasks };
  const names = [...SKIP_BUCKETS.map(([k]) => k), 'skipOther'];
  const buckets: Record<string, number> = {};
  let skipped = 0;
  for (const x of Array.isArray(set?.skipped) ? set.skipped : []) {
    // only F2's own candidates count (build-tasks adds its fixed CANDIDATES in --version mode)
    if (typeof (x as { mission?: unknown })?.mission !== 'string' || !candidates.has((x as { mission: string }).mission)) continue;
    skipped++;
    const why = typeof x?.why === 'string' ? x.why : '';
    const b = SKIP_BUCKETS.find(([, re]) => re.test(why))?.[0] ?? 'skipOther';
    buckets[b] = (buckets[b] ?? 0) + 1;
  }
  s.skipped = skipped;
  for (const k of names) s[k] = buckets[k] ?? 0;
  // the child's own stdout line ({"out":…,"hard":<n>}): the hard count only, and only as a number
  let hard = 0;
  try {
    const line = readFileSync(join(out, 'build.log'), 'utf8').split('\n').reverse().find((l) => l.startsWith('{"out":'));
    const h = line ? (JSON.parse(line) as { hard?: unknown }).hard : undefined;
    hard = typeof h === 'number' && Number.isFinite(h) ? h : Array.isArray(h) ? h.length : 0;
  } catch { /* no line: 0 */ }
  s.hard = hard;
  return s;
}

const USAGE = 'usage: axion-evolve step run F2 build --base <40-hex> --missions <M-a..M-b|M-x,M-y,...> [--version 2|3 [--old-sets <v1 file>,<v2 file>]]\n'
  + '       axion-evolve step run F2 build --step <n> --attempt <k>   (step 16: every other value from the step\'s frozen rules; run as a unit by the runner)';

/** one event writer: counts only; text and summary pass the step scrubber (built at each event: the outputs may exist by now); a failure is no reason to stop */
function emitter(fx: RunnerEffects, n: number, actor: StepActor, tree: string, outDir: string, err: (s: string) => void, extra: Record<string, number>) {
  return async (summary: Record<string, number | boolean | string>, text: string): Promise<void> => {
    let sum: StepSummary | null = null, textMd: string | null = null;
    try {
      const scrub = stepScrubber(tree, dirname(outDir));
      sum = scrubSummary({ ...summary, ...extra }, scrub);
      textMd = scrub(text);
    } catch { sum = null; }
    if (sum === null) { err('axion-evolve step run F2 build: an event was not written (the step scrubber could not be applied)'); return; }
    try {
      const r = await fx.missions.stepEvent({ number: n, fn: 'F2', actor, summary: sum, textMd });
      if (!r.ok) err(`axion-evolve step run F2 build: an event was refused (${r.refusal.error})`);
    } catch { err('axion-evolve step run F2 build: an event could not be written'); }
  };
}

/** takes `lock` (O_EXCL, the pid in it); a lock of a dead pid is taken over (only the one seen dead is unlinked; the loser of the create gets false) */
function takeLock(lock: string, deps: F2Deps): boolean {
  const take = (): boolean => { try { writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }); return true; } catch { return false; } };
  if (take()) return true;
  let pid = NaN;
  try { pid = Number(readFileSync(lock, 'utf8').trim()); } catch { /* gone, or unreadable: not stale */ }
  let dead = false;
  if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); } catch (e) { dead = (e as NodeJS.ErrnoException).code === 'ESRCH'; } }
  if (!dead) return false;
  let again = NaN;
  try { again = Number(readFileSync(lock, 'utf8').trim()); } catch { /* gone */ }
  if (again === pid) { try { unlinkSync(lock); } catch { /* the other run removed it */ } }
  deps.afterStaleLock?.();
  return take();
}

/** the history's injected demos and reverts (and KNOWN_INJECTED_MISSIONS): never a candidate */
function excludedOf(history: { mission?: unknown; origin?: unknown; revertOf?: unknown }[]): Set<string> {
  const out = new Set<string>(KNOWN_INJECTED_MISSIONS);
  for (const h of history) if (typeof h.mission === 'string' && (isInjected((h as { injected?: unknown }).injected) || h.origin === 'revert' || (h.revertOf && typeof h.revertOf === 'object'))) out.add(h.mission);
  return out;
}

/** `run`'s body with its effects injectable (tests); `run` is this with the real ones */
export async function runF2(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void, deps: F2Deps = {}): Promise<number> {
  const usage = (why: string): number => { err(`axion-evolve step run F2: ${why}`); err(USAGE); return 2; };
  const p = parseArgs(args);
  if (typeof p === 'string') return usage(p);
  if ('step' in p) return runStep(fx, p, out, err, deps);
  if (p.version !== undefined && p.missions.some((m) => Number(m.slice(2)) < VERSION_FLOOR)) return usage('with --version the missions start at the builder\'s floor (build-tasks drops the earlier ones)');
  const refuse = (why: string): number => { err(`axion-evolve step run F2 build: refused (${why})`); return 1; };
  if ((deps.uid ?? (() => process.getuid?.() ?? -1))() !== 0) return refuse('it runs as root only: the trial Guard and the step directory belong to root');
  let st;
  try { st = await fx.missions.stepState(); } catch { err('axion-evolve step run F2 build: the step state cannot be read; nothing changed'); return 1; }
  if (st.step === null || st.step.state !== 'frozen') return refuse('there is no frozen step; the build runs only after the freeze');
  const n = st.step.number;
  const tp = trialPaths(n);
  const trialRoot = deps.trialRoot ?? tp.root, outDir = deps.outDir ?? tp.out;
  const tree = deps.installedRoot ?? installedRoot();
  const buildTasks = join(tree, 'evolve', 'bench', 'build-tasks.ts'), guardCli = join(tree, 'evolve', 'guard', 'cli.ts');
  if (!existsSync(buildTasks) || !existsSync(guardCli)) return refuse('the installed tree has no build-tasks.ts or no Guard CLI');
  if (!existsSync(join(trialRoot, 'repo.git'))) return refuse('the trial Guard is not set up: its repository is missing');
  let secrets: string[];
  try { secrets = await fx.secrets(); } catch { secrets = []; }
  if (secrets.length === 0) return refuse('the secrets (secrets/*.env) cannot be read, so nothing could be scanned');

  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  const emit = emitter(fx, n, 'controller', tree, outDir, err, {});

  // one F2 per step: <out>/f2.lock (O_EXCL, the pid in it; stale when that pid is dead). Not runner.lock (I7).
  const lock = join(outDir, 'f2.lock');
  if (!takeLock(lock, deps)) return refuse('another F2 run holds this step (its f2.lock exists)');
  const go = async (): Promise<number> => {
  // the candidates: the missions asked for whose change went live, minus the injected demos and the reverts (the runner's own record and history)
  const wentLive = new Map<string, string>();
  for (const m of p.missions) {
    let c: string | null;
    try { c = await fx.wentLive(m); } catch { err('axion-evolve step run F2 build: the went-live record cannot be read; nothing changed'); return 1; }
    if (c) wentLive.set(m, c);
  }
  let history;
  try { history = await fx.readHistory(); } catch { err('axion-evolve step run F2 build: the runner history cannot be read; nothing changed'); return 1; }
  const excludedSet = excludedOf(history);
  const live = [...wentLive.keys()];
  const candidates = live.filter((m) => !excludedSet.has(m));
  await emit({ stage: 'start', requested: p.missions.length, wentLive: live.length, excluded: live.length - candidates.length, candidates: candidates.length, version: p.version ?? 0 },
    `F2 build started: ${candidates.length} candidates of ${p.missions.length} missions asked for.`);
  if (candidates.length === 0) { err('axion-evolve step run F2 build: no candidate (no asked-for mission went live without being a revert or a demo)'); return 1; }

  let texts: Record<string, string>;
  try { texts = await fx.missions.stepRequestsText({ missions: candidates }); } catch { err('axion-evolve step run F2 build: the request texts cannot be read; nothing changed'); return 1; }
  const have = candidates.filter((m) => Object.hasOwn(texts, m));
  const kept: Record<string, string> = {};
  for (const m of have) kept[m] = texts[m];
  const scan = scanTexts(kept, secrets);
  if (scan.secretHits > 0 || scan.emailHits > 0) {
    await emit({ stage: 'scan', texts: have.length, secretHits: scan.secretHits, emailHits: scan.emailHits }, `F2 build stopped: the request texts hold ${scan.secretHits} secret hits and ${scan.emailHits} email hits; nothing was built.`);
    err(`axion-evolve step run F2 build: stopped, the request texts hold ${scan.secretHits} secret hit(s) and ${scan.emailHits} email hit(s) (counts only); nothing was written or built`);
    return 1;
  }
  const requests = join(outDir, 'requests.json');
  writeFileSync(requests, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
  chmodSync(requests, 0o600);

  const argv = [buildTasks, '--repo', join(trialRoot, 'repo.git'), '--base', p.base, '--requests', requests, '--out', join(outDir, 'tasks.json'), '--guard-cli', guardCli];
  if (p.version === undefined) argv.push('--missions', have.join(','));
  else {
    // build-tasks.ts takes --version only with --from-went-live: its input files are the candidates' went-live lines and history lines (ids and fixed fields only)
    const wl = join(outDir, 'went-live.jsonl'), hi = join(outDir, 'history.jsonl');
    writeFileSync(wl, have.map((m) => `${JSON.stringify({ mission: m, commit: wentLive.get(m) })}\n`).join(''), { mode: 0o600 });
    writeFileSync(hi, history.filter((h) => typeof h.mission === 'string' && have.includes(h.mission)).map((h) => `${JSON.stringify({ mission: h.mission, event: h.event, attempt: h.attempt, outcome: h.outcome })}\n`).join(''), { mode: 0o600 });
    chmodSync(wl, 0o600); chmodSync(hi, 0o600);
    argv.push('--from-went-live', wl, '--history', hi, '--version', String(p.version));
    if (p.version === 3) argv.push('--old-sets', p.oldSets!.join(','), '--qualified-out', join(outDir, 'qualified.json'));
  }
  // the candidates, in the shape the step scrubber reads, so they are in its union even when the build fails (S15-R9)
  const cand = join(outDir, 'candidates.json');
  writeFileSync(cand, `${JSON.stringify({ tasks: [], skipped: candidates.map((m) => ({ mission: m })) })}\n`, { mode: 0o600 });
  chmodSync(cand, 0o600);
  const log = join(outDir, 'build.log');
  writeFileSync(log, '', { mode: 0o600 });
  chmodSync(log, 0o600);

  const cleanup = async (): Promise<CleanupResult> => {
    try { return await cleanupTrial(fx, tp.prefix, deps.docker); } catch { return { images: 0, containers: 0, imagesLeft: 0, containersLeft: 0, ok: false }; }
  };
  // Ctrl-C or a kill: the first signal is remembered and the child is stopped; the one `finally` below then cleans up once, and the run returns 130 or 143.
  // A second signal does nothing. The handler itself never cleans.
  const sigs: Signals = deps.signals ?? process;
  let stopping = 0, killChild: (() => void) | null = null;
  const onSignal = (code: number) => () => { if (stopping) return; stopping = code; killChild?.(); };
  const onInt = onSignal(130), onTerm = onSignal(143);
  sigs.on('SIGINT', onInt);
  sigs.on('SIGTERM', onTerm);
  const release = (): void => { sigs.off('SIGINT', onInt); sigs.off('SIGTERM', onTerm); };
  // a run that was killed left its containers and images: remove them first, and stop when that cannot be done
  const pre = await cleanup();
  if (!pre.ok) {
    release();
    await emit({ stage: 'cleanup', phase: 'before', images: pre.images, containers: pre.containers, imagesLeft: pre.imagesLeft, containersLeft: pre.containersLeft, cleanupOk: false }, 'F2 build stopped: the trial images and containers could not be cleared before the build.');
    err('axion-evolve step run F2 build: refused (the trial images and containers cannot be cleared first; counts are in the event)');
    return 1;
  }

  let cleaned: CleanupResult = { images: 0, containers: 0, imagesLeft: 0, containersLeft: 0, ok: false }, ok = false;
  try {
    // the child's environment: ours without any AXION_GUARD_* (a live override must not reach the trial Guard), plus the two F2 sets
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('AXION_GUARD_')) env[k] = v;
    env.AXION_GUARD_ROOT = trialRoot;
    env.AXION_GUARD_PREFIX = tp.prefix;
    const code = stopping ? null : await (deps.spawn ?? defaultSpawn)(process.execPath, argv, { env, cwd: tree, log, onKill: (k) => { killChild = k; if (stopping) k(); } });
    for (const f of ['tasks.json', 'qualified.json']) { try { chmodSync(join(outDir, f), 0o600); } catch { /* not written */ } }
    if (code === null) {
      /* a signal came before the build started: nothing was built */
    } else if (code !== 0) {
      await emit({ stage: 'build', exitCode: code, candidates: have.length }, BUILD_FAILED);
      err(`axion-evolve step run F2 build: ${BUILD_FAILED}`);
    } else {
      // the outputs and the log are scanned before anything reads them (S15-R4); a hit stops here with a count
      const files: Record<string, string> = {};
      for (const f of ['tasks.json', 'qualified.json', 'build.log']) { try { files[f] = readFileSync(join(outDir, f), 'utf8'); } catch { /* not written (qualified.json only with --version 3) */ } }
      const sets = { ...files };
      delete sets['build.log'];
      // secrets in the outputs and the log, emails in the task files (the log may quote a commit subject)
      const outScan = { secretHits: scanTexts(files, secrets).secretHits, emailHits: scanTexts(sets, secrets).emailHits };
      if (outScan.secretHits > 0 || outScan.emailHits > 0) {
        await emit({ stage: 'build', exitCode: 0, outputSecretHits: outScan.secretHits, outputEmailHits: outScan.emailHits }, `F2 build stopped: the outputs hold ${outScan.secretHits} secret hits and ${outScan.emailHits} email hits.`);
        err(`axion-evolve step run F2 build: stopped, the outputs hold ${outScan.secretHits} secret hit(s) and ${outScan.emailHits} email hit(s) (counts only)`);
      } else {
        const c = countsOf(outDir, p.version, new Set(candidates));
        await emit({ stage: 'build', exitCode: 0, candidates: have.length, ...c }, `F2 build done: ${have.length} candidates, ${c.qualified} qualified, ${c.hard} hard, ${c.skipped} skipped.`);
        out(`F2 build done: ${have.length} candidates, ${c.qualified} qualified, ${c.hard} hard, ${c.skipped} skipped; the outputs are in ${outDir}`);
        ok = true;
      }
    }
  } catch { err('axion-evolve step run F2 build: the build could not be run'); } finally {
    cleaned = await cleanup();
    await emit({ stage: 'cleanup', phase: 'after', images: cleaned.images, containers: cleaned.containers, imagesLeft: cleaned.imagesLeft, containersLeft: cleaned.containersLeft, cleanupOk: cleaned.ok },
      `F2 build cleanup: ${cleaned.images} images and ${cleaned.containers} containers removed; ${cleaned.imagesLeft} images and ${cleaned.containersLeft} containers left.`);
    if (!cleaned.ok) err('axion-evolve step run F2 build: the trial images or containers could not be fully removed (counts are in the event)');
    release();
  }
  return stopping || (ok && cleaned.ok ? 0 : 1);
  };
  try { return await go(); } finally { try { unlinkSync(lock); } catch { /* gone */ } }
}

// ---- step 16 (S16-R3, R4): `build --step <n> --attempt <k>`, run by the runner as its own unit (unit.ts) ----

/** a mission number of the went-live record */
const missionNo = (m: string): number => Number(m.slice(2));
/** the committed sets of the base's tree whose missions are never a candidate (excludeCommitted) */
const COMMITTED_SET = /^evolve\/bench\/(tasks|reserve)[^/\s]*\.json$/;
/** the old sets build-tasks' version 3 mode takes (S12-R1), from the base's tree */
const OLD_SETS = ['tasks-v1.json', 'tasks-v2.json'] as const;

type Derived = { inRange: number; belowFloor: number; excluded: number; notAncestor: number; committed: number; leftOut: number; candidates: string[]; commits: Map<string, string>; oldSets: Record<string, string> };

/**
 * The candidates of a build pool (S16-R3): the went-live missions from `missionFrom` to `missionTo` (the last record of each wins, as fx.wentLive), minus
 * the ones below build-tasks' floor (it drops them), the reverts and injected demos, the ones whose commit is not an ancestor of `base`, and every
 * mission named in the base's committed `evolve/bench/tasks*.json` and `reserve*.json`; above `maxCandidates` the lowest numbers are kept. Each mission
 * is counted under the first reason that removes it. Also answers the base's old sets (tasks-v1.json, tasks-v2.json) as text. Git runs against the
 * live repo.git only (read-only commands). A string is a fixed text of what failed; 'stopped' when `stop()` turned true between git calls.
 */
async function deriveCandidates(o: { proc: Proc; liveRepo: string; wentLiveFile: string; history: Parameters<typeof excludedOf>[0];
  build: { base: string; missionFrom: number; missionTo: number; excludeCommitted: boolean; maxCandidates: number }; stop: () => boolean }): Promise<Derived | string> {
  const { proc, liveRepo, build: b } = o;
  const git = (args: string[]) => proc('git', ['--git-dir', liveRepo, ...args], { timeoutMs: 120_000, maxBytes: 64 * 1024 * 1024 });
  let text = '';
  try { text = readFileSync(o.wentLiveFile, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') return 'the went-live record cannot be read'; }
  const commits = new Map<string, string>();
  for (const l of text.split('\n')) {
    let v: Record<string, unknown>;
    try { v = JSON.parse(l) as Record<string, unknown>; } catch { continue; } // a torn line
    if (typeof v?.mission !== 'string' || !MISSION_RE.test(v.mission) || typeof v.commit !== 'string' || !/^[0-9a-f]{40}$/.test(v.commit)) continue;
    const no = missionNo(v.mission);
    if (no >= b.missionFrom && no <= b.missionTo) commits.set(v.mission, v.commit);
  }
  const inRange = commits.size;
  let left = [...commits.keys()].sort((x, y) => missionNo(x) - missionNo(y));
  const belowFloor = left.filter((m) => missionNo(m) < VERSION_FLOOR).length;
  left = left.filter((m) => missionNo(m) >= VERSION_FLOOR);
  const ex = excludedOf(o.history);
  const excluded = left.filter((m) => ex.has(m)).length;
  left = left.filter((m) => !ex.has(m));
  const ancestors: string[] = [];
  for (const m of left) {
    if (o.stop()) return 'stopped';
    let r;
    try { r = await git(['merge-base', '--is-ancestor', commits.get(m)!, b.base]); } catch { return 'git cannot check the ancestry'; }
    if (r.code === 0) ancestors.push(m);
    else if (r.code !== 1) return 'git cannot check the ancestry';
  }
  const notAncestor = left.length - ancestors.length;
  left = ancestors;
  // the base's committed sets: their missions (excludeCommitted), and the two old sets as they are
  if (o.stop()) return 'stopped';
  let ls;
  try { ls = await git(['ls-tree', '--name-only', b.base, 'evolve/bench/']); } catch { return 'git cannot list the base\'s committed sets'; }
  if (ls.code !== 0 || ls.truncated) return 'git cannot list the base\'s committed sets';
  const named = new Set<string>();
  const oldSets: Record<string, string> = {};
  for (const path of ls.stdout.split('\n').filter((x) => COMMITTED_SET.test(x))) {
    if (o.stop()) return 'stopped';
    let r;
    try { r = await git(['show', `${b.base}:${path}`]); } catch { return 'git cannot read a committed set of the base'; }
    if (r.code !== 0 || r.truncated) return 'git cannot read a committed set of the base';
    let set: { tasks?: unknown };
    try { set = JSON.parse(r.stdout) as { tasks?: unknown }; } catch { return 'a committed set of the base is not valid JSON'; }
    if (!Array.isArray(set?.tasks)) return 'a committed set of the base has no task list';
    for (const t of set.tasks) {
      const ms = (t as { missions?: unknown })?.missions;
      if (!Array.isArray(ms) || !ms.every((m) => typeof m === 'string')) return 'a committed set of the base has a task without missions';
      for (const m of ms) named.add(m);
    }
    const base = path.slice('evolve/bench/'.length);
    if ((OLD_SETS as readonly string[]).includes(base)) oldSets[base] = r.stdout;
  }
  if (OLD_SETS.some((f) => !Object.hasOwn(oldSets, f))) return 'the base has no tasks-v1.json or tasks-v2.json (build-tasks\' version 3 needs both)';
  const committed = b.excludeCommitted ? left.filter((m) => named.has(m)).length : 0;
  if (b.excludeCommitted) left = left.filter((m) => !named.has(m));
  const leftOut = Math.max(0, left.length - b.maxCandidates);
  return { inRange, belowFloor, excluded, notAncestor, committed, leftOut, candidates: left.slice(0, b.maxCandidates), commits, oldSets };
}

/** a file in the step directory, mode 0600 */
function writePrivate(file: string, text: string): void {
  writeFileSync(file, text, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/**
 * Step 16's form: the build of the governing step's build pool, from its frozen rules alone (S16-R3), run by the runner as the unit
 * axion-step<n>-f2-<k> (S16-R4). Usage (exit 2, nothing written) unless step <n> is the frozen step and its rules are schema 2 with a build pool that is
 * not pinned yet. Then: the step directory and f2.lock (a live holder: exit 1, no event: that run is still going); from here on SIGTERM and SIGINT are
 * caught, the heartbeat is written every heartbeatMs, and every path ends with the cleanup of the trial images and containers and then the `end` event
 * {ok, qualified, left, cleanupOk} (ok only when pool.json was written and checked). Events are the runner's, counts only, each with the attempt.
 */
async function runStep(fx: RunnerEffects, a: StepArgs, out: (s: string) => void, err: (s: string) => void, deps: F2Deps): Promise<number> {
  const NAME = 'axion-evolve step run F2 build';
  const usage = (why: string): number => { err(`axion-evolve step run F2: ${why}`); err(USAGE); return 2; };
  const refuse = (why: string): number => { err(`${NAME}: refused (${why})`); return 1; };
  if ((deps.uid ?? (() => process.getuid?.() ?? -1))() !== 0) return refuse('it runs as root only: the trial Guard and the step directory belong to root');
  let st;
  try { st = await fx.missions.stepState(); } catch { err(`${NAME}: the step state cannot be read; nothing changed`); return 1; }
  if (st.step === null || st.step.state !== 'frozen' || st.step.number !== a.step) return usage('--step must name the frozen step');
  if (st.rules === null) return usage('the step has no frozen rules');
  const raw: unknown = st.rules.rules;
  let rules: AnyStepRules;
  try { rules = parseStepRules(raw, 'frozen'); } catch {
    let pinned = false;
    try { const r = parseStepRules(raw, 'pinned'); pinned = r.schema === 2 && r.pool.source === 'build'; } catch { /* not a pin either */ }
    return usage(pinned ? 'the pool is pinned already (its build is over)' : 'the step\'s frozen rules do not parse');
  }
  if (rules.schema !== 2 || rules.pool.source !== 'build') return usage('the step\'s pool is not a build pool (rules schema 2, pool source build)');
  const build = rules.pool.build;
  const n = a.step, prefix = trialPrefix(n);
  const P = runnerPaths();
  const trialRoot = deps.trialRoot ?? join(TRIAL_BASE, String(n)), outDir = deps.outDir ?? join(P.root, 'steps', String(n));
  const liveRepo = deps.liveRepo ?? P.repo, wentLiveFile = deps.wentLiveFile ?? P.wentLive;
  const proc = deps.proc ?? realProc;
  const tree = deps.installedRoot ?? installedRoot();
  const bench = join(tree, 'evolve', 'bench');
  const buildTasks = join(bench, 'build-tasks.ts'), reserveTs = join(bench, 'reserve.ts'), guardCli = join(tree, 'evolve', 'guard', 'cli.ts');

  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  const lock = join(outDir, 'f2.lock');
  if (!takeLock(lock, deps)) return refuse('another F2 run holds this step (its f2.lock exists)');
  const emit = emitter(fx, n, 'runner', tree, outDir, err, { attempt: a.attempt });
  // an earlier attempt's outputs never count for this one (and a torn one of them would stop the step scrubber, so every event)
  for (const f of ['pool.json', 'qualified.json', 'qualified.json.tmp', 'tasks.json']) rmSync(join(outDir, f), { force: true });
  /** the children's outputs that do not parse (a stop mid-write) are removed: the step scrubber reads every .json of the step directory and refuses a torn one */
  const dropTorn = (): void => {
    for (const f of ['qualified.json', 'tasks.json', 'pool.json']) {
      const file = join(outDir, f);
      if (!existsSync(file)) continue;
      try { JSON.parse(readFileSync(file, 'utf8')); } catch { try { rmSync(file, { force: true }); } catch { /* the event may then be lost; the runner still sees the unit end */ } }
    }
  };

  // from here on every path ends with the cleanup and the end event: a signal is remembered (the child is stopped) and handled by the finally below
  const sigs: Signals = deps.signals ?? process;
  let stopping = 0, killChild: (() => void) | null = null, stoppedAt: number | null = null;
  const onSignal = (code: number) => () => { if (stopping) return; stopping = code; stoppedAt = Date.now(); killChild?.(); };
  /** the sweeps end by this time once a stop came (it fits in TimeoutStopSec with the group's grace and the end event); none before */
  const sweepDeadline = (): number => (stoppedAt === null ? Infinity : stoppedAt + (deps.sweepBudgetMs ?? SWEEP_BUDGET_MS));
  const onInt = onSignal(130), onTerm = onSignal(143);
  sigs.on('SIGINT', onInt);
  sigs.on('SIGTERM', onTerm);
  const hb = join(outDir, HEARTBEAT_FILE);
  const beat = (): void => { try { writePrivate(hb, `${new Date().toISOString()}\n`); } catch { /* the next beat */ } };
  beat();
  const timer = setInterval(beat, deps.heartbeatMs ?? HEARTBEAT_MS);
  timer.unref();
  const stop = (): boolean => stopping !== 0;

  const qualifiedFile = join(outDir, 'qualified.json'), poolFile = join(outDir, 'pool.json'), log = join(outDir, 'build.log');
  let ok = false, qualified = 0;
  const body = async (): Promise<void> => {
    if (!existsSync(buildTasks) || !existsSync(reserveTs) || !existsSync(guardCli)) { err(`${NAME}: refused (the installed tree has no build-tasks.ts, reserve.ts or Guard CLI)`); return; }
    if (!existsSync(join(trialRoot, 'repo.git', 'info', 'attributes'))) { err(`${NAME}: refused (the trial Guard is not set up: its repo.git or info/attributes is missing)`); return; }
    let secrets: string[];
    try { secrets = await fx.secrets(); } catch { secrets = []; }
    if (secrets.length === 0) { err(`${NAME}: refused (the secrets (secrets/*.env) cannot be read, so nothing could be scanned)`); return; }
    let history;
    try { history = await fx.readHistory(); } catch { err(`${NAME}: the runner history cannot be read`); return; }
    const d = await deriveCandidates({ proc, liveRepo, wentLiveFile, history, build, stop });
    if (d === 'stopped') return;
    if (typeof d === 'string') { err(`${NAME}: ${d}`); return; }
    const c = d.candidates;
    await emit({ stage: 'start', wentLive: d.inRange, belowFloor: d.belowFloor, excluded: d.excluded, notAncestor: d.notAncestor, committed: d.committed, leftOut: d.leftOut, candidates: c.length },
      `F2 build started: ${c.length} candidates of ${d.inRange} went-live missions in the range (${d.leftOut} left out above the cap).`);
    if (c.length === 0) { err(`${NAME}: no candidate in the rules' range`); return; }
    if (stop()) return;

    let texts: Record<string, string>;
    try { texts = await fx.missions.stepRequestsText({ missions: c }); } catch { err(`${NAME}: the request texts cannot be read`); return; }
    const have = c.filter((m) => Object.hasOwn(texts, m));
    const kept: Record<string, string> = {};
    for (const m of have) kept[m] = texts[m];
    const scan = scanTexts(kept, secrets);
    if (scan.secretHits > 0 || scan.emailHits > 0) {
      await emit({ stage: 'scan', texts: have.length, secretHits: scan.secretHits, emailHits: scan.emailHits }, `F2 build stopped: the request texts hold ${scan.secretHits} secret hits and ${scan.emailHits} email hits; nothing was built.`);
      err(`${NAME}: stopped, the request texts hold ${scan.secretHits} secret hit(s) and ${scan.emailHits} email hit(s) (counts only); nothing was built`);
      return;
    }
    const requests = join(outDir, 'requests.json'), wl = join(outDir, 'went-live.jsonl'), hi = join(outDir, 'history.jsonl');
    writePrivate(requests, `${JSON.stringify(kept)}\n`);
    writePrivate(wl, have.map((m) => `${JSON.stringify({ mission: m, commit: d.commits.get(m) })}\n`).join(''));
    writePrivate(hi, history.filter((h) => typeof h.mission === 'string' && have.includes(h.mission)).map((h) => `${JSON.stringify({ mission: h.mission, event: h.event, attempt: h.attempt, outcome: h.outcome })}\n`).join(''));
    // the candidates, in the shape the step scrubber reads, so they are in its union even when the build fails (S15-R9)
    writePrivate(join(outDir, 'candidates.json'), `${JSON.stringify({ tasks: [], skipped: c.map((m) => ({ mission: m })) })}\n`);
    const old = OLD_SETS.map((f) => join(outDir, `old-${f}`));
    OLD_SETS.forEach((f, i) => writePrivate(old[i], d.oldSets[f]));
    writePrivate(log, '');
    if (stop()) return;
    const pre = await cleanup();
    if (!pre.ok) {
      await emit({ stage: 'cleanup', phase: 'before', images: pre.images, containers: pre.containers, imagesLeft: pre.imagesLeft, containersLeft: pre.containersLeft, cleanupOk: false }, 'F2 build stopped: the trial images and containers could not be cleared before the build.');
      err(`${NAME}: refused (the trial images and containers cannot be cleared first; counts are in the event)`);
      return;
    }

    // the child's environment: ours without any AXION_GUARD_* (a live override must not reach the trial Guard), plus the two trial values
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('AXION_GUARD_')) env[k] = v;
    env.AXION_GUARD_ROOT = trialRoot;
    env.AXION_GUARD_PREFIX = prefix;
    const child = async (argv: string[]): Promise<number | null> => {
      if (stop()) return null;
      try { return await (deps.spawn ?? defaultSpawn)(process.execPath, argv, { env, cwd: tree, log, onKill: (k) => { killChild = k; if (stop()) k(); } }); } finally { killChild = null; }
    };
    const code = await child([buildTasks, '--repo', join(trialRoot, 'repo.git'), '--base', build.base, '--requests', requests, '--out', join(outDir, 'tasks.json'), '--guard-cli', guardCli,
      '--from-went-live', wl, '--history', hi, '--version', '3', '--old-sets', old.join(','), '--qualified-out', qualifiedFile, '--qualified-only']);
    for (const f of ['tasks.json', 'qualified.json']) { try { chmodSync(join(outDir, f), 0o600); } catch { /* not written */ } }
    if (code === null) return;
    if (code !== 0) { await emit({ stage: 'build', exitCode: code, candidates: have.length }, BUILD_FAILED); err(`${NAME}: ${BUILD_FAILED}`); return; }
    if (stop()) return;
    // the outputs and the log are scanned before anything reads them (S15-R4); a hit stops here with a count
    const files: Record<string, string> = {};
    for (const f of ['qualified.json', 'tasks.json', 'build.log']) { try { files[f] = readFileSync(join(outDir, f), 'utf8'); } catch { /* not written */ } }
    const sets = { ...files };
    delete sets['build.log'];
    const outScan = { secretHits: scanTexts(files, secrets).secretHits, emailHits: scanTexts(sets, secrets).emailHits };
    if (outScan.secretHits > 0 || outScan.emailHits > 0) {
      await emit({ stage: 'build', exitCode: 0, outputSecretHits: outScan.secretHits, outputEmailHits: outScan.emailHits }, `F2 build stopped: the outputs hold ${outScan.secretHits} secret hits and ${outScan.emailHits} email hits.`);
      err(`${NAME}: stopped, the outputs hold ${outScan.secretHits} secret hit(s) and ${outScan.emailHits} email hit(s) (counts only)`);
      return;
    }
    // only the candidates' tasks: build-tasks' --from-went-live mode adds its own fixed missions and knows nothing of excludeCommitted or the cap
    const q = readJson(qualifiedFile) as { qualifying?: unknown } | null;
    if (q === null || !Array.isArray(q.qualifying)) { await emit({ stage: 'build', exitCode: 0, candidates: have.length, qualified: 0, qualifiedFile: false }, 'F2 build: no qualified file was written.'); err(`${NAME}: the build wrote no qualified file`); return; }
    const cand = new Set(c);
    const keep = q.qualifying.filter((t) => { const ms = (t as { missions?: unknown })?.missions; return Array.isArray(ms) && ms.length > 0 && ms.every((m) => typeof m === 'string' && cand.has(m)); });
    const notCandidate = q.qualifying.length - keep.length;
    if (notCandidate > 0) { writePrivate(`${qualifiedFile}.tmp`, `${JSON.stringify({ ...q, qualifying: keep }, null, 1)}\n`); renameSync(`${qualifiedFile}.tmp`, qualifiedFile); }
    qualified = keep.length;
    await emit({ stage: 'build', exitCode: 0, candidates: have.length, qualified, notCandidate }, `F2 build done: ${have.length} candidates, ${qualified} qualified, ${notCandidate} outside the candidates dropped.`);
    if (qualified === 0) { err(`${NAME}: 0 tasks qualified; no pool`); return; }
    // the pool: reserve.ts --pool turns the qualified file into pool.json (version 3, all train, checked with parseTaskSet)
    const pc = await child([reserveTs, '--pool', '--qualified', qualifiedFile, '--base', build.base, '--out', poolFile]);
    if (pc === null) return;
    const pool = pc === 0 ? readJson(poolFile) as { version?: unknown; tasks?: unknown } | null : null;
    const tasks = Array.isArray(pool?.tasks) ? pool.tasks : null;
    if (pc !== 0 || pool?.version !== 3 || tasks === null || tasks.length !== qualified || !tasks.every((t) => (t as { split?: unknown })?.split === 'train')) {
      await emit({ stage: 'pool', exitCode: pc, ok: false }, 'F2 build: the pool file was not written or does not match the qualified file.');
      err(`${NAME}: the pool file was not written or does not match the qualified file`);
      return;
    }
    chmodSync(poolFile, 0o600);
    ok = true;
    out(`F2 build done: ${qualified} qualified; the pool is ${poolFile}`);
  };
  const cleanup = async (): Promise<CleanupResult> => {
    try { return await cleanupTrial(fx, prefix, withDeadline(deps.docker ?? defaultDocker, sweepDeadline)); } catch { return { images: 0, containers: 0, imagesLeft: 0, containersLeft: 0, ok: false }; }
  };

  let cleaned: CleanupResult = { images: 0, containers: 0, imagesLeft: 0, containersLeft: 0, ok: false };
  try {
    try { await body(); } catch { err(`${NAME}: the build could not be run`); }
  } finally {
    // the cleanup first (a stop included: KillMode=mixed signals this process only), then the end event, then the handlers and the lock go
    dropTorn();
    cleaned = await cleanup();
    // past the deadline the sweep is cut short: not clean, and only the end event is written (the time left belongs to it)
    const late = Date.now() >= sweepDeadline();
    if (late) cleaned = { ...cleaned, ok: false };
    const left = cleaned.imagesLeft + cleaned.containersLeft;
    if (!late) await emit({ stage: 'cleanup', phase: 'after', images: cleaned.images, containers: cleaned.containers, imagesLeft: cleaned.imagesLeft, containersLeft: cleaned.containersLeft, cleanupOk: cleaned.ok },
      `F2 build cleanup: ${cleaned.images} images and ${cleaned.containers} containers removed; ${cleaned.imagesLeft} images and ${cleaned.containersLeft} containers left.`);
    if (!cleaned.ok) err(`${NAME}: the trial images or containers could not be fully removed (counts are in the event)`);
    if (!ok) rmSync(poolFile, { force: true });
    await emit({ stage: 'end', ok, qualified, left, cleanupOk: cleaned.ok, stopped: stopping !== 0 },
      `F2 build ended: ${ok ? 'the pool was written' : 'no pool'}; ${qualified} qualified; ${left} trial images and containers left.`);
    clearInterval(timer);
    sigs.off('SIGINT', onInt);
    sigs.off('SIGTERM', onTerm);
    try { unlinkSync(lock); } catch { /* gone */ }
  }
  return stopping || (ok && cleaned.ok ? 0 : 1);
}

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runF2(fx, args, out, err);
}
