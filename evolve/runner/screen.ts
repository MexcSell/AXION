// Evolution step 13 (Task 4, design S13-R2): the screening. While the live image reports `screening: true`, the reserve (reserve.json,
// S13-R1) is usable and of the current task set's version (step 14, S14-R3: the pairing; step 13's was "the set is version 3") and
// on another base, an idle tick runs a chunk of the reserve with the active
// strategy: up to 8 reserve tasks with fewer than 3 results (the fewest first, ties in file order), purpose `screen`, source `reserve`.
// A task's results are its per-task results in `screen` runs on the reserve's base that ended done or stopped (`bench-task-counts`);
// the cap is 200 engineer-minutes of `screen` runs on that base in any state (a chunk never starts at the cap; the cap never cuts a
// running chunk). S7-R12: 2 stopped or failed `screen` runs in a UTC day wait for the next day (a stop for a claimable mission or a
// waiting approve does not count, oneoff.ts stoppedToday).
// The tick (selfimprove.ts populationTick) runs it after the one-off and before the re-judge and the cycles; the cycle cap and the
// weekly budget do not gate it. screeningKnown is its memo (as rejudgeKnown): the tick's early returns wait for it.
// Anti-gaming: the reserve's ids go only into runBench's `tasks`. Every log line here is a fixed text (counts at most); a read or run
// error text (it can quote a task id, a check name or a file) never reaches a log, a reason or a result. No history line is written here.
// Import cycle: selfimprove.ts imports this module and this module imports selfimprove.ts (loadOldSets): no imported binding is used
// at the top level here.
//
// Step 15 (S15-R4, R10): a governing step. When the caller's config reports `steps: true` (the tick passes it) and `step-state` answers a step
// that is `frozen` and whose rules have a pool, the step's frozen rules replace the version pairing and step 14's constants: the pool (resolved
// from the installed tree at every read, steps/rules.ts), batch A (each pool task up to `maxResults` results on the rules' base, counting the
// earlier unstamped `screen` runs when `countEarlierScreen`, stopping early at `earlyStopSame` results when all are the same), then batch B
// (`batchBResults` fresh results per task picked from batch A, steps/select.ts; B starts only when A has no open task), the total cap (`capMin`
// over all the step's stamped runs) and the daily cap (`dailyCapMin`, the UTC day). Each chunk is stamped {number, rulesSha256, batch}. A code pin,
// pool or rules-hash mismatch runs nothing and writes one F2 event a UTC day (summary {refused: 'pins'|'pool'|'rules'}, no text; the day is kept in
// <stepsDir>/<n>/, so a restart writes no second one). Without a governing step the path below is step 14's, unchanged. The same anti-gaming rules
// hold: fixed log texts, counts only, no error text in any log or event.
// Step 16 (S16-R3, R6): schema 2 rules. A reserve pool screens as step 15's does. A build pool screens from the step's pool file (fx.stepPool(n), a run of
// source `pool` on build.base) and only once the runner pinned it (poolFileSha256 in the rules); until then screening is silent (`off`: no event, no run),
// and a schema 2 step never takes step 14's reserve path. The file's sha256 is checked against the pin at every chunk (here, and again in runBench on the
// read that gives the run its tasks); a mismatch is a `pool` refusal. batchStatus (below) answers a screening batch's end for the plan (S16-R1).
// Fix round 1 (C1, I1): the caps are "at most". Each stamped run counts as the greater of its row's and its results' engineer seconds (the server). A
// stamped run still `running` counts as its full budget (its chunk's tasks x its per-task cap, from its start line in runner-history; a missing or
// malformed one: 8 tasks at the host ceiling) and blocks every new chunk; one a restart left (started before this process first screened, or older than
// twice its budget) is ended `stopped` at that budget through bench-end (the startup sweep, bench.ts closeLeftoverBenchRuns, does the same for a run it
// finds first). A chunk takes at most floor(room / host ceiling) tasks (fix round 2, N2: the host 30 minutes, not the settings), room = the smaller of
// what is left of the total and of the day's cap, so even a chunk whose every task runs to its cap stays within both. A run counts to the UTC day it
// started, even when it ends after 00:00 UTC. Fix round 2 (N1): a stamped run that ends on a stop, an error or a throw charges its task in flight
// (bench.ts benchRun: the measured engineer seconds, or the host ceiling when the engineer call did not return normally). Accepted margin (N4): a task's
// recorded seconds are the engineer call's wall time, which can pass the cap by the container's kill overhead (about a minute); the next read refuses.

import { mkdir, readFile, writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTaskSet, runBench, STEP_TASK_CEILING_SECONDS, stepRunBudget } from './bench.ts';
import { runnerPaths } from './config.ts';
import type { BenchStepStamp, BenchTaskSet } from './bench.ts';
import type { RunnerEffects } from './loop.ts';
import { onceADay, stoppedToday } from './oneoff.ts';
import { POPULATION } from './population.ts';
import { REJUDGE_QUIET_MS } from './rejudge.ts';
import { loadOldSets } from './selfimprove.ts';
import { parseStepRules } from './stepcli.ts';
import { buildPoolOf, checkPins, checkPool, resolveBuildPool, resolvePool, rulesSha256 } from './steps/rules.ts';
import { batchAState, pickA, screenedA } from './steps/select.ts';
import type { TaskCounts } from './steps/select.ts';
import type { AnyStepRules, StepBatch, StepPoolBuild, StepRules2 } from '../../shared/contracts/src/evolve-steps.ts';

