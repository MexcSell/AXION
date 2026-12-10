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
// over all the step's stamped runs) and the daily cap (`dailyCapMin`, the UTC day). Each chunk is stamped {number, rulesSha256, batch}. A code pin
// or pool mismatch runs nothing and writes one F2 event a UTC day (summary {refused: 'pins'|'pool'}, no text). Without a governing step the path
// below is step 14's, unchanged. The same anti-gaming rules hold: fixed log texts, counts only, no error text in any log or event.

import { fileURLToPath } from 'node:url';
import { parseTaskSet, runBench } from './bench.ts';
import type { BenchStepStamp, BenchTaskSet } from './bench.ts';
import type { RunnerEffects } from './loop.ts';
import { onceADay, stoppedToday } from './oneoff.ts';
import { POPULATION } from './population.ts';
import { REJUDGE_QUIET_MS } from './rejudge.ts';
import { loadOldSets } from './selfimprove.ts';
import { parseStepRules } from './stepcli.ts';
import { checkPins, checkPool, resolvePool } from './steps/rules.ts';
import { batchAState, pickA } from './steps/select.ts';
import type { TaskCounts } from './steps/select.ts';
import type { StepBatch, StepRules } from '../../shared/contracts/src/evolve-steps.ts';

/** S13-R2: 3 results a task, at most 8 tasks a chunk, 200 engineer-minutes of `screen` runs on the reserve's base */
export const SCREENING = { resultsPerTask: 3, chunkMax: 8, capMin: 200 } as const;

/** what one step did: `none` (nothing to run now: the re-judge and the cycles follow), else the chunk's run outcome */
export type ScreeningResult = 'none' | 'ran' | 'stopped' | 'error';

/**
 * step 15 (S15-R4): a governing step's screening: the next chunk of its batch, or why nothing runs: `done` (batch A has no open task and every picked
 * task has its batch B results), `capped` (the total cap), `daily-cap` (the UTC day's cap) or `refused` (reason `pins` or `pool`: a mismatch)
 */
export type StepScreening = { kind: 'open'; batch: StepBatch; chunk: string[] } | { kind: 'done' | 'capped' | 'daily-cap' | 'refused'; reason: string };

export type ScreeningState =
  | { kind: 'off' }
  | { kind: 'done'; base: string; k: number; n: number; seconds: number }
  | { kind: 'open'; base: string; chunk: string[]; k: number; n: number; seconds: number }
  /** step 15: a governing step (its number, its rules hash, the rules' base); seconds null when nothing was counted (a refusal) */
  | { kind: 'step'; number: number; rulesSha256: string; base: string; screening: StepScreening; seconds: number | null; secondsToday: number | null };

/**
 * step 15: `steps` = the caller's config reports `steps: true` (only then is `step-state` asked: an older image has no step commands); `root` = the
 * installed tree the pool and the code pins are read from (tests pass a temp dir)
 */
export type ScreeningOptions = { steps?: boolean; root?: string };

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
} as const;

/** the fixed reasons of a step's screening that is not open (`refused` carries `pins` or `pool`) */
export const STEP_SCREENING_REASONS = {
  done: 'batch A has no open task and every picked task has its batch B results',
  capped: 'the total cap is used',
  dailyCap: 'the daily cap is used',
} as const;

const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** the installed tree: this file is <root>/evolve/runner/screen.ts */
const installedRoot = (): string => fileURLToPath(new URL('../..', import.meta.url));

type GoverningStep = { number: number; sha256: string; rules: StepRules; codePins: Record<string, string> };

/** step 15: the step whose rules govern screening (frozen, with rules that have a pool), or null; rules that do not parse throw (a fixed text) */
async function governingStep(fx: RunnerEffects): Promise<GoverningStep | null> {
  const s = await fx.missions.stepState();
  if (s.step === null || s.step.state !== 'frozen' || s.rules === null) return null;
  const raw = s.rules.rules as unknown;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const pool = (raw as Record<string, unknown>).pool;
  if (pool === null || typeof pool !== 'object' || Array.isArray(pool)) return null;
  return { number: s.step.number, sha256: s.rules.sha256, rules: parseStepRules(raw), codePins: s.rules.codePins };
}

/**
 * step 15 (S15-R4, R10): a governing step's state. The pins and the pool are checked first (the files only; a mismatch is `refused` with no count
 * read): the pool must resolve to its frozen hash and count under `root`, and the reserve a screening run takes (fx.benchReserve) must be the pool's
 * reserve (its version and base) with every pool task in its train split. Then batch A's counts (with the earlier unstamped screen runs when the rules
 * say so), batch B's when A has no open task, and the caps (the step's stamped engineer seconds, all time and the UTC day).
 */
