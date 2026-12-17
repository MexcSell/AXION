// Evolution step 4 (Task 5, spec §6.3): the replay benchmark's runs. A task (evolve/bench/tasks.json, built once by
// evolve/bench/build-tasks.ts) is a past live mission whose product files are reverted on the bench base; its own tests are
// the judge. One run gives every task of one split to the engineer with one strategy's guidance and counts the solved ones.
//
// One task (the runner holds runner.lock the whole run; nothing a bench makes is ever deployed):
//   the prepared commit (C8, S4-R26: bench base + the revert − every task's judge and hidden tests − web/docs/ − evolve/bench/
//   − evolve/e2e-scripts.txt (m3: it names judge scripts), its own commit: the engineer's base, so
//   the gates see only the engineer's work) exported to <root>/bench/<run>/<task>/tree → engineer (web-dev-01, a synthetic
//   mission B-<task> with the task's request, the strategy's guidance, the real change's caps) → the commit → the diff gates
//   (protected paths, flags, secret scan, S4-R34: a file at a path the prepared commit removed, other than this task's own
//   judge paths (S4-R36: the judge commit overwrites those): any hit fails the task) →
//   importObjects → typecheck → the judge commit (every path the prepared commit removed taken out again, then the judge
//   files laid on the engineer's commit, overwriting whatever it put there) at incoming/evolve-bench-<run>-<task> →
//   `axion-guard test --base <bench base>` with the judge tests (S4-R34: classified against the bench base the trees descend
//   from, not the moving live commit; the results come from the Guard's history `test` end event, P3) → solved = the
//   gates passed and every judge test passed. The ref and the tree are removed right after.
// No reviewer (S4-R5). Solved/failed, the failing step, engineer seconds and the changed-file count go to `bench-result`.
// Before each task (and before `bench-start`) the run stops when the loop could claim now (C7: `claimable` and under the
// day cap), on PAUSED, a quota pause, a run halt, the Settings pause or a stop signal: `bench-end stopped`, never `done`, so a partial run is never used for a decision. A busy Guard is waited for in
// place (never a failed task). S4-R27: an infrastructure failure (the engineer's docker/CLI/API failing, a typecheck that
// never ran, a commit or diff that threw, a Guard error) ends the run `error`: never cached, never a decision. A Guard build
// failure the candidate's code caused (its history end event: failedStep 'build') is unsolved with failedStep 'build'. m9:
// the Guard says 'build' only for a failed RUN step of the commit's own image; a timeout, disk, daemon or killed step is
// 'prepare', so a host fault in any run (the active's fresh run included) is that run's error, never a score.
// History: only `bench` lines (never claim/deploy/end with B-* ids: the day cap, signals and the scorecard read those). At
// runner start (and before a manual run) every run whose start line has no end line is closed `stopped` (M14).

import { randomBytes } from 'node:crypto';
import { gates } from './gates.ts';
import { racedOut } from './population.ts';
import { capGuidance } from './strategy.ts';
import { effectiveLimits, underLimit } from './limits.ts';
import type { Limits } from './limits.ts';
import { claimsToday, stopReason } from './loop.ts';
import type { Diff, HistoryEntry, RunnerEffects, WriteResult } from './loop.ts';
import type { Mission } from './prompts.ts';
import type { GuardTestAnswer } from './proof.ts';
import { AGENTS, CAPS, TIMING } from './config.ts';
import { isScriptTestPath, isServerTestPath, isTestPath } from '../guard/test-run.ts';

// ---- the task set (evolve/bench/tasks.json) ----

export type BenchSplit = 'train' | 'holdout';
/** every purpose a run row may hold: the one list (effects.ts's benchRunOf checks a run row against it); `repeat` and `rejudge` are step 8's, `screen` step 13's (S13-R2) */
export const BENCH_PURPOSES = ['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge', 'screen'] as const;
export type BenchPurpose = (typeof BENCH_PURPOSES)[number];
/**
 * the purposes a self-improvement tick starts (the switch stops them; a manual run does not need it on). Step 7: `aa` (the active's
 * two A/A runs at go-live, S7-R13) and `seed` (seeding the pool, §5.5) obey the self-improvement switch and the stop reasons like
 * `cycle`, never the manual cap (S7-R11); step 8: so do `repeat` and `rejudge`; step 13: and `screen`
 */
export const SELF_IMPROVE_PURPOSES: readonly BenchPurpose[] = ['cycle', 'aa', 'seed', 'repeat', 'rejudge', 'screen'];
export type BenchTask = {
  /** t<mission number>[-<mission number>…] (a same-file stack is one task, S4-R13) */
  id: string;
  missions: string[];
  /** the mission's request text (a stack: the requests joined in order) */
  request: string;
  /** `git diff --binary` from the bench base to the reverted tree (product files only) */
  revertPatch: string;
  /** repo paths: web/scripts/<name>.mjs and server/test/**\/*.test.ts */
  judgeTests: string[];
  /** each judge test's content at the bench base */
  judgeFiles: Record<string, string>;
  /** S4-R26: the task's own tests that build-tasks dropped for failing on the bench base (never in any bench tree) */
  hiddenTests: string[];
  split: BenchSplit;
  /**
   * step 12 (S12-R1, v3 sets): the names the task's judge reads that neither its request nor its tree gives; the engineer gets them in
   * the one fixed line (missionText). Absent on v1 and v2 sets.
   */
  checkNames?: string[];
};
export type BenchTaskSet = { benchBase: string; built: string; tasks: BenchTask[]; skipped: { mission: string; why: string }[];
  /**
   * step 7 (S7-R14): 2 on the rebuilt set (tasks-v2.json from step 12 on); step 12 (S12-R5): 3 on tasks.json; absent = version 1
   * (tasks-v1.json); step 13 (S13-R4): 4 on the next set; step 14 (S14-R5): 5 on the next (v3's schema)
   */
  version?: 2 | 3 | 4 | 5;
  /** S4-R26: every candidate's test files at build time (the build judged trees without them); never in any bench tree */
  dropTests: string[] };

/**
 * S4-R26: the test files no bench tree holds: the judge and hidden tests of every task of the set (both splits) and the
 * set's dropTests (the prepared commit also drops BENCH_DROP_PATHS: effects.ts benchPrepare)
 */
export function benchDropList(set: BenchTaskSet): string[] {
  return [...new Set([...set.dropTests, ...set.tasks.flatMap((t) => [...t.judgeTests, ...t.hiddenTests])])].sort();
}