/** S13-R2: 3 results a task, at most 8 tasks a chunk, 200 engineer-minutes of `screen` runs on the reserve's base */
export const SCREENING = { resultsPerTask: 3, chunkMax: 8, capMin: 200 } as const;

/** what one step did: `none` (nothing to run now: the re-judge and the cycles follow), else the chunk's run outcome */
export type ScreeningResult = 'none' | 'ran' | 'stopped' | 'error';

/**
 * step 15 (S15-R4): a governing step's screening: the next chunk of its batch, or why nothing runs: `done` (batch A has no open task and every picked
 * task has its batch B results), `capped` (no task fits in what is left of the total cap), `daily-cap` (none fits in the UTC day's), `busy` (a stamped
 * run of the step is still running) or `refused` (reason `pins`, `pool` or `rules`: a mismatch)
 */
export type StepScreening = { kind: 'open'; batch: StepBatch; chunk: string[] } | { kind: 'done' | 'capped' | 'daily-cap' | 'busy' | 'refused'; reason: string };
/** a stamped run a restart left running: ended `stopped` at its budget by the screening step */
export type StepOrphan = { id: string; solved: number; total: number; budget: number };

export type ScreeningState =
  | { kind: 'off' }
  | { kind: 'done'; base: string; k: number; n: number; seconds: number }
  | { kind: 'open'; base: string; chunk: string[]; k: number; n: number; seconds: number }
  /**
   * step 15: a governing step (its number, its rules hash, the rules' base, its caps in minutes); seconds and secondsToday are what the caps count
   * (a running run at its budget), null when nothing was counted (a refusal); orphans: the running runs a restart left (ended by screeningStep only);
   * poolFile (step 16): a build pool's pinned file sha256 (the file read equals it), the pin a run on it is held to
   */
  | { kind: 'step'; number: number; rulesSha256: string; base: string; poolFile?: string; screening: StepScreening; seconds: number | null; secondsToday: number | null;
    capMin: number; dailyCapMin: number; orphans: StepOrphan[] };

/**
 * step 15: `steps` = the caller's config reports `steps: true` (only then is `step-state` asked: an older image has no step commands); `root` = the
 * installed tree the pool and the code pins are read from; `stepsDir` = where the steps' own directories are (<runner root>/steps; tests pass temp dirs)
 */
export type ScreeningOptions = { steps?: boolean; root?: string; stepsDir?: string };

/** the step's log lines: fixed texts (no task id, no check name, no error text) */
export const SCREENING_TEXTS = {
  noFlag: 'screening: the live image has no screening (config screening: true is missing)',
  /** the limit (POPULATION.stoppedPerPurposePerDay, 2), never the count: the text stays fixed */
  wait: 'screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)',
  unread: 'screening: not started: the settings, the reserve or its counts cannot be read; tried again within the hour',
  noActive: 'screening: not started: the database holds no active strategy',
  notStarted: 'screening: a screening run could not start; screening waits for tomorrow',
  /** step 15: a governing step's lines */
  stepPins: 'screening: the step\'s code pins differ from the installed modules; nothing runs (S15-R2)',
  stepPool: 'screening: the step\'s pool does not resolve to its frozen hash and count; nothing runs (S15-R2)',
  stepCapped: 'screening: the step\'s total cap of engineer-minutes is used; nothing more runs',
  stepDailyCap: 'screening: the step\'s daily cap of engineer-minutes is used; waits for tomorrow',
  stepDone: 'screening: the step\'s batches A and B are complete',
  stepRules: 'screening: the step\'s rules do not hash to their frozen sha256; nothing runs (S15-R2)',
  stepBusy: 'screening: a run of the step is still running; no new chunk starts until it ends',
  stepOrphanFailed: 'screening: a step run left running by an earlier runner could not be ended; tried again within the hour',
} as const;

/** the fixed reasons of a step's screening that is not open (`refused` carries `pins` or `pool`) */
export const STEP_SCREENING_REASONS = {
  done: 'batch A has no open task and every picked task has its batch B results',
  capped: 'no task fits in what is left of the total cap',
  dailyCap: 'no task fits in what is left of the daily cap',
  busy: 'a stamped run of the step is still running',
} as const;

const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** the installed tree: this file is <root>/evolve/runner/screen.ts */
const installedRoot = (): string => fileURLToPath(new URL('../..', import.meta.url));

/** a governing step as the screening reads it: schema 1 rules, or schema 2 (step 16: a reserve or a build pool, in the frozen or the pinned form) */
type Governing = { number: number; sha256: string; rules: AnyStepRules; codePins: Record<string, string>; hashOk: boolean; build: StepPoolBuild | null };

