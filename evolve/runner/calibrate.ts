// Step 8 (Task 1, design §5.2, §5.3, S8-R12): the one source of the sequential promotion rule (SEQUENTIAL, sequentialStep, repeatSubset)
// and of the evidence table: a seeded simulation over evolve/bench/calibration.json (sorted rates, no task ids). Pure: imports only node:.
// Step 12 (Task 5, S12-R7/R8/R10): the strict install bars, the children named by their per-task shift, the one-task view, the fixed
// list of bar sets with `chooseBars` and the bounds, holdout 8. Run as a script (`node evolve/runner/calibrate.ts`) it prints the table
// for both shapes of the active, the one-task view and `chooseBars`' result.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** A set of thresholds on d = (the child's solved count) - (the active's mean count) after run k; each a multiple of 1/6. */
export type Bars = { readonly go: number; readonly continue2: number; readonly pass2: number; readonly pass3: number };

/**
 * The install bars (S12-R7): the one source in the runner, mirrored by `EVOLVE_SEQUENTIAL` in the contract (pinned equal by a test).
 * Run 1: under `go` refused; run 2: `pass2` or more passes, under `continue2` refused; run 3: `pass3` or more passes.
 * S13-R5: set (a) of the fixed list, chosen by `chooseBars` on the 8-run calibration on B13 (`calibration.json`): no set meets
 * the power bound on both shapes, and (a) is the first that meets every error bound. Go-live 2 shipped (b), chosen on the
 * provisional calibration; this is the third go-live S13-R5 provides for. S14-R6: the binding 16-run calibration on B14 keeps
 * (a): no set of (a) to (d) meets every bound, and the S12-R7 fallback picks (a).
 */
export const SEQUENTIAL: Bars = { go: 1, pass2: 5 / 2, continue2: 3 / 2, pass3: 5 / 3 };
export type SeqStep = 'refuse' | 'continue' | 'pass';

/**
 * The fixed list, in order. S12-R7: (a) step 12's install bars and the third go-live's (S13-R5), (b) go 1, continue2 3/2, pass2 3, pass3 2, (c) go 1, continue2 2, pass2 3,
 * pass3 7/3, (d) go 3/2, continue2 2, pass2 3, pass3 7/3: (b) to (d) are each stricter on "the same" than (a) and can repair only the
 * false-pass bounds. S13-R5: (a) is a literal (changing SEQUENTIAL never changes the list) and (e) go 1, continue2 3/2, pass2 2,
 * pass3 3/2 is looser: only (e) can add power, and the 2% bound still checks it. `chooseBars` never lets `pickBars` see (e).
 */
export const BAR_SETS: readonly Bars[] = [
  { go: 1, continue2: 3 / 2, pass2: 5 / 2, pass3: 5 / 3 },
  { go: 1, continue2: 3 / 2, pass2: 3, pass3: 2 },
  { go: 1, continue2: 2, pass2: 3, pass3: 7 / 3 },
  { go: 3 / 2, continue2: 2, pass2: 3, pass3: 7 / 3 },
  { go: 1, continue2: 3 / 2, pass2: 2, pass3: 3 / 2 },
];

/** A bar as text ("+1", "+1.5", "+2.5", "+1.67"): every text that states a bar is built with this, never typed (S10-R4). */
export function barText(x: number): string {
  return `+${Number(x.toFixed(2))}`;
}

/** Every d is a multiple of 1/6 and float sums miss the bars (26/3 - 7 < 5/3), so compare in sixths. */
const sixths = (x: number): number => Math.round(6 * x);

export function sequentialStep(k: 1 | 2 | 3, d: number, bars: Bars = SEQUENTIAL): SeqStep {
  const s = sixths(d);
  if (k === 1) return s < sixths(bars.go) ? 'refuse' : 'continue';
  if (k === 2) return s >= sixths(bars.pass2) ? 'pass' : s < sixths(bars.continue2) ? 'refuse' : 'continue';
  return s >= sixths(bars.pass3) ? 'pass' : 'refuse';
}

/**
 * Which tasks the repeat runs cover (§5.3), in `ids` order: a task nobody knows (`of === 0`), one that varied (`0 < solved < of`),
 * and one the child's run 1 moved off a constant (`first` solved a task that was always unsolved, or failed one that was always solved).
 */