/**
 * S4-R26, m3: what every bench tree lacks besides the test files: web/docs/ (the docs describe the past missions' fixes),
 * evolve/bench/ (the task set) and evolve/e2e-scripts.txt (it names the judge scripts). build-tasks shapes its trees the same.
 */
export const BENCH_DROP_PATHS = ['web/docs', 'evolve/bench', 'evolve/e2e-scripts.txt'];

/** S4-R34: whether `path` is one the prepared commit removed (a `drop` test file or a BENCH_DROP_PATHS file or directory) */
export function benchRemovedPath(path: string, drop: string[]): boolean {
  return [...drop, ...BENCH_DROP_PATHS].some((d) => path === d || path.startsWith(`${d}/`));
}

/** S4-R11: manual bench runs per UTC day (the CLI's bench-start refuses a third as well) */
export const MANUAL_BENCH_PER_DAY = 2;
/** the bench trees: <root>/bench/<run>/<task>/{tree,objects,index} (C8; removed after each task, swept at runner start) */
export const BENCH_DIR = 'bench';
/** a task id: it becomes the mission id B-<task> (≤ 41 characters, [A-Za-z0-9-]), a ref segment and a directory name */
export const TASK_ID_RE = /^(?=.{2,39}$)t[0-9]{1,9}(?:-[0-9]{1,9}){0,7}$/;
/** a run id (the CLI's rule, kept shorter so incoming/evolve-bench-<run>-<task> stays a short ref) */
export const RUN_ID_RE = /^b[0-9]{14}-[0-9a-f]{6}$/;
// m8: the test-name rule is the Guard's own (guard/test-run.ts), never a copy
export { isScriptTestPath, isServerTestPath, isTestPath, SERVER_TEST_RE } from '../guard/test-run.ts';

/**
 * Global Constraints (C5): test files are web/scripts/*.mjs other than _*.mjs, and server/test/**\/*.test.ts. Helpers are
 * web/scripts/_*.mjs and every other file under server/test/ (fixtures, fakes): laid on the base, never judged, never reverted.
 * Everything else is product.
 */
export function fileKind(path: string): 'test' | 'helper' | 'product' {
  // m8: a test by the Guard's own name rule only
  if (isTestPath(path)) return 'test';
  if (/^web\/scripts\/_[^/]*\.mjs$/.test(path) || path.startsWith('server/test/')) return 'helper';
  return 'product';
}

/** the judge's arguments for `axion-guard test`: browser scripts by name, server tests by repo path (results come back by repo path) */
export function judgeArgs(paths: string[]): { scripts: string[]; serverTests: string[] } {
  const scripts: string[] = [];
  const serverTests: string[] = [];
  for (const p of paths) {
    if (isScriptTestPath(p)) scripts.push(p.slice('web/scripts/'.length));
    else if (isServerTestPath(p)) serverTests.push(p);
    else throw new Error(`not a judge test path: ${JSON.stringify(p).slice(0, 200)}`);
  }
  return { scripts, serverTests };
}

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/** tasks.json, checked field by field (anything off throws: the run ends `error`) */
export function parseTaskSet(v: unknown): BenchTaskSet {
  const bad = (why: string): never => { throw new Error(`evolve/bench/tasks.json: ${why}`); };
  if (!isRec(v)) return bad('not an object');
  if (!isStr(v.benchBase) || !/^[0-9a-f]{40}$/.test(v.benchBase)) bad('benchBase is not a 40-hex commit');
  if (v.version !== undefined && v.version !== 1 && v.version !== 2 && v.version !== 3 && v.version !== 4 && v.version !== 5) bad('version is not 1, 2, 3, 4 or 5');
  if (!Array.isArray(v.tasks)) bad('tasks is not a list');
  const ids = new Set<string>();
  const tasks = (v.tasks as unknown[]).map((t, i): BenchTask => {
    if (!isRec(t)) return bad(`task ${i} is not an object`);
    if (!isStr(t.id) || !TASK_ID_RE.test(t.id) || ids.has(t.id)) bad(`task ${i}: bad or repeated id`);
    ids.add(t.id as string);
    if (!Array.isArray(t.missions) || !t.missions.every((m) => isStr(m) && /^M-\d{1,9}$/.test(m))) bad(`task ${t.id}: missions`);
    if (!isStr(t.request) || t.request.trim() === '') bad(`task ${t.id}: request`);
    if (!isStr(t.revertPatch) || t.revertPatch.trim() === '') bad(`task ${t.id}: revertPatch`);
    if (!Array.isArray(t.judgeTests) || t.judgeTests.length === 0 || !t.judgeTests.every((p) => isStr(p) && fileKind(p) === 'test')) bad(`task ${t.id}: judgeTests`);
    judgeArgs(t.judgeTests as string[]);
    if (!isRec(t.judgeFiles)) bad(`task ${t.id}: judgeFiles`);
    const jf = t.judgeFiles as Record<string, unknown>;
    for (const p of t.judgeTests as string[]) if (!isStr(jf[p])) bad(`task ${t.id}: judgeFiles has no content for ${p}`);
    if (Object.keys(jf).some((p) => !(t.judgeTests as string[]).includes(p))) bad(`task ${t.id}: judgeFiles holds a file that is no judge test`);
    if (t.split !== 'train' && t.split !== 'holdout') bad(`task ${t.id}: split`);
    const hidden = t.hiddenTests ?? [];
    if (!Array.isArray(hidden) || !hidden.every((p) => isStr(p) && fileKind(p) === 'test')) bad(`task ${t.id}: hiddenTests`);
    judgeArgs(hidden as string[]);
    // S12-R1: a list of non-empty strings (the error never quotes a name)
    if (t.checkNames !== undefined && (!Array.isArray(t.checkNames) || !t.checkNames.every((n) => isStr(n) && n !== ''))) bad(`task ${t.id}: checkNames`);
    return { id: t.id as string, missions: [...(t.missions as string[])], request: t.request as string, revertPatch: t.revertPatch as string,
      judgeTests: [...(t.judgeTests as string[])], judgeFiles: { ...(jf as Record<string, string>) }, hiddenTests: [...(hidden as string[])], split: t.split as BenchSplit,
      ...(t.checkNames !== undefined ? { checkNames: [...(t.checkNames as string[])] } : {}) };
  });
  const skipped = Array.isArray(v.skipped) ? (v.skipped as unknown[]).filter(isRec).map((s) => ({ mission: String(s.mission), why: String(s.why) })) : [];
  const drop = v.dropTests ?? [];
  if (!Array.isArray(drop) || !drop.every((p) => isStr(p) && fileKind(p) === 'test')) bad('dropTests');
  judgeArgs(drop as string[]);
  return { benchBase: v.benchBase as string, built: isStr(v.built) ? v.built : '', tasks, skipped, dropTests: [...(drop as string[])], ...(v.version === 2 || v.version === 3 || v.version === 4 || v.version === 5 ? { version: v.version } : {}) };
}