/**
 * what the plan module (Task 8, S16-R1) gives batchStatus: the governing step's number, its schema 2 rules as stored (the pinned version for a build
 * pool) and the time version 1 was frozen (S16-R6: the earlier unstamped runs count only from before it; the server bounds them)
 */
export type GoverningStep = { number: number; rules: StepRules2; frozenAt: string };

/**
 * step 15: the step whose rules govern screening (frozen, with rules that have a pool), or null; rules that do not parse throw (a fixed text).
 * 'off': the rules are of a schema this code does not know: as S16-R3 requires, never step 14's reserve path either (the caller answers off).
 * Schema 2 (step 16) is parsed in the frozen form, else in the pinned form (the runner's version 2 of a build pool); it never gives null (no fall-through).
 */
async function governingStep(fx: RunnerEffects): Promise<Governing | 'off' | null> {
  const s = await fx.missions.stepState();
  if (s.step === null || s.step.state !== 'frozen' || s.rules === null) return null;
  const raw = s.rules.rules as unknown;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const schema = (raw as Record<string, unknown>).schema;
  if (schema !== 1 && schema !== 2) return 'off';
  if (schema === 1) {
    const pool = (raw as Record<string, unknown>).pool;
    if (pool === null || typeof pool !== 'object' || Array.isArray(pool)) return null;
  }
  let rules: AnyStepRules;
  try { rules = parseStepRules(raw); } catch (e) {
    if (schema !== 2) throw e;
    rules = parseStepRules(raw, 'pinned');
  }
  // fix round 1 (M4): the rules screened under must hash (host canonicalJson) to the frozen sha256 every chunk is stamped with
  return { number: s.step.number, sha256: s.rules.sha256, rules, codePins: s.rules.codePins, hashOk: rulesSha256(rules) === s.rules.sha256, build: buildPoolOf(rules) };
}

/** per RunnerEffects (one process): when it first read a governing step's state; a stamped run started before then was left by an earlier runner */
const firstRead = new WeakMap<RunnerEffects, number>();

/** a governing step's pool as the screening takes it: its task ids (sorted), the base the runs are on, and for a build pool the file sha256 the run is pinned to */
type StepPoolRead = { ids: string[]; base: string; poolFile?: string };
/** the fixed text a transient read of a build pool's file throws (no path, no error text) */
const POOL_READ_WAIT = 'screening: the step\'s pool file cannot be read now; read again later';

/**
 * the checks every read and every chunk makes before anything is counted (files only; a mismatch is a refusal with no count read): the rules hash, the code
 * pins, then the pool. A reserve pool must resolve to its frozen hash and count under `root`, and the reserve a screening run takes (fx.benchReserve) must
 * be the pool's reserve (its version and base) with every pool task in its train split. A build pool (step 16) is the step's pool file (fx.stepPool): its
 * sha256 must be the pin's, and it must read as a version 3 task set on `build.base` of train tasks only with the pinned hash and count.
 */
async function readStepPool(fx: RunnerEffects, g: Governing, root: string): Promise<StepPoolRead | 'pins' | 'pool' | 'rules'> {
  if (!g.hashOk) return 'rules';
  if (checkPins(g.codePins, root).length > 0) return 'pins';
  if (g.build !== null) {
    let file: { raw: unknown; sha256: string } | null;
    // final review M8: a read that fails with an IO error (marked `transient` by fx.stepPool) is no mismatch: it throws a fixed text, which every caller
    // reads as "wait, read again" (screeningStep: none; batchStatus: the plan waits a tick). Anything else (no file, not JSON) still refuses
    try { file = await fx.stepPool(g.number); } catch (e) {
      if ((e as { transient?: unknown } | null)?.transient === true) throw new Error(POOL_READ_WAIT);
      return 'pool';
    }
    if (file === null) return 'pool';
    const pin = g.build.poolFileSha256;
    try {
      const ids = resolveBuildPool(g.rules, file).ids;
      const set = parseTaskSet(file.raw);
      if (pin === undefined || set.version !== 3 || set.benchBase !== g.build.build.base || set.tasks.some((t) => t.split !== 'train')) return 'pool';
      // a run is held to the pinned file hash (Task 4 minor): resolveBuildPool checked that the read one equals it
      return { ids, base: g.build.build.base, poolFile: pin };
    } catch { return 'pool'; }
  }
  const pool = (g.rules as { pool: { benchBase: string; reserveVersion: number } }).pool;
  if (checkPool(g.rules, root) !== 'ok') return 'pool';
  const ids = resolvePool(g.rules, root).ids;
  let reserve: BenchTaskSet;
  try { reserve = parseTaskSet(await fx.benchReserve()); } catch { return 'pool'; }
  const train = new Set(reserve.tasks.filter((t) => t.split === 'train').map((t) => t.id));
  if (reserve.version !== pool.reserveVersion || reserve.benchBase !== pool.benchBase || ids.some((id) => !train.has(id))) return 'pool';
  return { ids, base: pool.benchBase };
}