export function repeatSubset<K>(ids: readonly K[], known: (id: K) => { solved: number; of: number }, first: (id: K) => boolean): K[] {
  return ids.filter((id) => {
    const { solved, of } = known(id);
    if (of === 0) return true;
    if (solved > 0 && solved < of) return true;
    return solved === 0 ? first(id) : !first(id);
  });
}

/** `runsPerRate` (S13-R5, optional): how many results each rate rests on; absent = `runs` for every task. */
export type Calibration = { benchBase: string; runs: number; rates: number[]; minutesPerTask: number; runsPerRate?: number[] };
export const CALIBRATION_FILE = new URL('../bench/calibration.json', import.meta.url);

const CALIBRATION_KEYS = ['benchBase', 'runs', 'rates', 'minutesPerTask', 'runsPerRate'];

export function parseCalibration(v: unknown): Calibration {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('calibration: not an object');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!CALIBRATION_KEYS.includes(k)) throw new Error(`calibration: unknown key ${k}`);
  if (typeof o.benchBase !== 'string' || !/^[0-9a-f]{40}$/.test(o.benchBase)) throw new Error('calibration: benchBase is not 40 hex');
  if (typeof o.runs !== 'number' || !Number.isInteger(o.runs) || o.runs < 2) throw new Error('calibration: runs is not an integer >= 2');
  if (!Array.isArray(o.rates) || o.rates.some((r) => typeof r !== 'number' || !(r >= 0 && r <= 1))) throw new Error('calibration: a rate is outside 0..1');
  const rates = o.rates as number[];
  if (rates.some((r, i) => i > 0 && r < rates[i - 1]!)) throw new Error('calibration: rates are not sorted ascending');
  if (typeof o.minutesPerTask !== 'number' || !(o.minutesPerTask > 0)) throw new Error('calibration: minutesPerTask is not > 0');
  const out: Calibration = { benchBase: o.benchBase, runs: o.runs, rates: [...rates], minutesPerTask: o.minutesPerTask };
  if (o.runsPerRate !== undefined) {
    const rr = o.runsPerRate;
    if (!Array.isArray(rr) || rr.length !== rates.length || rr.some((x) => typeof x !== 'number' || !Number.isInteger(x) || x < 1)) {
      throw new Error('calibration: runsPerRate is not one integer >= 1 per rate');
    }
    out.runsPerRate = [...(rr as number[])];
  }
  return out;
}

export const CALIBRATION_SEED = 20261203;
export const CALIBRATION_DRAWS = 100_000;
/** S12-R10: the holdout part has 8 tasks (the v3 evolve/bench/tasks.json); a test pins this against the file once v3 is in (S8-R8). */
export const CALIBRATION_HOLDOUT_TASKS = 8;

/** S12-R7/R8 (§5.4), each against both shapes of the active: "-0.15 per task" passes at most 2%, "+0.30 per task" at least 60%,
 * "the same" at most 15% and trains at most 45 engineer-minutes per cycle on average. S13-R5: "+0.15 per task" passes at least 50%
 * (`betterPass15`, checked by `powerMet`, not by `boundsMet`). */
