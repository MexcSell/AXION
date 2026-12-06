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

import { runBench } from './bench.ts';
import type { BenchTaskSet } from './bench.ts';
import type { RunnerEffects } from './loop.ts';
import { onceADay, stoppedToday } from './oneoff.ts';
import { POPULATION } from './population.ts';
import { REJUDGE_QUIET_MS } from './rejudge.ts';
import { loadOldSets } from './selfimprove.ts';

/** S13-R2: 3 results a task, at most 8 tasks a chunk, 200 engineer-minutes of `screen` runs on the reserve's base */
export const SCREENING = { resultsPerTask: 3, chunkMax: 8, capMin: 200 } as const;

/** what one step did: `none` (nothing to run now: the re-judge and the cycles follow), else the chunk's run outcome */
export type ScreeningResult = 'none' | 'ran' | 'stopped' | 'error';

export type ScreeningState =
  | { kind: 'off' }
  | { kind: 'done'; base: string; k: number; n: number; seconds: number }
  | { kind: 'open'; base: string; chunk: string[]; k: number; n: number; seconds: number };

/** the step's log lines: fixed texts (no task id, no check name, no error text) */
export const SCREENING_TEXTS = {
  noFlag: 'screening: the live image has no screening (config screening: true is missing)',
  /** the limit (POPULATION.stoppedPerPurposePerDay, 2), never the count: the text stays fixed */
  wait: 'screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)',
  unread: 'screening: not started: the settings, the reserve or its counts cannot be read; tried again within the hour',
  noActive: 'screening: not started: the database holds no active strategy',
  notStarted: 'screening: a screening run could not start; screening waits for tomorrow',
} as const;

const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** the state, and whether it is off because the image has no screening (the step's log line; screeningState writes no log) */
async function readState(fx: RunnerEffects, set: BenchTaskSet): Promise<{ state: ScreeningState; noFlag: boolean }> {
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
export async function screeningState(fx: RunnerEffects, set: BenchTaskSet): Promise<ScreeningState> {
  return (await readState(fx, set)).state;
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
export async function screeningStep(fx: RunnerEffects, set: BenchTaskSet): Promise<ScreeningResult> {
  // fix round 1: a set below version 3 (no reserve) is off for good (no CLI call, no file read): remembered afresh at every call; from
  // version 3 the pairing (S14-R3) is read in readState, with file reads only before any CLI call
  if (set.version === undefined || set.version < 3) { mapOf(noneAt, fx).set(set.benchBase, fx.now()); return 'none'; }
  // fix round 1: a known `none` asks nothing (no CLI call, no file read) and does not extend the memo (a wait or a missing flag is
  // read again once the window is over)
  if (screeningKnown(fx, set.benchBase) === 'none') return 'none';
  let r: ScreeningResult;
  try {
    r = await step(fx, set);
  } catch {
    onceADay(fx, 'screening-unread', SCREENING_TEXTS.unread);
    r = 'none';
  }
  const m = mapOf(noneAt, fx);
  if (r === 'none') m.set(set.benchBase, fx.now());
  else m.delete(set.benchBase);
  return r;
}

async function step(fx: RunnerEffects, set: BenchTaskSet): Promise<ScreeningResult> {
  const now = fx.now();
  if (mapOf(holdDay, fx).get(set.benchBase) === dayOf(now)) return 'none';
  const { state, noFlag } = await readState(fx, set);
  if (noFlag) onceADay(fx, 'screening-no-flag', SCREENING_TEXTS.noFlag);
  if (state.kind !== 'open') return 'none';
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
    tasks: state.chunk, onStart: (run) => { began = run; } });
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