type StepHead = { kind: 'step'; number: number; rulesSha256: string; base: string; capMin: number; dailyCapMin: number; poolFile?: string };
type Counted = { seconds: number; secondsToday: number; orphans: StepOrphan[] };
type Batch = { counts: TaskCounts; open: string[] };
/**
 * what the counts say, for the state and for batchStatus: refused (the reason), busy (a stamped run of the step is still running: nothing else is worked
 * out), or the batches (A's counts and open tasks; B's, read when A has no open task, or when `o.b` asks for it) and what is left of the two caps. `per` is a
 * chunk task's size at the host ceiling.
 */
type StepView =
  | { kind: 'refused'; head: StepHead; reason: 'pins' | 'pool' | 'rules' }
  | { kind: 'busy'; head: StepHead; counted: Counted }
  | { kind: 'read'; head: StepHead; counted: Counted; index: Map<string, number>; a: Batch; picked: string[]; b: Batch | null; totalRoom: number; dayRoom: number; per: number };

async function stepView(fx: RunnerEffects, g: Governing, root: string, o: { b?: 'when-a-done' | 'when-a-capped' } = {}): Promise<StepView> {
  const S = g.rules.screening;
  const now = fx.now();
  if (!firstRead.has(fx)) firstRead.set(fx, now);
  const pool = await readStepPool(fx, g, root);
  const base = typeof pool === 'string' ? (g.build?.build.base ?? (g.rules as { pool: { benchBase: string } }).pool.benchBase) : pool.base;
  const head: StepHead = { kind: 'step', number: g.number, rulesSha256: g.sha256, base, capMin: S.capMin, dailyCapMin: S.dailyCapMin, ...(typeof pool !== 'string' && pool.poolFile !== undefined ? { poolFile: pool.poolFile } : {}) };
  if (typeof pool === 'string') return { kind: 'refused', head, reason: pool };
  const ids = pool.ids;
  // I1, fix round 2 (N2): a chunk is sized at the host ceiling of a task's engineer seconds (bench.ts benchCapMs never exceeds it, whatever the
  // settings say when runBench reads them)
  const per = STEP_TASK_CEILING_SECONDS;
  const index = new Map(ids.map((id, i) => [id, i]));
  type Read = { counts: TaskCounts; seconds: number; secondsToday: number; running: { id: string; startedAt: string; seconds: number; solved: number; total: number }[] };
  const read = async (batch: StepBatch, includeUnstamped: boolean): Promise<Read> => {
    const c = await fx.missions.benchTaskCounts({ benchBase: base, purpose: 'screen', step: { number: g.number, batch, includeUnstamped } });
    if (c.secondsToday === undefined || c.running === undefined) throw new Error('the counts of a step carry no seconds of the day or running runs');
    const of = new Map(c.tasks.map((t) => [t.taskId, t]));
    return { counts: new Map(ids.map((id) => [id, { s: of.get(id)?.solved ?? 0, n: of.get(id)?.of ?? 0 }])), seconds: c.seconds, secondsToday: c.secondsToday, running: c.running };
  };
  const a = await read('A', S.countEarlierScreen);
  // C1: a running stamped run counts as its full budget; one a restart left (started before this process first read, or older than twice its
  // budget: the engineer time plus the prepare, the judge and the Guard) is an orphan the step ends
  let seconds = a.seconds, secondsToday = a.secondsToday;
  const orphans: StepOrphan[] = [];
  if (a.running.length > 0) {
    // fix round 2 (N3): a missing, unreadable or malformed start line is charged at 8 tasks at the host ceiling (stepRunBudget)
    const starts = new Map<string, unknown>();
    for (const e of await fx.readHistory()) if (e.event === 'bench' && e.outcome === 'start' && typeof e.run === 'string' && e.stepRun !== undefined) starts.set(e.run, e.stepRun);
    for (const r of a.running) {
      const st = starts.get(r.id);
      const budget = Math.max(r.seconds, stepRunBudget(st));
      const at = Date.parse(r.startedAt);
      seconds += budget - r.seconds;
      if (dayOf(at) === dayOf(now)) secondsToday += budget - r.seconds;
      if (at < firstRead.get(fx)! || now - at > 2 * stepRunBudget(st) * 1000) orphans.push({ id: r.id, solved: r.solved, total: r.total, budget });
    }
  }
  const counted = { seconds, secondsToday, orphans };
  if (a.running.length > 0) return { kind: 'busy', head, counted };
  const totalRoom = S.capMin * 60 - seconds, dayRoom = S.dailyCapMin * 60 - secondsToday;
  const aOpen = batchAState(a.counts, S).open;
  const picked = pickA(a.counts, g.rules.select);
  // B starts only when A has no open task (batchStatus also asks for it when A's open tasks can no longer run: the total cap is used)
  const wantB = picked.length > 0 && S.batchBResults > 0 && (aOpen.length === 0 || (o.b === 'when-a-capped' && totalRoom < per));
  let b: Batch | null = null;
  if (wantB) {
    const rb = await read('B', false);
    b = { counts: rb.counts, open: picked.filter((id) => rb.counts.get(id)!.n < S.batchBResults) };
  }
  return { kind: 'read', head, counted, index, a: { counts: a.counts, open: aOpen }, picked, b, totalRoom, dayRoom, per };
}