async function stepReadState(fx: RunnerEffects, g: GoverningStep, root: string): Promise<ScreeningState> {
  const S = g.rules.screening;
  const base = g.rules.pool.benchBase;
  const head = { kind: 'step' as const, number: g.number, rulesSha256: g.sha256, base };
  const refused = (reason: 'pins' | 'pool'): ScreeningState => ({ ...head, screening: { kind: 'refused', reason }, seconds: null, secondsToday: null });
  if (checkPins(g.codePins, root).length > 0) return refused('pins');
  if (checkPool(g.rules, root) !== 'ok') return refused('pool');
  const ids = resolvePool(g.rules, root).ids;
  let reserve: BenchTaskSet;
  try { reserve = parseTaskSet(await fx.benchReserve()); } catch { return refused('pool'); }
  const train = new Set(reserve.tasks.filter((t) => t.split === 'train').map((t) => t.id));
  if (reserve.version !== g.rules.pool.reserveVersion || reserve.benchBase !== base || ids.some((id) => !train.has(id))) return refused('pool');
  const index = new Map(ids.map((id, i) => [id, i]));
  const read = async (batch: StepBatch, includeUnstamped: boolean): Promise<{ counts: TaskCounts; seconds: number; secondsToday: number }> => {
    const c = await fx.missions.benchTaskCounts({ benchBase: base, purpose: 'screen', step: { number: g.number, batch, includeUnstamped } });
    if (c.secondsToday === undefined) throw new Error('the counts of a step carry no seconds of the day');
    const of = new Map(c.tasks.map((t) => [t.taskId, t]));
    return { counts: new Map(ids.map((id) => [id, { s: of.get(id)?.solved ?? 0, n: of.get(id)?.of ?? 0 }])), seconds: c.seconds, secondsToday: c.secondsToday };
  };
  /** the fewest results first, ties in the pool's order, at most chunkMax */
  const chunkOf = (open: string[], counts: TaskCounts): string[] =>
    [...open].sort((x, y) => counts.get(x)!.n - counts.get(y)!.n || index.get(x)! - index.get(y)!).slice(0, SCREENING.chunkMax);
  const a = await read('A', S.countEarlierScreen);
  let next: StepScreening | null = null;
  const stateA = batchAState(a.counts, S);
  if (stateA.open.length > 0) next = { kind: 'open', batch: 'A', chunk: chunkOf(stateA.open, a.counts) };
  else {
    const picked = pickA(a.counts, g.rules.select);
    if (picked.length > 0 && S.batchBResults > 0) {
      const b = await read('B', false);
      const open = picked.filter((id) => b.counts.get(id)!.n < S.batchBResults);
      if (open.length > 0) next = { kind: 'open', batch: 'B', chunk: chunkOf(open, b.counts) };
    }
  }
  // a chunk never starts at a cap; the cap never cuts a running chunk
  const screening: StepScreening = next === null ? { kind: 'done', reason: STEP_SCREENING_REASONS.done }
    : a.seconds >= S.capMin * 60 ? { kind: 'capped', reason: STEP_SCREENING_REASONS.capped }
      : a.secondsToday >= S.dailyCapMin * 60 ? { kind: 'daily-cap', reason: STEP_SCREENING_REASONS.dailyCap }
        : next;
  return { ...head, screening, seconds: a.seconds, secondsToday: a.secondsToday };
}

/** the state, and whether it is off because the image has no screening (the step's log line; screeningState writes no log) */
async function readState(fx: RunnerEffects, set: BenchTaskSet, o: ScreeningOptions = {}): Promise<{ state: ScreeningState; noFlag: boolean }> {
  // step 15: a governing step replaces the version pairing (asked only of an image whose config reports steps)
  if (o.steps === true) {
    const g = await governingStep(fx);
    if (g !== null) return { state: await stepReadState(fx, g, o.root ?? installedRoot()), noFlag: false };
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
 * S13-R2: the screening's state on `set`, shared by the step and `axion-evolve population` (so they never disagree): off (no flag,
 * no usable reserve, a reserve not of the set's version (S14-R3), or the reserve's base is the set's), done (no task under 3 results, or the cap used),
 * or open with the next chunk. k = Σ min(results, 3) over the reserve, n = the reserve's size. Writes nothing, logs nothing; a CLI or
 * file read failure throws (the callers catch it).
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

/** step 15: one F2 event a UTC day per refusal kind (counts and fixed words only, no text); a failed write is tried again at the next read */
async function refusalEvent(fx: RunnerEffects, number: number, what: 'pins' | 'pool'): Promise<void> {
  onceADay(fx, `screening-step-${what}`, what === 'pins' ? SCREENING_TEXTS.stepPins : SCREENING_TEXTS.stepPool);
  const m = mapOf(refusedDay, fx);
  const key = `${number}:${what}`;
  const day = dayOf(fx.now());
  if (m.get(key) === day) return;
  try {
    await fx.missions.stepEvent({ number, fn: 'F2', actor: 'runner', summary: { refused: what }, textMd: null });
    m.set(key, day);
  } catch { /* never its text; the next read tries again */ }
}

async function step(fx: RunnerEffects, set: BenchTaskSet, o: ScreeningOptions): Promise<ScreeningResult> {
  const now = fx.now();
  if (mapOf(holdDay, fx).get(set.benchBase) === dayOf(now)) return 'none';
  const { state, noFlag } = await readState(fx, set, o);
  if (noFlag) onceADay(fx, 'screening-no-flag', SCREENING_TEXTS.noFlag);
  let chunk: string[];
  let stamp: BenchStepStamp | undefined;
  if (state.kind === 'step') {
    const sc = state.screening;
    if (sc.kind === 'refused') { await refusalEvent(fx, state.number, sc.reason === 'pins' ? 'pins' : 'pool'); return 'none'; }
    if (sc.kind !== 'open') {
      onceADay(fx, `screening-step-${sc.kind}`, sc.kind === 'capped' ? SCREENING_TEXTS.stepCapped : sc.kind === 'daily-cap' ? SCREENING_TEXTS.stepDailyCap : SCREENING_TEXTS.stepDone);
      return 'none';
    }
    chunk = sc.chunk;
    stamp = { number: state.number, rulesSha256: state.rulesSha256, batch: sc.batch };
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
  const out = await runBench(fx, { strategy: { version: active.version, engineerGuidance: active.engineerGuidance }, split: 'train', purpose: 'screen', source: 'reserve',
    tasks: chunk, ...(stamp ? { step: stamp } : {}), onStart: (run) => { began = run; } });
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
