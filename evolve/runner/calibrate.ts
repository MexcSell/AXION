// Step 8 (Task 1, design §5.2, §5.3, S8-R12): the one source of the sequential promotion rule (SEQUENTIAL, sequentialStep, repeatSubset)
// and of the evidence table: a seeded simulation over evolve/bench/calibration.json (sorted rates, no task ids). Pure: imports only node:.
// Run as a script (`node evolve/runner/calibrate.ts`) it prints the table.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Thresholds on d = (the child's solved count) - (the active's mean count) after run k. Nowhere else in the runner. */
export const SEQUENTIAL = { go: 1 / 2, pass2: 2, continue2: 1, pass3: 4 / 3 } as const;
export type SeqStep = 'refuse' | 'continue' | 'pass';

/** A bar as text ("+0.5", "+1", "+2", "+1.33"): every text that states a bar is built with this, never typed (S10-R4). */
export function barText(x: number): string {
  return `+${Number(x.toFixed(2))}`;
}

/** Every d is a multiple of 1/6 and float sums miss the bars (19/3 - 5 < 4/3), so compare in sixths. */
const sixths = (x: number): number => Math.round(6 * x);

export function sequentialStep(k: 1 | 2 | 3, d: number): SeqStep {
  const s = sixths(d);
  if (k === 1) return s < sixths(SEQUENTIAL.go) ? 'refuse' : 'continue';
  if (k === 2) return s >= sixths(SEQUENTIAL.pass2) ? 'pass' : s < sixths(SEQUENTIAL.continue2) ? 'refuse' : 'continue';
  return s >= sixths(SEQUENTIAL.pass3) ? 'pass' : 'refuse';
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

export type Calibration = { benchBase: string; runs: number; rates: number[]; minutesPerTask: number };
export const CALIBRATION_FILE = new URL('../bench/calibration.json', import.meta.url);

const CALIBRATION_KEYS = ['benchBase', 'runs', 'rates', 'minutesPerTask'];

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
  return { benchBase: o.benchBase, runs: o.runs, rates: [...rates], minutesPerTask: o.minutesPerTask };
}

export const CALIBRATION_SEED = 20261203;
export const CALIBRATION_DRAWS = 100_000;
/** The holdout part has 6 tasks (evolve/bench/tasks.json); a test pins this against the file (S8-R8). */
export const CALIBRATION_HOLDOUT_TASKS = 6;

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

export const CHILDREN: readonly { name: string; shift: number; novel: number }[] = [
  { name: '1 task worse', shift: -1, novel: 0 },
  { name: 'the same', shift: 0, novel: 0 },
  { name: '1 task better', shift: 1, novel: 0 },
  { name: '2 tasks better', shift: 2, novel: 0 },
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
  cal: Calibration, child: readonly number[], o: { draws?: number; seed?: number; holdoutTasks?: number; active?: SimActive } = {},
): Omit<CalibrationRow, 'child'> {
  const draws = o.draws ?? CALIBRATION_DRAWS;
  const holdout = o.holdoutTasks ?? CALIBRATION_HOLDOUT_TASKS;
  const activeShape = o.active ?? 'aa';
  const rand = mulberry32(o.seed ?? CALIBRATION_SEED);
  const base = cal.rates;
  const n = base.length;
  const indexes = Array.from({ length: n }, (_, i) => i);
  // draw-invariant: the recorded rates x runs
  const known = (i: number): { solved: number; of: number } => ({ solved: Math.round(base[i]! * cal.runs), of: cal.runs });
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
    let step = sequentialStep(1, total() - activeMean);
    if (step === 'continue') {
      const subset = repeatSubset(indexes, known, (i) => run1[i]!);
      for (const k of [2, 3] as const) {
        if (k === 2) second++; else third++;
        for (const i of subset) { solved[i] = solved[i]! + (rand() < child[i]! ? 1 : 0); runsOf[i] = runsOf[i]! + 1; }
        tasksRun += subset.length;
        step = sequentialStep(k, total() - activeMean);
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

export function calibrationTable(cal: Calibration, o: { draws?: number; seed?: number; active?: SimActive } = {}): CalibrationRow[] {
  return CHILDREN.map((c) => ({ child: c.name, ...simulate(cal, childRates(cal.rates, c), o) }));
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

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const cal = parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8')));
  for (const active of ['aa', 'rejudged'] as const) {
    console.log(`Active: ${active === 'aa' ? 'two full runs (A/A)' : 'one full run and two repeat runs on the subset (as on live)'}`);
    console.log(tableMarkdown(cal, calibrationTable(cal, { active }), { draws: CALIBRATION_DRAWS, seed: CALIBRATION_SEED }));
    console.log('');
  }
}