/**
 * step 15 (S15-R4, R10): a governing step's state: the view (above), as the screening's state: the pins and the pool first (the files only; a mismatch is
 * `refused` with no count read), then batch A's counts (with the earlier unstamped screen runs when the rules say so), batch B's when A has no open task,
 * and the caps (the step's stamped engineer seconds, all time and the UTC day).
 */
async function stepReadState(fx: RunnerEffects, g: Governing, root: string): Promise<ScreeningState> {
  const v = await stepView(fx, g, root);
  const { poolFile, ...head } = v.head;
  const withPool = { ...head, ...(poolFile !== undefined ? { poolFile } : {}) };
  if (v.kind === 'refused') return { ...withPool, screening: { kind: 'refused', reason: v.reason }, seconds: null, secondsToday: null, orphans: [] };
  if (v.kind === 'busy') return { ...withPool, screening: { kind: 'busy', reason: STEP_SCREENING_REASONS.busy }, ...v.counted };
  const index = v.index;
  /** the fewest results first, ties in the pool's order, at most chunkMax */
  const chunkOf = (open: string[], counts: TaskCounts): string[] =>
    [...open].sort((x, y) => counts.get(x)!.n - counts.get(y)!.n || index.get(x)! - index.get(y)!).slice(0, SCREENING.chunkMax);
  // step 16 (S16-R1): a schema 2 plan that does not name a batch never screens it (the plan is frozen with the rules)
  const planned = (p: 'batchA' | 'batchB'): boolean => g.rules.schema !== 2 || g.rules.plan.phases.includes(p);
  let next: Extract<StepScreening, { kind: 'open' }> | null = null;
  if (v.a.open.length > 0) { if (planned('batchA')) next = { kind: 'open', batch: 'A', chunk: chunkOf(v.a.open, v.a.counts) }; }
  else if (v.b !== null && v.b.open.length > 0 && planned('batchB')) next = { kind: 'open', batch: 'B', chunk: chunkOf(v.b.open, v.b.counts) };
  if (next === null) return { ...withPool, screening: { kind: 'done', reason: STEP_SCREENING_REASONS.done }, ...v.counted };
  // I1: at most as many tasks as fit, each at its full cap, in what is left of both caps (the cap never cuts a running chunk: it cannot reach it)
  const fit = Math.floor(Math.min(v.totalRoom, v.dayRoom) / v.per);
  if (fit <= 0) {
    const screening: StepScreening = v.totalRoom < v.per ? { kind: 'capped', reason: STEP_SCREENING_REASONS.capped } : { kind: 'daily-cap', reason: STEP_SCREENING_REASONS.dailyCap };
    return { ...withPool, screening, ...v.counted };
  }
  return { ...withPool, screening: { ...next, chunk: next.chunk.slice(0, fit) }, ...v.counted };
}

/**
 * Step 16 (S16-R1, R6): where a screening batch of the governing step stands, for the plan. Every field is a count or a fixed word.
 * - `refused`: the rules' hash, a code pin or the pool file differs (nothing is counted); the phase fails, and retry only checks again.
 * - `done`: batch A has no open task (every pool task is full, or stopped early), batch B has every picked task at `batchBResults`, or the total cap is
 *   used (`capped: true`, with `unscreened` the tasks left short: in A those under the early-stop size, which are never picked; in B the picked
 *   tasks (A's unscreened ones apart) under `batchBResults`, the unconfirmed ones).
 * - `waiting`: the daily cap, or the stop limit (2 stopped or failed screening runs in a UTC day, S7-R12), is used: waits, not failures.
 * - none of them: still running (or a stamped run of the step is in flight; or, for a build pool, not pinned yet).
 * The step's own state is read for the rules hash and the code pins (the argument carries neither). `o.root`/`o.stepsDir` are as ScreeningOptions.
 * Reads only; it never starts or ends a run and writes no event.
 */
export type BatchStatus = { batch: 'A' | 'B'; done: boolean; capped: boolean; waiting: 'daily-cap' | 'stop-limit' | null; unscreened: number; refused: 'pins' | 'rules' | 'pool' | null };