/**
 * S12-R5: the error text when tasks.json cannot be read or parsed: a fixed text (a parse error can quote a task id, a check name or
 * the file's content); the bench and the self-improvement cycle share it
 */
export const TASK_SET_UNUSABLE = 'no usable task set (tasks.json cannot be read or parsed)';

/** S13-R2: the error text when reserve.json cannot be read or parsed: a fixed text (a parse error can quote a task id or the file's content) */
export const RESERVE_UNUSABLE = 'the reserve (reserve.json) cannot be read or parsed';
/** step 16 (S16-R3): the texts of a run on a step's pool: fixed (no id, no content, no hash) */
export const POOL_UNUSABLE = 'the step pool (pool.json) cannot be read or parsed';
export const POOL_CHANGED = 'the step pool (pool.json) is not the one the step\'s rules pin';

/** S12-R1: the one fixed line the engineer gets before the check's names (each in backticks, joined by ", ", ending with ".") */
export const CHECK_NAMES_LINE = 'Use these exact names: ';

/** S12-R1: the bench mission's text: the task's request, then (only when the task has names) a blank line and CHECK_NAMES_LINE */
export function missionText(t: BenchTask): string {
  const names = t.checkNames ?? [];
  return names.length === 0 ? t.request : `${t.request}\n\n${CHECK_NAMES_LINE}${names.map((n) => `\`${n}\``).join(', ')}.`;
}

// ---- what the bench needs from the mission CLI and the host (effects.ts; MissionCli and RunnerEffects extend these) ----

export type BenchRunRow = {
  id: string; strategyVersion: number; split: BenchSplit; benchBase: string; state: string; purpose: BenchPurpose;
  solved: number; total: number; engineerSeconds: number; startedAt: string; endedAt: string | null;
  /** per-task results; null for a holdout run (by design: holdout shows aggregates only) */
  results: { taskId: string; solved: boolean; failedStep: string | null; engineerSeconds: number; filesChanged: number }[] | null;
};
export type CliStrategyRow = { version: number; engineerGuidance: string; ideaGuidance: string; state: string;
  /** Task 6 (the proposer's decisions list): when `strategy-list` answers them; absent = unknown */
  decidedAt?: string | null; decisionReason?: string | null;
  /** the aggregate scores only (StrategyBench): never per-task results */
  bench?: { trainSolved: number; trainTotal: number; holdoutSolved: number | null; holdoutTotal: number | null; engineerSeconds: number } | null };

/** step 15 (S15-R2): a step's run is stamped in `bench-start` itself: the step, the hash of its highest rules version, and the batch */
export type BenchStepStamp = { number: number; rulesSha256: string; batch: 'A' | 'B' };

export interface BenchCli {
  /** `claimable`: whether `next` would claim now (reads only); `halted`: the run halt or the Settings pause (the reason) */
  claimable(): Promise<{ claimable: boolean; halted?: string }>;
  /** `strategy-list`: every version (newest first) */
  strategyList(): Promise<CliStrategyRow[]>;
  /** `bench-start`: exit 1 refusals (cap with its count, run_exists, no_such_strategy) come back as { ok: false } */
  benchStart(b: { id: string; strategyVersion: number; split: BenchSplit; benchBase: string; purpose: BenchPurpose;
    /** step 15 (S15-R2): sent only when given, and only to an image whose `config` reports steps: true; a wrong hash is a refusal (bad_stamp) */
    step?: BenchStepStamp }): Promise<WriteResult>;
  benchResult(r: { runId: string; taskId: string; solved: boolean; failedStep: string | null; engineerSeconds: number; filesChanged: number }): Promise<WriteResult>;
  /** step 7: `raced-out` (S7-R11) only to an image whose `config` reports population: true (only a raced run ends so) */
  benchEnd(e: { runId: string; state: 'done' | 'stopped' | 'error' | 'raced-out'; solved: number; total: number; engineerSeconds: number }): Promise<WriteResult>;
  /** `bench-count-today`: runs of that purpose started since UTC midnight, whatever their state */
  benchCountToday(purpose: BenchPurpose): Promise<number>;
  /** `bench-cached` (Task 6): the newest `done` run of that strategy, split and base within maxAgeDays (≤ 7), or null */
  benchCached(q: { strategyVersion: number; split: BenchSplit; benchBase: string; maxAgeDays?: number }): Promise<BenchRunRow | null>;
}

/**
 * `fx.guardTest`'s answer, one type for the proof check and the bench (proof.ts). `build` (S4-R27): the Guard could not build the
 * commit's image because of its code: its history `test` end event says ok:false with failedStep 'build'. Any other failure is
 * `error` (infrastructure: never a score).
 */
export type { GuardTestAnswer };

export interface BenchEffects {
  /** evolve/bench/tasks.json of the runner's own installed copy, parsed JSON (throws when missing or unreadable) */
  benchTasks(): Promise<unknown>;
  /** step 13 (S13-R2): evolve/bench/reserve.json of the runner's own installed copy, parsed JSON; null when the file is missing */
  benchReserve(): Promise<unknown | null>;
  /**
   * step 16 (S16-R3): <runner root>/steps/<n>/pool.json of a build-pool step, parsed, with the sha256 of its bytes (one read: the same bytes are hashed and
   * parsed); null when the file is missing; a file that is not JSON throws a fixed text (no content); a read that fails (an IO error) throws a fixed text
   * with `transient: true` (final review M8: screening waits on it, where anything else about the file is a refusal)
   */
  stepPool(n: number): Promise<{ raw: unknown; sha256: string } | null>;
  /**
   * C8: the prepared commit on `base` (the revert applied, `drop` and evolve/bench/ removed) built with a temporary index in
   * <root>/bench/<run>/<task> (scratch objects), and its tree exported to <that dir>/tree for the Workshop user
   */
  benchPrepare(o: { run: string; task: string; base: string; revertPatch: string; drop: string[] }): Promise<{ changeDir: string; sha: string }>;
  /**
   * the judge commit: `parent`'s tree without every file at or under a `remove` path (S4-R34), then `files` laid on top
   * (overwriting), in repo.git (after importObjects)
   */
  benchJudgeCommit(o: { changeDir: string; parent: string; files: Record<string, string>; remove: string[]; message: string }): Promise<string>;
  // guardTest (`axion-guard test`, shared with the proof check) is declared once, in RunnerEffects (loop.ts)
  /** removes <root>/bench/<run>/<task>, <root>/bench/<run>, or (no run) everything under <root>/bench */
  benchRemove(o?: { run: string; task?: string }): Promise<void>;
}

// ---- one run ----

export type BenchOutcome =
  | { kind: 'done'; solved: number; total: number; engineerSeconds: number; perTask: Map<string, boolean>;
      /** the run's id (Task 6: the strategy-decide bench's runIds) */
      run?: string }
  /**
   * step 7 (S7-R16): a raced child's train run stopped early because even solving every remaining task could no longer reach
   * the bar; `total` is the train total (the decision counts it as a full result), `perTask` holds the judged tasks only
   */
  | { kind: 'raced-out'; solved: number; total: number; engineerSeconds: number; perTask: Map<string, boolean>; run: string }
  | { kind: 'stopped' } | { kind: 'error'; text: string };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const benchRef = (run: string, task: string) => `incoming/evolve-bench-${run}-${task}`;
const hex6 = () => randomBytes(3).toString('hex');
export const runIdAt = (now: number) => `b${new Date(now).toISOString().replace(/\D/g, '').slice(0, 14)}-${hex6()}`;

/** S10-R7: the stop reason's phrase for "the loop could claim a mission now"; the stopped-runs rule (S7-R12) does not count such a stop */
export const MISSION_CLAIMABLE = 'a mission is claimable';
/** S11-R2: the stop reason's phrase for "an `axion-evolve approve` waits for the runner lock"; like MISSION_CLAIMABLE it is not counted as a stopped run */
export const APPROVE_WAITING = 'an approve is waiting';

/**
 * C7: why a bench must stop now, or null. A stop signal, PAUSED, the quota pause or a run halt (stopReason), the Settings ›
 * Evolution pause, an approve waiting for the lock (S11-R2), self-improvement switched off (m1: a cycle's run only), or the loop could claim now: `claimable` while the day's claims are under the cap in force. Anything that
 * cannot be read is a stop (fail closed: a real change may wait). A thumbs-down revert request in `config` is NOT a stop: one
 * the runner cannot file stays listed (parked in memory only), and would stop every bench for good; a filed one is claimable.
 */
export async function benchStopReason(fx: RunnerEffects, purpose?: BenchPurpose): Promise<string | null> {
  const why = await stopReason(fx);
  if (why !== null) return why;
  let cfg;
  let changesPerDay: number | null;
  try {
    cfg = await fx.missions.config();
    changesPerDay = effectiveLimits(cfg.settings).changesPerDay;
  } catch (e) {
    return `the Evolution settings cannot be read (${msg(e).slice(0, 160)})`;
  }
  if (cfg.settings?.paused) return `paused in Settings › Evolution: ${String(cfg.settings.pauseReason ?? 'no reason given').slice(0, 160)}`;
  // S11-R2: an approve waits for the runner lock: stop between tasks (no day cap applies; the owner's approval comes first). Never names the mission.
  // An unreadable marker is no marker (the effect never throws on a bad file; a throw is a stop, fail closed).
  try { if ((await fx.approveWaiting()) !== null) return `${APPROVE_WAITING}: the runner yields the lock to it`; } catch (e) { return `the approve marker cannot be read (${msg(e).slice(0, 160)})`; }
  // m1: a cycle's run also stops when self-improvement is switched off (absent = off); a manual run does not need it on
  // step 7 (S7-R11): so do the one-off runs (aa, seed)
  if (purpose !== undefined && SELF_IMPROVE_PURPOSES.includes(purpose) && (cfg.settings as { selfImproveEnabled?: unknown } | null)?.selfImproveEnabled !== true) return 'self-improvement was switched off';
  let c: { claimable: boolean; halted?: string };
  try { c = await fx.missions.claimable(); } catch (e) { return `the claimable check failed (${msg(e).slice(0, 160)})`; }
  if (c.halted !== undefined) return `a run halt is active (${c.halted.slice(0, 160)})`;
  let h: HistoryEntry[];
  try { h = await fx.readHistory(); } catch (e) { return `the runner history cannot be read (${msg(e).slice(0, 160)})`; }
  // the day cap: nothing could be claimed today. Step 9: no day cap (a stored 0) is never reached: a claimable mission stops the bench
  if (!underLimit(claimsToday(h, fx.now()), changesPerDay)) return null;
  if (c.claimable) return `${MISSION_CLAIMABLE}: the loop claims it in the next tick`;
  return null;
}

/** step 15: the most tasks a step's screening chunk holds (screen.ts SCREENING.chunkMax; a test pins the two together) */
export const STEP_CHUNK_TASKS_MAX = 8;
/** step 15 (fix round 2, N1, N2, N3): the host ceiling of a task's engineer seconds (benchCapMs never exceeds it) */
export const STEP_TASK_CEILING_SECONDS = Math.round(CAPS.engineerMs / 1000);

/**
 * step 15 (fix round 1, C1; fix round 2, N3): a stamped run's full budget in engineer seconds: its chunk's tasks x its per-task cap, from the start
 * line's `stepRun`. A missing or malformed one (not 1..8 tasks and 1..ceiling seconds, integers) is charged at the most a chunk can cost: 8 tasks at
 * the host ceiling (fail closed: a run a restart left is then ended, never left blocking)
 */
export function stepRunBudget(s: unknown): number {
  const r = s !== null && typeof s === 'object' && !Array.isArray(s) ? s as Record<string, unknown> : null;
  const int = (v: unknown, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= hi;
  if (r !== null && int(r.tasks, STEP_CHUNK_TASKS_MAX) && int(r.capSeconds, STEP_TASK_CEILING_SECONDS)) return r.tasks * r.capSeconds;
  return STEP_CHUNK_TASKS_MAX * STEP_TASK_CEILING_SECONDS;
}

/**
 * M14: every bench run of runner-history whose start line has no end line (the runner died during it, its tree may be gone)
 * is ended `stopped` with what its task lines recorded, and an end line closes it. Never throws (an older live image's CLI
 * has no bench commands): a bench-end that fails is logged and tried again at the next start.
 */
export async function closeLeftoverBenchRuns(fx: RunnerEffects): Promise<string[]> {
  const closed: string[] = [];
  try {
    const open = new Map<string, { solved: number; total: number; seconds: number; budget?: number }>();
    for (const e of await fx.readHistory()) {
      if (e.event !== 'bench' || typeof e.run !== 'string') continue;
      // step 15 (fix round 1, C1): a step-stamped run is ended at its full budget (tasks x per-task cap): the task the restart cut off spent engineer
      // time no task line recorded, and the step's caps must see it
      if (e.outcome === 'start') open.set(e.run, { solved: 0, total: 0, seconds: 0, ...(e.stepRun !== undefined ? { budget: stepRunBudget(e.stepRun) } : {}) });
      else if (e.outcome === 'progress') {
        // m5: a holdout run writes aggregate lines only
        const o = open.get(e.run);
        if (o) { o.solved = e.solved ?? o.solved; o.total = e.total ?? o.total; o.seconds = e.seconds ?? o.seconds; }
      } else if (e.task !== undefined) {
        const o = open.get(e.run);
        if (o) { o.total++; if (e.outcome === 'solved') o.solved++; o.seconds += typeof e.seconds === 'number' ? e.seconds : 0; }
      } else open.delete(e.run);
    }
    for (const [run, o] of open) {
      try {
        const seconds = Math.max(Math.round(o.seconds), o.budget ?? 0);
        const r = await fx.missions.benchEnd({ runId: run, state: 'stopped', solved: o.solved, total: o.total, engineerSeconds: seconds });
        const how = r.ok ? `ended stopped${o.budget !== undefined ? ' (counted at its step budget)' : ''}` : `bench-end refused (${r.refusal.error}): nothing left to end`;
        await fx.appendHistory({ event: 'bench', run, outcome: 'stopped', solved: o.solved, total: o.total, seconds, reason: `left running by an earlier runner; ${how}` });
        fx.log(`bench run ${run}: left running by an earlier runner; ${how}`);
        closed.push(run);
      } catch (e) {
        fx.log(`bench run ${run}: left running, but bench-end failed (${msg(e).slice(0, 200)}); tried again at the next start`);
      }
    }
  } catch (e) {
    fx.log(`bench: the leftover runs could not be checked (${msg(e).slice(0, 200)})`);
  }
  return closed;
}

type TaskResult = { solved: boolean; failedStep: string | null; engineerSeconds: number; filesChanged: number };
type TaskAnswer = { kind: 'result'; r: TaskResult } | { kind: 'stop'; why: string } | { kind: 'error'; text: string };

/** Step 4.1 (F3): a self-improvement cycle's wall-time limit: at or past `at` (fx.now()) no bench run starts and no further task runs */
export type BenchDeadline = { at: number; reason: string };
/** step 7 (S7-R16): race a child's train run against the active's train score (racedOut after each task) */
export type BenchRace = { trainTotal: number; activeSolved: number };
export type BenchRunOptions = { strategy: { version: number; engineerGuidance: string }; split: BenchSplit; purpose: BenchPurpose; deadline?: BenchDeadline;
  /** step 7: only for a child's train run (never aa or seed: those are full scores); ignored unless split train and purpose cycle */
  race?: BenchRace;
  /**
   * step 8 (S8-R15): only with split train and purpose repeat, rejudge or (step 13) screen: the run covers exactly these tasks of the split (total
   * = the subset size). Any other purpose or split, an empty subset or an id outside the split is an error before bench-start
   * (no run row; the text never names an id). The run's own lines are the bench's own; no reason ever copies them.
   */
  tasks?: string[];
  /**
   * step 13 (S13-R2): `reserve` = the run's task set is reserve.json (its benchBase, its tasks); only for purpose screen, which
   * takes nothing else (and a task subset); the drop list is the union of both sets'. Anything else is an error before bench-start.
   * Step 16 (S16-R3): `pool` = the run's task set is the step's pool file (fx.stepPool(step.number)); only for purpose screen, with the step stamp and `pool`.
   */
  source?: 'reserve' | 'pool';
  /**
   * step 16 (S16-R3): with source `pool`, what the rules pin: the sha256 of pool.json's bytes and the pool's base (the rules' `build.base`). They are checked
   * against the very read that gives the run its tasks, so a file changed after the caller's own check starts nothing.
   */
  pool?: { fileSha256: string; base: string };
  /** step 15 (S15-R2): stamps the run with its step, rules hash and batch (written by `bench-start` in the insert); the step functions pass it */
  step?: BenchStepStamp;
  /**
   * step 7 (4a review M1): called once the run's start line is in runner-history (a run stopped before that never started: no
   * start line, no run row, and it never counts toward the 2 stopped runs a day of S7-R12)
   */
  onStart?: (run: string) => void };

/**
 * One bench run of `o.split` with `o.strategy`'s engineer guidance. Never throws. `done` only when every task of the split
 * was judged; `stopped` when it stopped before or between tasks (C7), on Claude 1's usage limit or at `o.deadline` (F3, a
 * cycle's run only); `error` for anything that makes the score unusable (no task set, a refused bench-start, a Guard error, a
 * runner error).
 */
export async function runBench(fx: RunnerEffects, o: BenchRunOptions): Promise<BenchOutcome> {
  try {
    return await benchRun(fx, o);
  } catch (e) {
    // only a failure before bench-start gets here (a history append, a kill-switch read): no run row exists
    const secrets = await fx.secrets().catch(() => [] as string[]);
    return { kind: 'error', text: secrets.length ? `the bench could not start: ${capGuidance(msg(e), secrets).slice(0, 300)}` : 'the bench could not start (details withheld: no secrets to redact them with)' };
  }
}

async function benchRun(fx: RunnerEffects, o: BenchRunOptions): Promise<BenchOutcome> {
  const secrets = await fx.secrets().catch(() => [] as string[]);
  if (secrets.length === 0) return { kind: 'error', text: 'the runner could not read its secrets (secrets/*.env); no bench without redaction' };
  const red = (s: string) => capGuidance(s, secrets);
  // step 13 (S13-R2): which runs may take the reserve (fixed texts, nothing started yet)
  if (o.purpose === 'screen' && o.source !== 'reserve' && o.source !== 'pool') return { kind: 'error', text: 'a screening run takes the reserve' };
  if (o.source === 'reserve' && o.purpose !== 'screen') return { kind: 'error', text: 'the reserve is only for a screening run' };
  if (o.source === 'pool' && o.purpose !== 'screen') return { kind: 'error', text: 'the step pool is only for a screening run' };
  if (o.source === 'pool' && (o.step === undefined || o.pool === undefined)) return { kind: 'error', text: 'a step pool run needs its step stamp and the pool pins' };
  if (o.purpose === 'screen' && o.tasks === undefined) return { kind: 'error', text: 'a screening run takes a task subset' };
  let set: BenchTaskSet;
  let drop: string[];
  try { set = parseTaskSet(await fx.benchTasks()); } catch { return { kind: 'error', text: TASK_SET_UNUSABLE }; }
  drop = benchDropList(set);
  if (o.source === 'reserve') {
    // the run's set is the reserve (its base, its tasks); no tree holds a test of either set, so the drop list is the union
    try {
      const raw = await fx.benchReserve();
      if (raw === null) return { kind: 'error', text: RESERVE_UNUSABLE };
      const reserve = parseTaskSet(raw);
      drop = [...new Set([...benchDropList(reserve), ...drop])].sort();
      set = reserve;
    } catch { return { kind: 'error', text: RESERVE_UNUSABLE }; }
  }
  if (o.source === 'pool') {
    // step 16 (S16-R3): the run's set is the step's pool file; one read gives the tasks and the sha it is checked with; the base is the rules' base
    let pool: BenchTaskSet;
    try {
      const file = await fx.stepPool(o.step!.number);
      if (file === null) return { kind: 'error', text: POOL_UNUSABLE };
      if (file.sha256 !== o.pool!.fileSha256) return { kind: 'error', text: POOL_CHANGED };
      pool = parseTaskSet(file.raw);
    } catch { return { kind: 'error', text: POOL_UNUSABLE }; }
    if (pool.benchBase !== o.pool!.base) return { kind: 'error', text: POOL_CHANGED };
    drop = [...new Set([...benchDropList(pool), ...drop])].sort();
    set = pool;
  }
  let tasks = set.tasks.filter((t) => t.split === o.split);
  if (tasks.length === 0) return { kind: 'error', text: `the task set has no ${o.split} task` };
  if (o.tasks !== undefined) {
    // step 8 (S8-R15): the subset is checked before anything starts; the texts name no task id
    if (o.split !== 'train' || (o.purpose !== 'repeat' && o.purpose !== 'rejudge' && o.purpose !== 'screen')) return { kind: 'error', text: 'a task subset is only for a train run of purpose repeat, rejudge or screen' };
    if (o.tasks.length === 0) return { kind: 'error', text: 'the task subset is empty' };
    const want = new Set(o.tasks);
    const sub = tasks.filter((t) => want.has(t.id));
    if (sub.length !== want.size) return { kind: 'error', text: 'the task subset names a task that is not in the train split' };
    tasks = sub;
  }
  if (o.purpose === 'manual') {
    let n: number;
    try { n = await fx.missions.benchCountToday('manual'); } catch (e) { return { kind: 'error', text: `the manual bench runs of today cannot be counted (${red(msg(e)).slice(0, 200)})` }; }
    if (n >= MANUAL_BENCH_PER_DAY) return { kind: 'error', text: `cap: ${n} manual bench runs today already (at most ${MANUAL_BENCH_PER_DAY} per UTC day, S4-R11)` };
  }
  let lim;
  try { lim = effectiveLimits((await fx.missions.config()).settings); } catch (e) { return { kind: 'error', text: `the Evolution settings cannot be read (${red(msg(e)).slice(0, 200)})` }; }
  // a stopped bench never takes a manual slot or a run row
  const why0 = await benchStopReason(fx, o.purpose);
  if (why0 !== null) { fx.log(`bench: not started: ${why0}`); return { kind: 'stopped' }; }
  if (o.deadline && fx.now() >= o.deadline.at) { fx.log(`bench: not started: ${o.deadline.reason}`); return { kind: 'stopped' }; }
  const guidance = capGuidance(o.strategy.engineerGuidance, secrets);
  const run = runIdAt(fx.now());
  const totals = { solved: 0, total: 0, seconds: 0 };
  const perTask = new Map<string, boolean>();
  /**
   * step 15 (fix round 2, N1): the task in flight of a step-stamped run. Every exit that ends the run without its result (a stop, an error, a throw)
   * charges it first: its measured engineer seconds when the engineer call returned normally, else the host ceiling (a cut-off call, a quota, a
   * container not confirmed gone, an infra failure, a stop before the engineer). A run without `step` charges nothing here (step 14, unchanged).
   */
  const inflight: { m: { seconds: number | null } | null } = { m: null };
  const chargeInflight = () => {
    if (o.step && inflight.m) totals.seconds += inflight.m.seconds ?? STEP_TASK_CEILING_SECONDS;
    inflight.m = null;
  };
  const hist = (e: Omit<HistoryEntry, 'at' | 'event' | 'run'>) => fx.appendHistory({ event: 'bench', run, ...e });
  /** the end: bench-end first, then the end line (a bench-end that throws leaves the run open for the next start's sweep) */
  const end = async (state: 'done' | 'stopped' | 'error' | 'raced-out', reason: string): Promise<boolean> => {
    try {
      const r = await fx.missions.benchEnd({ runId: run, state, solved: totals.solved, total: totals.total, engineerSeconds: Math.round(totals.seconds) });
      if (!r.ok) fx.log(`bench run ${run}: bench-end refused (${r.refusal.error})`);
      await hist({ outcome: state, solved: totals.solved, total: totals.total, seconds: Math.round(totals.seconds), reason: red(reason).slice(0, 300) });
      fx.log(`bench run ${run} (${o.split}, v${o.strategy.version}, ${o.purpose}): ${state}, ${totals.solved}/${totals.total}: ${red(reason).slice(0, 200)}`);
      return r.ok;
    } catch (e) {
      fx.log(`bench run ${run}: bench-end ${state} failed (${red(msg(e)).slice(0, 200)}); the next runner start ends it stopped`);
      return false;
    }
  };

  await hist({ outcome: 'start', split: o.split, purpose: o.purpose, strategyVersion: o.strategy.version, reason: `${tasks.length} tasks on ${set.benchBase.slice(0, 12)}`,
    // step 15 (fix round 1, C1): a stamped run's budget, for the restart that may cut it off
    ...(o.step ? { stepRun: { number: o.step.number, batch: o.step.batch, tasks: tasks.length, capSeconds: Math.round(benchCapMs(lim) / 1000) } } : {}) });
  o.onStart?.(run);
  // 4a review M5: a race applies to a child's train run only (purpose cycle); aa, seed and manual runs are full scores
  const race = o.split === 'train' && o.purpose === 'cycle' ? o.race : undefined;
  try {
    const s = await fx.missions.benchStart({ id: run, strategyVersion: o.strategy.version, split: o.split, benchBase: set.benchBase, purpose: o.purpose, ...(o.step ? { step: o.step } : {}) });
    if (!s.ok) {
      const r = s.refusal;
      const text = r.error === 'cap' ? `cap: ${String(r.count ?? MANUAL_BENCH_PER_DAY)} manual bench runs today already (S4-R11)` : `bench-start refused: ${r.error}`;
      await hist({ outcome: 'error', reason: text });
      return { kind: 'error', text };
    }
  } catch (e) {
    const text = `bench-start failed: ${red(msg(e)).slice(0, 300)}`;
    await hist({ outcome: 'error', reason: text.slice(0, 300) });
    return { kind: 'error', text };
  }

  try {
    for (const [i, t] of tasks.entries()) {
      if (o.deadline && fx.now() >= o.deadline.at) { await end('stopped', `stopped before task ${i + 1} of ${tasks.length}: ${o.deadline.reason}`); return { kind: 'stopped' }; }
      const why = await benchStopReason(fx, o.purpose);
      if (why !== null) { await end('stopped', `stopped before task ${i + 1} of ${tasks.length}: ${why}`); return { kind: 'stopped' }; }
      let a: TaskAnswer;
      inflight.m = { seconds: null };
      try {
        a = await runTask(fx, { run, task: t, base: set.benchBase, drop, guidance, secrets, capMs: benchCapMs(lim), meter: inflight.m });
      } finally {
        await fx.benchRemove({ run, task: t.id }).catch((e: unknown) => fx.log(`bench run ${run}: removing the tree of ${t.id} failed (${red(msg(e)).slice(0, 160)})`));
      }
      if (a.kind === 'stop') { chargeInflight(); await end('stopped', `stopped in task ${i + 1} of ${tasks.length}: ${a.why}`); return { kind: 'stopped' }; }
      if (a.kind === 'error') { chargeInflight(); await end('error', `task ${i + 1} of ${tasks.length}: ${a.text}`); return { kind: 'error', text: red(`task ${i + 1} of ${tasks.length}: ${a.text}`).slice(0, 600) }; }
      const r = a.r;
      const w = await fx.missions.benchResult({ runId: run, taskId: t.id, ...r });
      if (!w.ok) { chargeInflight(); await end('error', `bench-result refused (${w.refusal.error})`); return { kind: 'error', text: `bench-result for task ${i + 1} of ${tasks.length} refused: ${w.refusal.error}` }; }
      inflight.m = null;
      totals.total++;
      totals.seconds += r.engineerSeconds;
      if (r.solved) totals.solved++;
      // m5 (C9): holdout per-task outcomes never reach runner-history; only the running aggregate does
      if (o.split === 'holdout') await hist({ outcome: 'progress', solved: totals.solved, total: totals.total, seconds: Math.round(totals.seconds) });
      else await hist({ task: t.id, outcome: r.solved ? 'solved' : 'unsolved', seconds: r.engineerSeconds, ...(r.failedStep ? { reason: r.failedStep } : {}) });
      perTask.set(t.id, r.solved);
      // step 7 (S7-R16): a raced child stops once the bar is out of reach (the reason holds counts only, never a task id)
      const remaining = tasks.length - totals.total;
      if (race && remaining > 0 && racedOut(totals.solved, remaining, race.trainTotal, race.activeSolved)) {
        const bar = Math.min(Math.ceil(0.5 * race.trainTotal), race.activeSolved - 2);
        if (!(await end('raced-out', `raced out: ${totals.solved} solved with ${remaining} left can no longer reach ${bar} of ${race.trainTotal}`))) {
          return { kind: 'error', text: 'bench-end raced-out failed; the run is not used' };
        }
        return { kind: 'raced-out', solved: totals.solved, total: race.trainTotal, engineerSeconds: Math.round(totals.seconds), perTask, run };
      }
    }
    if (!(await end('done', `${totals.solved} of ${totals.total} solved`))) return { kind: 'error', text: 'bench-end done failed; the run is not used' };
    return { kind: 'done', solved: totals.solved, total: totals.total, engineerSeconds: Math.round(totals.seconds), perTask, run };
  } catch (e) {
    const text = `the runner failed during the bench: ${red(msg(e)).slice(0, 300)}`;
    chargeInflight();
    await end('error', text);
    return { kind: 'error', text };
  } finally {
    await fx.benchRemove({ run }).catch((e: unknown) => fx.log(`bench run ${run}: removing its trees failed (${red(msg(e)).slice(0, 160)})`));
  }
}

const unsolved = (failedStep: string, engineerSeconds: number, filesChanged: number): TaskAnswer =>
  ({ kind: 'result', r: { solved: false, failedStep, engineerSeconds, filesChanged } });

/**
 * a bench task's engineer cap: min(the engineer minutes, the wall) in force, ≥ 60 s. Step 9 (controller ruling): bench runs stay
 * comparable with the base's recorded runs (all at the host 30 min: the calibration and the judge), and must not overrun the 3 h cycle
 * wall or the re-judge's cap per base: a limit not set (a stored 0) is the host 30 min, and the cap never exceeds it (never the hang
 * guard; no noEngineerLimit, so the Workshop's 30-min clamp stays too). A set limit below 30 min still tightens it.
 */
export function benchCapMs(lim: Limits): number {
  return Math.max(60_000, Math.min(lim.engineerMs ?? CAPS.engineerMs, lim.wallMs ?? CAPS.engineerMs, CAPS.engineerMs));
}

async function runTask(fx: RunnerEffects, c: { run: string; task: BenchTask; base: string; drop: string[]; guidance: string; secrets: string[]; capMs: number;
  /** step 15 (fix round 2, N1): set to the measured engineer seconds once the engineer call has returned normally (benchRun charges it on a stop or error) */
  meter?: { seconds: number | null } }): Promise<TaskAnswer> {
  const t = c.task;
  const { changeDir, sha: prepared } = await fx.benchPrepare({ run: c.run, task: t.id, base: c.base, revertPatch: t.revertPatch, drop: c.drop });
  const title = t.request.replace(/\s+/g, ' ').trim().slice(0, 120);
  // S12-R1: the names line goes in the text only; the title (and the commit message built from it) stays the request's
  const m: Mission = { id: `B-${t.id}`, title, text: missionText(t), criteria: [], origin: 'owner' };

  // ---- engineer (one attempt, the real change's caps up to the host 30 min: benchCapMs; nothing it produced is shown anywhere) ----
  const t0 = fx.now();
  const eng = await fx.engineer({ changeDir, mission: m, attempt: 1, capMs: c.capMs, ...(c.guidance ? { guidance: c.guidance } : {}) });
  const secs = Math.max(0, Math.round((fx.now() - t0) / 1000));
  if (eng.quota) await fx.writeQuotaPause(eng.quota.until, `Claude 1's usage limit was reached (the engineer, a bench task)`);
  if (eng.containerAlive) return { kind: 'error', text: `the engineer's container could not be confirmed gone, so its tree was not used: ${eng.error ?? ''}` };
  if (eng.quota) return { kind: 'stop', why: 'Claude 1\'s usage limit was reached (the quota pause is written)' };
  if (fx.stopping()) return { kind: 'stop', why: 'the runner is stopping' };
  // S4-R27: docker, the CLI or the API failing is no score (the run ends error); a timeout or a missing report is the engineer's
  if (!eng.ok && eng.infra) return { kind: 'error', text: `the engineer's run did not happen properly (${eng.error ?? 'no detail'})` };
  if (c.meter) c.meter.seconds = secs;
  if (!eng.ok) return unsolved('engineer', secs, 0);

  // ---- commit + gates (the same gates as a real change; any hit fails the task: nothing is held for the owner) ----
  const message = `evolve(${m.id}): ${title.slice(0, 60)}\n\nBench run ${c.run}, written by ${AGENTS.engineer} in the Workshop.\n`;
  let sha: string | null;
  let d: Diff;
  try {
    sha = await fx.commit({ changeDir, parent: prepared, message });
    if (sha === null) return unsolved('engineer', secs, 0);
    d = await fx.diff(changeDir, prepared, sha);
  } catch (e) {
    return { kind: 'error', text: `the commit or diff of the engineer's tree failed (${msg(e).slice(0, 300)})` };
  }
  const g = gates({ diff: d.text, files: d.files, secrets: c.secrets, report: eng.report, message });
  if (g.secretHits.length > 0) {
    await fx.benchRemove({ run: c.run, task: t.id }); // the tree and every scratch object it made, before anything else
    fx.log(`bench ${t.id}: secret gate hit (${g.secretHits.length}); tree and scratch objects deleted`);
    return unsolved('gates', secs, d.files.length);
  }
  // S4-R34: a file at a path the prepared commit removed (another task's judge test, a hidden test, web/docs/, evolve/bench/,
  // the e2e list) is refused: the Guard would see it as a change of the bench base's file, and the tree must keep its shape
  // S4-R36: a file at this task's own judge path is exempt: the judge commit overwrites it with the judge's content
  const atRemoved = d.files.filter((f) => f.status !== 'D' && benchRemovedPath(f.path, c.drop) && !t.judgeTests.includes(f.path)).map((f) => f.path);
  if (atRemoved.length > 0) fx.log(`bench ${t.id}: the engineer wrote ${atRemoved.length} file(s) at paths the bench tree removed; gates failed`);
  if (g.protectedHits.length > 0 || g.flags.length > 0 || atRemoved.length > 0) return unsolved('gates', secs, d.files.length);
  await fx.importObjects(changeDir, c.base, sha);
  const tc = await fx.typecheck({ changeDir, sha, name: m.id });
  if (!tc.ok && tc.ran === false) return { kind: 'error', text: `the typecheck did not run (${tc.log.slice(-300)})` };
  if (!tc.ok) return unsolved('typecheck', secs, d.files.length);

  // ---- the judge: the judge files on top of the engineer's commit, at an incoming/evolve-bench-* ref (P1) ----
  // S4-R34: every removed path taken out again before the judge files go on (the gates refused any engineer file there)
  const judged = await fx.benchJudgeCommit({ changeDir, parent: sha, files: t.judgeFiles, remove: [...c.drop, ...BENCH_DROP_PATHS], message: `bench ${c.run}: the judge tests of ${t.id}\n` });
  const ref = benchRef(c.run, t.id);
  await fx.setRef(ref, judged);
  let a: GuardTestAnswer | { kind: 'stop'; why: string };
  try {
    a = await guardTestWaiting(fx, ref, t.judgeTests, c.base);
  } finally {
    await fx.deleteRef(ref).catch((e: unknown) => fx.log(`bench ${t.id}: deleting ${ref} failed (${msg(e).slice(0, 160)})`));
  }
  if (a.kind === 'stop') return a;
  // S4-R27: the engineer's code broke the Guard's image build: not solved (a structured failedStep, never stdout)
  if (a.kind === 'build') return unsolved('build', secs, d.files.length);
  if (a.kind === 'error') return { kind: 'error', text: `the Guard's test run failed: ${a.text.slice(0, 300)}` };
  if (a.kind === 'busy') return { kind: 'error', text: 'the Guard stayed busy' };
  const results = a.results;
  const solved = t.judgeTests.every((p) => results.get(p) === true);
  return solved ? { kind: 'result', r: { solved: true, failedStep: null, engineerSeconds: secs, filesChanged: d.files.length } } : unsolved('judge', secs, d.files.length);
}

/** busy (exit 4) is waited for in place (TIMING.busyWaitMs, at most busyMaxMs), with the kill switches checked between waits */
async function guardTestWaiting(fx: RunnerEffects, ref: string, judge: string[], base: string): Promise<GuardTestAnswer | { kind: 'stop'; why: string }> {
  const { scripts, serverTests } = judgeArgs(judge);
  const t0 = fx.now();
  for (;;) {
    const a = await fx.guardTest(ref, scripts, serverTests, undefined, base);
    if (a.kind !== 'busy') return a;
    if (fx.now() - t0 + TIMING.busyWaitMs > TIMING.busyMaxMs) return { kind: 'error', text: `the Guard stayed busy for ${Math.round(TIMING.busyMaxMs / 60_000)} min` };
    await fx.sleep(TIMING.busyWaitMs);
    // every between-task stop, the waiting approve (S11-R2) included: a bench waiting for a busy Guard yields the lock like one between tasks
    const why = await benchStopReason(fx);
    if (why !== null) return { kind: 'stop', why: `${why} (while waiting for the busy Guard)` };
  }
}