export const CALIBRATION_BOUNDS = { worsePass: 0.02, betterPass: 0.6, samePass: 0.15, sameTrainMinutes: 45, betterPass15: 0.5 } as const;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** S12-R7: the children are named by their per-task shift (the model is S8-R12's, unchanged). */
export const CHILDREN: readonly { name: string; shift: number; novel: number }[] = [
  { name: '-0.15 per task', shift: -1, novel: 0 },
  { name: 'the same', shift: 0, novel: 0 },
  { name: '+0.15 per task', shift: 1, novel: 0 },
  { name: '+0.30 per task', shift: 2, novel: 0 },
  { name: 'solves 1 task nobody solved', shift: 0, novel: 1 },
  { name: 'solves 2 tasks nobody solved', shift: 0, novel: 2 },
];

/** S8-R12: every varying rate (0 < r < 1) moves by 0.15 per shift step, clamped to 0..1; the first `novel` zero rates become 0.8. */
export function childRates(rates: readonly number[], c: { shift: number; novel: number }): number[] {
  let novel = c.novel;
  return rates.map((r) => {
    if (r > 0 && r < 1) return Math.min(1, Math.max(0, r + 0.15 * c.shift));
    if (r === 0 && novel > 0) { novel--; return 0.8; }
    return r;
  });
}

/** S12-R7, for information: a child exactly `k` tasks better (or worse), whatever the set's size. */
export const ONE_TASK_CHILDREN: readonly { name: string; k: number }[] = [
  { name: '1 task worse', k: -1 },
  { name: 'the same', k: 0 },
  { name: '1 task better', k: 1 },
  { name: '2 tasks better', k: 2 },
];

/** Every varying rate (0 < r < 1) moves by k / (the number of varying rates), clamped to 0..1; the constant rates stay. */
export function oneTaskRates(rates: readonly number[], k: number): number[] {
  const varying = rates.filter((r) => r > 0 && r < 1).length;
  return rates.map((r) => (r > 0 && r < 1 ? Math.min(1, Math.max(0, r + k / varying)) : r));
}

export type CalibrationRow = { child: string; pass: number; second: number; third: number; trainMinutes: number; cycleMinutes: number };

/**
 * How the active is drawn (S10-R2b): 'aa' is two full runs (the A/A shape of step 8); 'rejudged' is as on live: one full run, then two
 * repeat runs over `repeatSubset` of its first run (known = the recorded rates x runs), its mean per task being its share over the runs
 * that included it.
 */
export type SimActive = 'aa' | 'rejudged';

/**
 * One child against the recorded active, `draws` times (shares 0..1; minutes per cycle). The active's runs and the child's runs are
 * drawn independently per task. Run 1 covers every task (racing is not modelled: it can only lower minutes); runs 2 and 3 cover
 * `repeatSubset` over the recorded rates; the child's mean per task is its share over the runs that included it.
 */
export function simulate(
  cal: Calibration, child: readonly number[], o: { draws?: number; seed?: number; holdoutTasks?: number; active?: SimActive; bars?: Bars } = {},
): Omit<CalibrationRow, 'child'> {
  const draws = o.draws ?? CALIBRATION_DRAWS;
  const bars = o.bars ?? SEQUENTIAL;
  const holdout = o.holdoutTasks ?? CALIBRATION_HOLDOUT_TASKS;
  const activeShape = o.active ?? 'aa';
  const rand = mulberry32(o.seed ?? CALIBRATION_SEED);
  const base = cal.rates;
  const n = base.length;
  const indexes = Array.from({ length: n }, (_, i) => i);
  // draw-invariant: the recorded rates x runs
  const known = (i: number): { solved: number; of: number } => {
    const of = cal.runsPerRate?.[i] ?? cal.runs;
    return { solved: Math.round(base[i]! * of), of };
  };
  let pass = 0, second = 0, third = 0, tasksRun = 0;
  for (let draw = 0; draw < draws; draw++) {
    let activeMean = 0;
    if (activeShape === 'aa') {
      let activeSum = 0;
      for (let i = 0; i < n; i++) activeSum += (rand() < base[i]! ? 1 : 0) + (rand() < base[i]! ? 1 : 0);
      activeMean = activeSum / 2;
    } else {
      const first = indexes.map((i) => rand() < base[i]!);
      const aSolved: number[] = first.map((x) => (x ? 1 : 0));
      const aRuns = indexes.map(() => 1);
      const aSubset = repeatSubset(indexes, known, (i) => first[i]!);
      for (let r = 0; r < 2; r++) for (const i of aSubset) { aSolved[i] = aSolved[i]! + (rand() < base[i]! ? 1 : 0); aRuns[i] = aRuns[i]! + 1; }
      activeMean = indexes.reduce((s, i) => s + aSolved[i]! / aRuns[i]!, 0);
    }
    const run1 = indexes.map((i) => rand() < child[i]!);
    const solved: number[] = run1.map((x) => (x ? 1 : 0));
    const runsOf = indexes.map(() => 1);
    const total = (): number => indexes.reduce((s, i) => s + solved[i]! / runsOf[i]!, 0);
    tasksRun += n;
    let step = sequentialStep(1, total() - activeMean, bars);
    if (step === 'continue') {
      const subset = repeatSubset(indexes, known, (i) => run1[i]!);
      for (const k of [2, 3] as const) {
        if (k === 2) second++; else third++;
        for (const i of subset) { solved[i] = solved[i]! + (rand() < child[i]! ? 1 : 0); runsOf[i] = runsOf[i]! + 1; }
        tasksRun += subset.length;
        step = sequentialStep(k, total() - activeMean, bars);
        if (step !== 'continue') break;
      }
    }
    if (step === 'pass') pass++;
  }
  const trainMinutes = (tasksRun / draws) * cal.minutesPerTask;
  return {
    pass: pass / draws, second: second / draws, third: third / draws,
    trainMinutes, cycleMinutes: trainMinutes + (pass / draws) * holdout * cal.minutesPerTask,
  };
}

export type SimOptions = { draws?: number; seed?: number; active?: SimActive; bars?: Bars };

export function calibrationTable(cal: Calibration, o: SimOptions = {}): CalibrationRow[] {
  return CHILDREN.map((c) => ({ child: c.name, ...simulate(cal, childRates(cal.rates, c), o) }));
}

/** S12-R7's second view, for information (not a bound): the children of `ONE_TASK_CHILDREN`. */
export function oneTaskView(cal: Calibration, o: SimOptions = {}): CalibrationRow[] {
  return ONE_TASK_CHILDREN.map((c) => ({ child: c.name, ...simulate(cal, oneTaskRates(cal.rates, c.k), o) }));
}

/** A table per shape of the active (S10-R2b): the bounds hold against both. */
export type ShapeRows = { aa: CalibrationRow[]; rejudged: CalibrationRow[] };
const SHAPE_NAME: Record<SimActive, string> = { aa: 'active A/A', rejudged: 'active re-judged' };
const pctText = (x: number): string => `${(x * 100).toFixed(1)}%`;
const rowOf = (rows: CalibrationRow[], child: string): CalibrationRow => {
  const r = rows.find((x) => x.child === child);
  if (r === undefined) throw new Error(`calibration: no row "${child}"`);
  return r;
};

/** The bounds of `CALIBRATION_BOUNDS` that fail, as text (shape, row, number, bound); [] = all met. */
export function boundsMet(rows: ShapeRows): string[] {
  const B = CALIBRATION_BOUNDS;
  const failed: string[] = [];
  for (const shape of ['aa', 'rejudged'] as const) {
    const s = SHAPE_NAME[shape];
    const worse = rowOf(rows[shape], '-0.15 per task'), better = rowOf(rows[shape], '+0.30 per task'), same = rowOf(rows[shape], 'the same');
    if (!(worse.pass <= B.worsePass)) failed.push(`${s}: "-0.15 per task" passes ${pctText(worse.pass)} (bound: at most ${B.worsePass * 100}%)`);
    if (!(better.pass >= B.betterPass)) failed.push(`${s}: "+0.30 per task" passes ${pctText(better.pass)} (bound: at least ${B.betterPass * 100}%)`);
    if (!(same.pass <= B.samePass)) failed.push(`${s}: "the same" passes ${pctText(same.pass)} (bound: at most ${B.samePass * 100}%)`);
    if (!(same.trainMinutes <= B.sameTrainMinutes)) {
      failed.push(`${s}: "the same" trains ${same.trainMinutes.toFixed(1)} minutes per cycle (bound: at most ${B.sameTrainMinutes})`);
    }
  }
  return failed;
}

/**
 * S12-R7's rule over the tables of the fixed list, in order: the first set meeting every bound; else, among the sets meeting the 2%
 * bound in both shapes, the highest "+0.30 per task" pass (the lower of the two shapes; ties keep the earlier set); never one failing
 * the 2% bound: if none meets it, the strictest by that bound (the lowest "-0.15 per task" pass, the higher of the two shapes).
 */
export function pickBars(tables: readonly ShapeRows[]): number {
  if (tables.length === 0) throw new Error('calibration: no bar set');
  const met = tables.findIndex((t) => boundsMet(t).length === 0);
  if (met >= 0) return met;
  const worse = (t: ShapeRows): number => Math.max(rowOf(t.aa, '-0.15 per task').pass, rowOf(t.rejudged, '-0.15 per task').pass);
  const better = (t: ShapeRows): number => Math.min(rowOf(t.aa, '+0.30 per task').pass, rowOf(t.rejudged, '+0.30 per task').pass);
  const best = (score: (t: ShapeRows) => number, among: number[]): number => among.reduce((b, i) => (score(tables[i]!) > score(tables[b]!) ? i : b));
  const safe = tables.map((_, i) => i).filter((i) => worse(tables[i]!) <= CALIBRATION_BOUNDS.worsePass);
  if (safe.length > 0) return best(better, safe);
  return best((t) => -worse(t), tables.map((_, i) => i));
}

/** S13-R5: the "+0.15 per task" bound of `CALIBRATION_BOUNDS` that fails, in `boundsMet`'s format; [] = met (kept apart so `boundsMet` keeps its meaning). */
export function powerMet(rows: ShapeRows): string[] {
  const failed: string[] = [];
  for (const shape of ['aa', 'rejudged'] as const) {
    const power = rowOf(rows[shape], '+0.15 per task');
    if (!(power.pass >= CALIBRATION_BOUNDS.betterPass15)) {
      failed.push(`${SHAPE_NAME[shape]}: "+0.15 per task" passes ${pctText(power.pass)} (bound: at least ${CALIBRATION_BOUNDS.betterPass15 * 100}%)`);
    }
  }
  return failed;
}

/**
 * S13-R5's order over the tables of the fixed list (a prefix is enough): the first set meeting `boundsMet` and `powerMet`; else the
 * first meeting `boundsMet`; else `pickBars` over the sets of `BAR_SETS[0..3]` only ((e) is looser, so `pickBars` would favor it for
 * its "+0.30" even when "the same" fails). `failed` = the chosen set's `boundsMet` then `powerMet` texts.
 */
export function chooseIndex(tables: readonly ShapeRows[]): { index: number; failed: string[] } {
  if (tables.length === 0) throw new Error('calibration: no bar set');
  const unmet = (t: ShapeRows): number => boundsMet(t).length + powerMet(t).length;
  let index = tables.findIndex((t) => unmet(t) === 0);
  if (index < 0) index = tables.findIndex((t) => boundsMet(t).length === 0);
  if (index < 0) index = pickBars(tables.slice(0, 4));
  return { index, failed: [...boundsMet(tables[index]!), ...powerMet(tables[index]!)] };
}

/** S12-R7, S13-R5: the bar set to install on `cal` (a set of `BAR_SETS`, its index) and the bounds it fails ([] = every bound met). Only the controller calls it. */
export function chooseBars(cal: Calibration, o: { draws?: number; seed?: number } = {}): { set: Bars; index: number; failed: string[] } {
  const tables: ShapeRows[] = [];
  for (const bars of BAR_SETS) {
    const t = { aa: calibrationTable(cal, { ...o, bars, active: 'aa' }), rejudged: calibrationTable(cal, { ...o, bars, active: 'rejudged' }) };
    tables.push(t);
    if (boundsMet(t).length === 0 && powerMet(t).length === 0) break; // the first set meeting every bound wins: the later ones need not be simulated
  }
  const { index, failed } = chooseIndex(tables);
  return { set: BAR_SETS[index]!, index, failed };
}

export function tableMarkdown(cal: Calibration, rows: CalibrationRow[], o: { draws: number; seed: number }): string {
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  const min = (x: number): string => x.toFixed(1);
  return [
    `Calibration on bench base ${cal.benchBase.slice(0, 12)}: ${cal.rates.length} train tasks, ${o.draws} draws, seed ${o.seed}.`,
    '',
    '| child | passes | needs run 2 | needs run 3 | train minutes | cycle minutes |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.child} | ${pct(r.pass)} | ${pct(r.second)} | ${pct(r.third)} | ${min(r.trainMinutes)} | ${min(r.cycleMinutes)} |`),
  ].join('\n');
}

/** The place of `b` in `BAR_SETS` (field by field; -1 = none). */
export function barSetIndex(b: Bars): number {
  return BAR_SETS.findIndex((x) => x.go === b.go && x.continue2 === b.continue2 && x.pass2 === b.pass2 && x.pass3 === b.pass3);
}

/** B12, the base of task set v3: its calibration.json was chosen under set (a) by step 12 (S12-R7). */
export const B12_BASE = '363189c61e73a15a419d2894d17a58eda0f6cd11';

/** B13, the base of task set v4 (S14-R5): B13's file was chosen under set (a), step 13's 8-run check, go-live 3. */
export const B13_BASE = '0619ffed3662fd06e4516735f0da1f48d9e2f88c';

/**
 * S13-R5 (the controller's ruling): the bars a committed calibration was chosen under, by its base. The current set's base: the
 * install bars, `SEQUENTIAL`. The previous set's base: a recorded fact, not a rule; B12's (set (a), step 12's choice) and, step 14
 * (S14-R5), B13's (set (a), step 13's 8-run check, go-live 3) are recorded, so any other previous-set base throws until its set is
 * recorded here. Any other base throws.
 */
export function chosenBars(calBase: string, currentBase: string, previousBase: string | null): { bars: Bars; index: number; of: 'current' | 'previous' } {
  if (calBase === currentBase) {
    const index = barSetIndex(SEQUENTIAL);
    if (index < 0) throw new Error('calibration: the install bars are not a set of the fixed list');
    return { bars: SEQUENTIAL, index, of: 'current' };
  }
  if (previousBase !== null && calBase === previousBase) {
    if (calBase === B12_BASE) return { bars: BAR_SETS[0]!, index: 0, of: 'previous' };
    // B13's file was chosen under set (a), step 13's 8-run check, go-live 3
    if (calBase === B13_BASE) return { bars: BAR_SETS[0]!, index: 0, of: 'previous' };
    throw new Error(`calibration: the previous set's file (${calBase.slice(0, 12)}) has no recorded bar set: record the bar set the previous file was chosen under`);
  }
  throw new Error(`calibration: ${calBase.slice(0, 12)} is the base of neither the current task set nor the previous one`);
}

/** `chosenBars` on the bench files: tasks.json and, for a set of version n, tasks-v<n-1>.json if it exists (S13-R4). */
export function chosenBarsOnDisk(cal: Calibration): ReturnType<typeof chosenBars> {
  const read = (name: string): { version: number; benchBase: string } =>
    JSON.parse(readFileSync(new URL(`../bench/${name}`, import.meta.url), 'utf8')) as { version: number; benchBase: string };
  const current = read('tasks.json');
  const prevFile = `tasks-v${current.version - 1}.json`;
  const previous = existsSync(new URL(`../bench/${prevFile}`, import.meta.url)) ? read(prevFile).benchBase : null;
  return chosenBars(cal.benchBase, current.benchBase, previous);
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const cal = parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8')));
  const bars = (b: Bars): string => `go ${barText(b.go)}, continue2 ${barText(b.continue2)}, pass2 ${barText(b.pass2)}, pass3 ${barText(b.pass3)}`;
  const setName = (i: number): string => `(${'abcde'[i]})`;
  const varying = cal.rates.filter((r) => r > 0 && r < 1).length;
  // S13-R5: the tables are simulated at the bars the file was chosen under (the install bars once it is the current set's)
  const chosen = chosenBarsOnDisk(cal);
  console.log(`Install bars: set ${setName(barSetIndex(SEQUENTIAL))} (${bars(SEQUENTIAL)}).`);
  if (chosen.of === 'previous') {
    console.log(`calibration.json is the previous set's (${cal.benchBase === B13_BASE ? 'B13' : 'B12'}, ${cal.benchBase.slice(0, 12)}): tables at set ${setName(chosen.index)} (${bars(chosen.bars)}), the bars it was chosen under; the install bars are set ${setName(barSetIndex(SEQUENTIAL))}.`);
  }
  console.log('');
  for (const active of ['aa', 'rejudged'] as const) {
    console.log(`Active: ${active === 'aa' ? 'two full runs (A/A)' : 'one full run and two repeat runs on the subset (as on live)'}`);
    console.log(tableMarkdown(cal, calibrationTable(cal, { active, bars: chosen.bars }), { draws: CALIBRATION_DRAWS, seed: CALIBRATION_SEED }));
    console.log('');
    console.log(`One task worse / better, whatever the size (for information): each of the ${varying} varying rates moves by k / ${varying}.`);
    console.log(tableMarkdown(cal, oneTaskView(cal, { active, bars: chosen.bars }), { draws: CALIBRATION_DRAWS, seed: CALIBRATION_SEED }));
    console.log('');
  }
  const c = chooseBars(cal);
  console.log(`chooseBars: set ${'abcde'[c.index]} (${bars(c.set)}); ${c.failed.length === 0 ? 'every bound met' : `failed: ${c.failed.join('; ')}`}.`);
}