export async function batchStatus(fx: RunnerEffects, step: GoverningStep, batch: 'A' | 'B', o: ScreeningOptions = {}): Promise<BatchStatus> {
  const running: BatchStatus = { batch, done: false, capped: false, waiting: null, unscreened: 0, refused: null };
  const s = await fx.missions.stepState();
  // the stored version is the truth: the rules handed in must hash to its sha256 (a pinned build pool's version 2 included)
  if (s.step === null || s.step.number !== step.number || s.rules === null) return { ...running, refused: 'rules' };
  const rules: AnyStepRules = step.rules;
  const build = buildPoolOf(rules);
  const g: Governing = { number: step.number, sha256: s.rules.sha256, rules, codePins: s.rules.codePins, hashOk: rulesSha256(rules) === s.rules.sha256, build };
  if (build !== null && build.poolFileSha256 === undefined) return running; // not pinned yet: there is nothing to screen
  const v = await stepView(fx, g, o.root ?? installedRoot(), { b: 'when-a-capped' });
  if (v.kind === 'refused') return { ...running, refused: v.reason };
  if (v.kind === 'busy') return running;
  const S = g.rules.screening;
  const now = fx.now();
  const capped = v.totalRoom < v.per;
  const stopLimit = stoppedToday(await fx.readHistory(), 'screen', now) + endlessToday(fx, dayOf(now)) >= POPULATION.stoppedPerPurposePerDay;
  /** a batch with `open` tasks left: the total cap used ends it (done, capped, the count); the daily cap and the stop limit are waits; else it is running */
  const left = (open: number): BatchStatus => {
    if (capped) return { ...running, done: true, capped: true, unscreened: open };
    if (v.dayRoom < v.per) return { ...running, waiting: 'daily-cap' };
    if (stopLimit) return { ...running, waiting: 'stop-limit' };
    return running;
  };
  const short = (id: string) => !screenedA(v.a.counts.get(id)!, S);
  if (batch === 'A') return v.a.open.length === 0 ? { ...running, done: true } : left([...v.a.counts.keys()].filter(short).length);
  // batch B: its picked tasks, A's unscreened ones apart (they are never picked); it waits for A unless A is ended by the total cap
  if (v.a.open.length > 0 && !capped) return running;
  const open = v.b === null ? [] : v.b.open.filter((id) => !short(id));
  return open.length === 0 ? { ...running, done: true } : left(open.length);
}

/** the state, and whether it is off because the image has no screening (the step's log line; screeningState writes no log) */
async function readState(fx: RunnerEffects, set: BenchTaskSet, o: ScreeningOptions = {}): Promise<{ state: ScreeningState; noFlag: boolean; build?: boolean }> {
  // step 15: a governing step replaces the version pairing (asked only of an image whose config reports steps)
  if (o.steps === true) {
    const g = await governingStep(fx);
    if (g === 'off') return { state: { kind: 'off' }, noFlag: false };
    // step 16 (S16-R3): a build pool that is not pinned yet is silent (no refusal event, no run), and never step 14's path
    if (g !== null && g.build !== null && g.build.poolFileSha256 === undefined) return { state: { kind: 'off' }, noFlag: false };
    // `build`: the governing rules' pool source (Task 4 minor): screeningStep takes a run's source from it, never from what the state happens to carry
    if (g !== null) return { state: await stepReadState(fx, g, o.root ?? installedRoot()), noFlag: false, build: g.build !== null };
  }
  const off = (noFlag = false) => ({ state: { kind: 'off' } as const, noFlag });
  // fix round 1, step 14 (S14-R3): the version first, before any CLI call (file reads only): a reserve that is missing, unusable or not
  // of the set's version (reserve.version === set.version) is off; so a reserve is screened only while its own set version is current
  if (set.version === undefined || set.version < 3) return off();
  const sets = await loadOldSets(fx, set);
  if (!sets.ok || sets.reserve === null || sets.reserve.version !== set.version) return off();
  const reserve = sets.reserve;
  if ((await fx.missions.config()).screening !== true) return off(true);
  if (reserve.benchBase === set.benchBase) return off();
  const ids = reserve.tasks.filter((t) => t.split === 'train').map((t) => t.id);
  const counts = await fx.missions.benchTaskCounts({ benchBase: reserve.benchBase, purpose: 'screen' });
  const of = new Map(counts.tasks.map((t) => [t.taskId, t.of]));
  const per = ids.map((id, i) => ({ id, i, of: of.get(id) ?? 0 }));
  const k = per.reduce((s, t) => s + Math.min(t.of, SCREENING.resultsPerTask), 0);
  const chunk = per.filter((t) => t.of < SCREENING.resultsPerTask).sort((a, b) => a.of - b.of || a.i - b.i).slice(0, SCREENING.chunkMax).map((t) => t.id);
  const base = reserve.benchBase;
  const n = ids.length;
  const seconds = counts.seconds;
  if (chunk.length === 0 || seconds >= SCREENING.capMin * 60) return { state: { kind: 'done', base, k, n, seconds }, noFlag: false };
  return { state: { kind: 'open', base, chunk, k, n, seconds }, noFlag: false };
}

/**
 * S13-R2: the screening's state on `set`, shared by the step and `axion-evolve population`: off (no flag,
 * no usable reserve, a reserve not of the set's version (S14-R3), or the reserve's base is the set's), done (no task under 3 results, or the cap used),
 * or open with the next chunk. k = Σ min(results, 3) over the reserve, n = the reserve's size. Writes nothing, logs nothing; a CLI or
 * file read failure throws (the callers catch it). Step 15: with `o.steps` (both callers pass their config's `steps`), a governing step's state
 * (`kind: 'step'`). The two read the same data, but a run the runner has in flight shows to `population` as `busy` (and, in its separate process,
 * as left by an earlier runner: `population` never ends it), so they can differ while a chunk runs.
 */
export async function screeningState(fx: RunnerEffects, set: BenchTaskSet, o: ScreeningOptions = {}): Promise<ScreeningState> {
  return (await readState(fx, set, o)).state;
}

/** per set base: when a step last answered `none` (in memory: a restart reads again) */
const noneAt = new WeakMap<RunnerEffects, Map<string, number>>();
/** per set base: the UTC day screening waits out after a run that failed before its start line (in memory) */
const holdDay = new WeakMap<RunnerEffects, Map<string, string>>();
/**
 * fix round 1: per UTC day, the started screen runs of this process that came back stopped or error with no end line in
 * runner-history (bench-end or the end line failed: stoppedToday never sees them, and the server row stays running, so neither the
 * counts nor the cap move). Disjoint from stoppedToday's runs (those have an end line), so the daily limit adds the two; a run with an
 * end line keeps stoppedToday's rules (S10-R7, S11-R2: a stop for a claimable mission or a waiting approve is not counted).
 */
const endless = new WeakMap<RunnerEffects, { day: string; n: number }>();
const endlessToday = (fx: RunnerEffects, day: string): number => { const e = endless.get(fx); return e && e.day === day ? e.n : 0; };
/** step 15: per `<step>:<pins|pool>`, the UTC day its F2 refusal event was written (in memory: a restart may write one more that day) */
const refusedDay = new WeakMap<RunnerEffects, Map<string, string>>();
const mapOf = <V>(w: WeakMap<RunnerEffects, Map<string, V>>, fx: RunnerEffects): Map<string, V> => {
  const m = w.get(fx) ?? new Map<string, V>();
  w.set(fx, m);
  return m;
};

/** `none` within REJUDGE_QUIET_MS of a step on `base` (the set's base) that answered `none`; else null (unknown: the step reads) */
export function screeningKnown(fx: RunnerEffects, base: string): 'none' | null {
  const at = noneAt.get(fx)?.get(base);
  return at !== undefined && fx.now() - at < REJUDGE_QUIET_MS ? 'none' : null;
}

/**
 * One screening step on `set` (see the header): off or done → `none`; 2 stopped or failed `screen` runs today → `none` (one log line
 * a day); otherwise one chunk with the active strategy, whose outcome is the result (`ran`, `stopped`, `error`). A run that fails
 * before its start line (no history line, so S7-R12 never counts it) holds screening for the UTC day: `error` once, then `none`. A
 * read failure or a missing active is `none` with one fixed log line a day. Every `none` is remembered for screeningKnown. Never throws.
 */
export async function screeningStep(fx: RunnerEffects, set: BenchTaskSet, o: ScreeningOptions = {}): Promise<ScreeningResult> {
  // fix round 1: a set below version 3 (no reserve) is off for good (no CLI call, no file read): remembered afresh at every call; from
  // version 3 the pairing (S14-R3) is read in readState, with file reads only before any CLI call
  if (set.version === undefined || set.version < 3) { mapOf(noneAt, fx).set(set.benchBase, fx.now()); return 'none'; }
  // fix round 1: a known `none` asks nothing (no CLI call, no file read) and does not extend the memo (a wait or a missing flag is
  // read again once the window is over)
  if (screeningKnown(fx, set.benchBase) === 'none') return 'none';
  let r: ScreeningResult;
  try {
    r = await step(fx, set, o);
  } catch {
    onceADay(fx, 'screening-unread', SCREENING_TEXTS.unread);
    r = 'none';
  }
  const m = mapOf(noneAt, fx);
  if (r === 'none') m.set(set.benchBase, fx.now());
  else m.delete(set.benchBase);
  return r;
}

/**
 * step 15: one F2 event a UTC day per refusal kind (fixed words only, no text). The day is kept in <stepsDir>/<n>/screening-refused-<kind> (mode 600, the
 * directory 700; fix round 1, M2: a restart writes no second event that day) and in memory (a marker that cannot be written still holds in this
 * process). A failed event write is tried again at the next read.
 */
async function refusalEvent(fx: RunnerEffects, number: number, what: 'pins' | 'pool' | 'rules', stepsDir: string): Promise<void> {
  onceADay(fx, `screening-step-${what}`, what === 'pins' ? SCREENING_TEXTS.stepPins : what === 'pool' ? SCREENING_TEXTS.stepPool : SCREENING_TEXTS.stepRules);
  const m = mapOf(refusedDay, fx);
  const key = `${number}:${what}`;
  const day = dayOf(fx.now());
  const dir = join(stepsDir, String(number));
  const file = join(dir, `screening-refused-${what}`);
  if (m.get(key) === day) return;
  if ((await readFile(file, 'utf8').then((t) => t.trim(), () => '')) === day) { m.set(key, day); return; }
  try {
    await fx.missions.stepEvent({ number, fn: 'F2', actor: 'runner', summary: { refused: what }, textMd: null });
  } catch { return; /* never its text; the next read tries again */ }
  m.set(key, day);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    await writeFile(file, `${day}\n`, { mode: 0o600 });
    await chmod(file, 0o600);
  } catch { /* the in-memory marker holds for this process */ }
}

/**
 * C1: end each run a restart left running, `stopped` at its full budget (bench-end), with its end line (S7-R12 counts it); never throws. Fix round 2
 * (N5): a run whose end line is already in runner-history gets no second one (a bench-end refused for a run already ended, or listed again)
 */
async function endOrphans(fx: RunnerEffects, orphans: StepOrphan[]): Promise<void> {
  for (const r of orphans) {
    try {
      const e = await fx.missions.benchEnd({ runId: r.id, state: 'stopped', solved: r.solved, total: r.total, engineerSeconds: r.budget });
      const how = e.ok ? 'ended stopped by the step\'s screening (counted at its step budget)' : `bench-end refused (${e.refusal.error}): nothing left to end`;
      const ended = (await fx.readHistory()).some((h) => h.event === 'bench' && h.run === r.id && h.task === undefined && h.outcome !== 'start' && h.outcome !== 'progress');
      if (!ended) await fx.appendHistory({ event: 'bench', run: r.id, outcome: 'stopped', solved: r.solved, total: r.total, seconds: r.budget, reason: `left running by an earlier runner; ${how}` });
      fx.log(`bench run ${r.id}: left running by an earlier runner; ${how}`);
    } catch {
      onceADay(fx, 'screening-step-orphan', SCREENING_TEXTS.stepOrphanFailed);
    }
  }
}

async function step(fx: RunnerEffects, set: BenchTaskSet, o: ScreeningOptions): Promise<ScreeningResult> {
  const now = fx.now();
  if (mapOf(holdDay, fx).get(set.benchBase) === dayOf(now)) return 'none';
  const { state, noFlag, build } = await readState(fx, set, o);
  if (noFlag) onceADay(fx, 'screening-no-flag', SCREENING_TEXTS.noFlag);
  let chunk: string[];
  let stamp: BenchStepStamp | undefined;
  let pool: { fileSha256: string; base: string } | undefined;
  if (state.kind === 'step') {
    const sc = state.screening;
    if (sc.kind === 'refused') {
      await refusalEvent(fx, state.number, sc.reason === 'pins' || sc.reason === 'rules' ? sc.reason : 'pool', o.stepsDir ?? join(runnerPaths().root, 'steps'));
      return 'none';
    }
    if (sc.kind === 'busy') {
      onceADay(fx, 'screening-step-busy', SCREENING_TEXTS.stepBusy);
      await endOrphans(fx, state.orphans);
      return 'none';
    }
    if (sc.kind !== 'open') {
      onceADay(fx, `screening-step-${sc.kind}`, sc.kind === 'capped' ? SCREENING_TEXTS.stepCapped : sc.kind === 'daily-cap' ? SCREENING_TEXTS.stepDailyCap : SCREENING_TEXTS.stepDone);
      return 'none';
    }
    chunk = sc.chunk;
    stamp = { number: state.number, rulesSha256: state.rulesSha256, batch: sc.batch };
    // Task 4 minor: the source follows the rules: a build pool runs on its pool file (source `pool`), never on the reserve; one without its pinned file
    // hash is refused (it cannot happen: readStepPool refuses first)
    if (build === true) {
      if (state.poolFile === undefined) {
        await refusalEvent(fx, state.number, 'pool', o.stepsDir ?? join(runnerPaths().root, 'steps'));
        return 'none';
      }
      pool = { fileSha256: state.poolFile, base: state.base };
    }
  } else if (state.kind === 'open') chunk = state.chunk;
  else return 'none';
  const stopped = stoppedToday(await fx.readHistory(), 'screen', now) + endlessToday(fx, dayOf(now));
  if (stopped >= POPULATION.stoppedPerPurposePerDay) {
    onceADay(fx, 'screening-wait', SCREENING_TEXTS.wait);
    return 'none';
  }
  const active = await fx.missions.strategyActive();
  if (!active) {
    onceADay(fx, 'screening-no-active', SCREENING_TEXTS.noActive);
    return 'none';
  }
  let began: string | null = null;
  const out = await runBench(fx, { strategy: { version: active.version, engineerGuidance: active.engineerGuidance }, split: 'train', purpose: 'screen', source: build === true ? 'pool' : 'reserve',
    tasks: chunk, ...(stamp ? { step: stamp } : {}), ...(pool ? { pool } : {}), onStart: (run) => { began = run; } });
  if (out.kind === 'done' || out.kind === 'raced-out') return 'ran';
  if (began === null) {
    if (out.kind === 'error') {
      mapOf(holdDay, fx).set(set.benchBase, dayOf(fx.now()));
      onceADay(fx, 'screening-not-started', SCREENING_TEXTS.notStarted);
    }
    return out.kind;
  }
  // fix round 1: a started run that left no end line counts toward the daily limit here (an unreadable history: counted, fail closed)
  const run: string = began;
  const ended = await fx.readHistory().then((h) => h.some((e) => e.event === 'bench' && e.run === run && e.task === undefined
    && (e.outcome === 'stopped' || e.outcome === 'error' || e.outcome === 'done')), () => false);
  if (!ended) {
    const day = dayOf(fx.now());
    endless.set(fx, { day, n: endlessToday(fx, day) + 1 });
  }
  return out.kind;
}
