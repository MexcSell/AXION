// Step 8 (Task 1): the sequential rule, the repeat subset and the seeded calibration simulation (calibrate.ts). Pure; reads only the bench files.
// Step 12 (Task 5, S12-R7/R8/R10): the strict bars, the children named by shift, the one-task view, the fixed bar list, the bounds, holdout 8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  BAR_SETS, CALIBRATION_BOUNDS, CALIBRATION_DRAWS, CALIBRATION_FILE, CALIBRATION_HOLDOUT_TASKS, CALIBRATION_SEED, CHILDREN, ONE_TASK_CHILDREN, SEQUENTIAL,
  barText, boundsMet, calibrationTable, childRates, chooseBars, mulberry32, oneTaskRates, oneTaskView, parseCalibration, pickBars, repeatSubset,
  sequentialStep, simulate,
  type CalibrationRow,
} from './calibrate.ts';
import { EVOLVE_SEQUENTIAL, EVOLVE_SEQUENTIAL_PASS3, evolveBarText } from '../../shared/contracts/src/evolve-loop.ts';

const GOOD = {
  benchBase: 'b9d4418130c2a42a3c66f7557ce9cc4f2cb09541',
  runs: 6,
  rates: [0, 0, 0, 0, 0, 0.16666666666666666, 0.3333333333333333, 0.5, 0.5, 0.5, 0.6666666666666666, 0.8333333333333334, 1, 1],
  minutesPerTask: 1.6428571428571428,
};
const cal = () => parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8')));
const near = (a: number, b: number, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test('the constants are the design\'s (S12-R7: the install bars are the first of the fixed list; the contract mirrors them)', () => {
  assert.deepEqual(SEQUENTIAL, { go: 1, pass2: 5 / 2, continue2: 3 / 2, pass3: 5 / 3 });
  assert.equal(BAR_SETS[0], SEQUENTIAL);
  assert.deepEqual(BAR_SETS, [
    { go: 1, continue2: 3 / 2, pass2: 5 / 2, pass3: 5 / 3 },
    { go: 1, continue2: 3 / 2, pass2: 3, pass3: 2 },
    { go: 1, continue2: 2, pass2: 3, pass3: 7 / 3 },
    { go: 3 / 2, continue2: 2, pass2: 3, pass3: 7 / 3 },
  ]);
  // every bar is a multiple of 1/6 (sequentialStep compares in sixths)
  for (const b of BAR_SETS) for (const x of Object.values(b)) near(6 * x, Math.round(6 * x), 1e-9);
  assert.deepEqual({ ...EVOLVE_SEQUENTIAL }, { ...SEQUENTIAL });
  assert.equal(EVOLVE_SEQUENTIAL_PASS3, SEQUENTIAL.pass3);
  for (const x of [...Object.values(SEQUENTIAL), 1 / 2, 4 / 3, 7 / 3, 3]) assert.equal(evolveBarText(x), barText(x));
  assert.deepEqual(CALIBRATION_BOUNDS, { worsePass: 0.02, betterPass: 0.6, samePass: 0.15, sameTrainMinutes: 45 });
});

test('sequentialStep: run 1 (go 1)', () => {
  assert.equal(sequentialStep(1, 5 / 6), 'refuse');
  assert.equal(sequentialStep(1, 1), 'continue');
  assert.equal(sequentialStep(1, 1 / 2), 'refuse');
  assert.equal(sequentialStep(1, -1 / 3), 'refuse');
  assert.equal(sequentialStep(1, 7 / 6), 'continue');
  assert.equal(sequentialStep(1, 5), 'continue');
});

test('sequentialStep: run 2 (continue 3/2, pass 5/2)', () => {
  assert.equal(sequentialStep(2, 4 / 3), 'refuse');
  assert.equal(sequentialStep(2, 3 / 2), 'continue');
  assert.equal(sequentialStep(2, 7 / 3), 'continue');
  assert.equal(sequentialStep(2, 5 / 2), 'pass');
  assert.equal(sequentialStep(2, 3), 'pass');
});

test('sequentialStep: run 3 (pass 5/3; the float sums that miss the bar still pass)', () => {
  assert.equal(sequentialStep(3, 3 / 2), 'refuse');
  assert.equal(sequentialStep(3, 5 / 3), 'pass');
  assert.ok(26 / 3 - 7 < 5 / 3, 'the float really is under 5/3');
  assert.equal(sequentialStep(3, 26 / 3 - 7), 'pass');
  assert.ok(9.5 / 3 - 1.5 < 5 / 3, 'the float really is under 5/3');
  assert.equal(sequentialStep(3, 9.5 / 3 - 1.5), 'pass');
});

test('sequentialStep takes another bar set (the fixed list); the default is SEQUENTIAL', () => {
  const d = BAR_SETS[3]!;
  assert.equal(sequentialStep(1, 1, d), 'refuse');
  assert.equal(sequentialStep(1, 3 / 2, d), 'continue');
  assert.equal(sequentialStep(2, 5 / 2, d), 'continue');
  assert.equal(sequentialStep(2, 11 / 6, d), 'refuse');
  assert.equal(sequentialStep(2, 3, d), 'pass');
  assert.equal(sequentialStep(3, 2, d), 'refuse');
  assert.equal(sequentialStep(3, 7 / 3, d), 'pass');
  for (const k of [1, 2, 3] as const) for (let s = -12; s <= 24; s++) assert.equal(sequentialStep(k, s / 6, SEQUENTIAL), sequentialStep(k, s / 6));
});

test('barText builds the bars as text (S10-R4)', () => {
  assert.equal(barText(1 / 2), '+0.5');
  assert.equal(barText(1), '+1');
  assert.equal(barText(2), '+2');
  assert.equal(barText(4 / 3), '+1.33');
  assert.equal(barText(5 / 3), '+1.67');
  assert.equal(barText(5 / 2), '+2.5');
  assert.equal(barText(3 / 2), '+1.5');
  assert.equal(barText(SEQUENTIAL.go), '+1');
});

test('repeatSubset: varying tasks and broken constants', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const k: Record<string, { solved: number; of: number }> = {
    a: { solved: 2, of: 2 }, b: { solved: 1, of: 2 }, c: { solved: 0, of: 2 }, d: { solved: 0, of: 2 }, e: { solved: 2, of: 2 },
  };
  const first: Record<string, boolean> = { a: true, b: false, c: true, d: false, e: false };
  assert.deepEqual(repeatSubset(ids, (i) => k[i]!, (i) => first[i]!), ['b', 'c', 'e']);
});

test('repeatSubset: nothing known -> every task', () => {
  assert.deepEqual(repeatSubset(['a', 'b', 'c'], () => ({ solved: 0, of: 0 }), () => false), ['a', 'b', 'c']);
});

test('repeatSubset: no varying task and nothing broken -> []', () => {
  const k: Record<string, { solved: number; of: number }> = { a: { solved: 2, of: 2 }, b: { solved: 0, of: 2 } };
  assert.deepEqual(repeatSubset(['a', 'b'], (i) => k[i]!, (i) => i === 'a'), []);
});

test('the committed file is the controller\'s', () => {
  assert.deepEqual(parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8'))), GOOD);
});

test('parseCalibration refuses task ids and bad shapes', () => {
  assert.throws(() => parseCalibration({ ...GOOD, tasks: ['t1'] }));
  assert.throws(() => parseCalibration({ ...GOOD, rates: [0.5, 0.2] }));
  assert.throws(() => parseCalibration({ ...GOOD, rates: [0, 1.2] }));
  assert.throws(() => parseCalibration({ ...GOOD, runs: 1 }));
  assert.throws(() => parseCalibration({ ...GOOD, benchBase: 'abc' }));
  assert.throws(() => parseCalibration({ ...GOOD, minutesPerTask: 0 }));
  assert.throws(() => parseCalibration(null));
});

test('the calibration is for the current task set (S8-R8, S12-R7: the v2 base\'s rates until v3 data exists)', () => {
  type TaskSet = { version: number; benchBase: string; tasks: { split: string }[] };
  const read = (name: string): TaskSet => JSON.parse(readFileSync(new URL(`../bench/${name}`, import.meta.url), 'utf8')) as TaskSet;
  const tasks = read('tasks.json');
  const v2 = new URL('../bench/tasks-v2.json', import.meta.url);
  // tasks.json is v3 once tasks-v2.json exists: the file keeps the v2 base until the controller rewrites it from B12's runs
  const bases = existsSync(v2) ? [tasks.benchBase, read('tasks-v2.json').benchBase] : [tasks.benchBase];
  assert.ok(bases.includes(cal().benchBase), `${cal().benchBase} is none of ${bases.join(', ')}`);
  // S12-R10: the holdout follows the v3 set (8); today's v2 tasks.json still has its 6
  if (existsSync(v2)) assert.equal(CALIBRATION_HOLDOUT_TASKS, tasks.tasks.filter((t) => t.split === 'holdout').length);
  else assert.deepEqual([tasks.version, tasks.tasks.filter((t) => t.split === 'holdout').length], [2, 6]);
});

test('childRates', () => {
  const r = [0, 1 / 6, 0.5, 5 / 6, 1];
  const up = childRates(r, { shift: 2, novel: 0 });
  near(up[0]!, 0); near(up[2]!, 0.8); near(up[3]!, 1); near(up[4]!, 1);
  near(childRates(r, { shift: -1, novel: 0 })[1]!, 1 / 6 - 0.15);
  assert.deepEqual(CHILDREN.map((c) => [c.name, c.shift, c.novel]), [
    ['-0.15 per task', -1, 0], ['the same', 0, 0], ['+0.15 per task', 1, 0], ['+0.30 per task', 2, 0],
    ['solves 1 task nobody solved', 0, 1], ['solves 2 tasks nobody solved', 0, 2],
  ]);
  const nov = childRates([0, 0, 0, 0.5], { shift: 0, novel: 2 });
  assert.deepEqual(nov, [0.8, 0.8, 0, 0.5]);
});

test('mulberry32 is deterministic and in [0, 1)', () => {
  const a = mulberry32(7), b = mulberry32(7);
  assert.deepEqual([1, 2, 3, 4, 5].map(() => a()), [1, 2, 3, 4, 5].map(() => b()));
  const c = mulberry32(CALIBRATION_SEED);
  for (let i = 0; i < 1000; i++) { const x = c(); assert.ok(x >= 0 && x < 1); }
});

test('the table is deterministic', () => {
  assert.deepEqual(calibrationTable(cal(), { draws: 2000 }), calibrationTable(cal(), { draws: 2000 }));
  assert.deepEqual(calibrationTable(cal(), { draws: 2000 }).map((r) => r.child), CHILDREN.map((c) => c.name));
});

// S10-R2b, S12-R7/R8: both shapes of the active meet the bounds at the install bars; the numbers are this module's output at one
// decimal (100 000 draws, seed 20261203; `node evolve/runner/calibrate.ts`).
const FULL = { aa: calibrationTable(cal(), { active: 'aa' }), rejudged: calibrationTable(cal(), { active: 'rejudged' }) };
const pct1 = (x: number): string => (x * 100).toFixed(1);
for (const [active, worse, same, sameTrain, plus30] of [['aa', '0.7', '6.8', '27.8', '61.8'], ['rejudged', '0.3', '4.7', '27.1', '62.6']] as const) {
  test(`the exit bounds hold at the install bars, active ${active} (100 000 draws, the fixed seed)`, () => {
    assert.equal(CALIBRATION_DRAWS, 100_000);
    const rows = FULL[active];
    const row = (n: string) => rows.find((r) => r.child === n)!;
    assert.ok(row('-0.15 per task').pass <= 0.02, `-0.15 per task passes ${row('-0.15 per task').pass}`);
    assert.ok(row('+0.30 per task').pass >= 0.60, `+0.30 per task passes ${row('+0.30 per task').pass}`);
    assert.ok(row('the same').pass <= 0.15, `the same passes ${row('the same').pass}`);
    assert.ok(row('the same').trainMinutes <= 45, `the same: ${row('the same').trainMinutes} train minutes`);
    for (const r of rows) assert.ok(r.third <= r.second && r.second <= 1, `${r.child}: shares`);
    assert.equal(pct1(row('-0.15 per task').pass), worse);
    assert.equal(pct1(row('the same').pass), same);
    assert.equal(row('the same').trainMinutes.toFixed(1), sameTrain);
    assert.equal(pct1(row('+0.30 per task').pass), plus30);
  });
}

test('boundsMet: every bound met at the install bars on calibration.json', () => {
  assert.deepEqual(boundsMet(FULL), []);
});

/** a hand-made table: the named rows' pass share (and the same's train minutes); the others pass nothing */
const rowsOf = (o: { worse: number; same: number; plus30: number; sameMinutes?: number }): CalibrationRow[] => CHILDREN.map((c) => ({
  child: c.name, second: 0, third: 0, cycleMinutes: 0,
  pass: c.name === '-0.15 per task' ? o.worse : c.name === 'the same' ? o.same : c.name === '+0.30 per task' ? o.plus30 : 0,
  trainMinutes: c.name === 'the same' ? o.sameMinutes ?? 30 : 30,
}));
const OK = { worse: 0.01, same: 0.1, plus30: 0.7 };

test('boundsMet names each failing bound with its shape and number', () => {
  assert.deepEqual(boundsMet({ aa: rowsOf(OK), rejudged: rowsOf(OK) }), []);
  // at the bounds exactly: met
  assert.deepEqual(boundsMet({ aa: rowsOf({ worse: 0.02, same: 0.15, plus30: 0.6, sameMinutes: 45 }), rejudged: rowsOf(OK) }), []);
  const failed = boundsMet({ aa: rowsOf({ ...OK, worse: 0.025 }), rejudged: rowsOf({ worse: 0.01, same: 0.16, plus30: 0.59, sameMinutes: 45.5 }) });
  assert.deepEqual(failed, [
    'active A/A: "-0.15 per task" passes 2.5% (bound: at most 2%)',
    'active re-judged: "+0.30 per task" passes 59.0% (bound: at least 60%)',
    'active re-judged: "the same" passes 16.0% (bound: at most 15%)',
    'active re-judged: "the same" trains 45.5 minutes per cycle (bound: at most 45)',
  ]);
});

test('pickBars (S12-R7): the first set meeting every bound; else the best "+0.30" among the 2% sets; never one failing 2%', () => {
  const both = (o: { worse: number; same: number; plus30: number; sameMinutes?: number }) => ({ aa: rowsOf(o), rejudged: rowsOf(o) });
  // the first that meets every bound, even if a later one is better
  assert.equal(pickBars([both({ ...OK, same: 0.2 }), both(OK), both({ ...OK, plus30: 0.9 })]), 1);
  assert.equal(pickBars([both(OK), both({ ...OK, plus30: 0.9 })]), 0);
  // none meets every bound: among the sets meeting the 2% bound, the highest "+0.30 per task" (the lower of the two shapes)
  assert.equal(pickBars([
    both({ worse: 0.03, same: 0.1, plus30: 0.95 }),
    both({ worse: 0.02, same: 0.2, plus30: 0.8 }),
    { aa: rowsOf({ worse: 0.01, same: 0.2, plus30: 0.9 }), rejudged: rowsOf({ worse: 0.01, same: 0.2, plus30: 0.7 }) },
    both({ worse: 0.01, same: 0.1, plus30: 0.5 }),
  ]), 1);
  // a 2% failure in one shape is a 2% failure
  assert.equal(pickBars([
    { aa: rowsOf({ worse: 0.01, same: 0.2, plus30: 0.95 }), rejudged: rowsOf({ worse: 0.021, same: 0.2, plus30: 0.95 }) },
    both({ worse: 0.01, same: 0.2, plus30: 0.5 }),
  ]), 1);
  // ties keep the earlier set
  assert.equal(pickBars([both({ worse: 0.01, same: 0.2, plus30: 0.5 }), both({ worse: 0.01, same: 0.2, plus30: 0.5 })]), 0);
  // none meets the 2% bound: the strictest by that bound (the higher of the two shapes)
  assert.equal(pickBars([
    both({ worse: 0.05, same: 0.1, plus30: 0.9 }),
    { aa: rowsOf({ worse: 0.025, same: 0.1, plus30: 0.9 }), rejudged: rowsOf({ worse: 0.04, same: 0.1, plus30: 0.9 }) },
    both({ worse: 0.03, same: 0.1, plus30: 0.9 }),
  ]), 2);
});

test('chooseBars on calibration.json: a set meeting every bound', () => {
  const c = chooseBars(cal());
  console.log(`chooseBars on calibration.json: set ${c.index} ${JSON.stringify(c.set)}, failed ${JSON.stringify(c.failed)}`);
  assert.deepEqual(c.failed, []);
  assert.equal(c.set, BAR_SETS[c.index]);
  assert.equal(c.index, 0, 'the install bars meet every bound');
});

test('chooseBars falls back by the rule and names the failed bounds (a synthetic calibration no set can meet)', () => {
  // 4 varying tasks: too few for a "+0.30 per task" child to pass 60% of the time under any set of the list
  const loose = { benchBase: 'a'.repeat(40), runs: 2, rates: Array.from({ length: 4 }, () => 0.5), minutesPerTask: 0.2 };
  const c = chooseBars(loose, { draws: 4000 });
  assert.equal(c.set, BAR_SETS[c.index]);
  assert.ok(c.failed.length > 0, JSON.stringify(c));
  // final fix wave T5-4: the index the S12-R7 rule picks, re-derived here from the same tables (first wins on a tie): no set meets
  // every bound; among the sets with "-0.15 per task" at most 2% (on the higher of the two shapes) the highest "+0.30 per task" (on
  // the lower); none such: the lowest "-0.15 per task". The second calibration (6 tasks solved 80%, 2 runs) puts the first two sets
  // over 2%, so the pick is a later set
  const steep = { benchBase: 'c'.repeat(40), runs: 2, rates: Array.from({ length: 6 }, () => 0.8), minutesPerTask: 5 };
  const picked: number[] = [];
  for (const k of [loose, steep]) {
    const ck = k === loose ? c : chooseBars(k, { draws: 4000 });
    const tables = BAR_SETS.map((bars) => ({ aa: calibrationTable(k, { draws: 4000, bars, active: 'aa' }), rejudged: calibrationTable(k, { draws: 4000, bars, active: 'rejudged' }) }));
    assert.ok(tables.every((t) => boundsMet(t).length > 0), 'no set meets every bound');
    const pass = (rows: CalibrationRow[], child: string) => rows.find((r) => r.child === child)!.pass;
    const worse = tables.map((t) => Math.max(pass(t.aa, '-0.15 per task'), pass(t.rejudged, '-0.15 per task')));
    const better = tables.map((t) => Math.min(pass(t.aa, '+0.30 per task'), pass(t.rejudged, '+0.30 per task')));
    const safe = BAR_SETS.map((_, i) => i).filter((i) => worse[i] <= CALIBRATION_BOUNDS.worsePass);
    const firstBest = (score: number[], among: number[]) => among.reduce((b, i) => (score[i] > score[b] ? i : b));
    const expected = safe.length > 0 ? firstBest(better, safe) : firstBest(worse.map((w) => -w), BAR_SETS.map((_, i) => i));
    assert.equal(ck.index, expected, JSON.stringify({ worse, better, safe }));
    assert.deepEqual([ck.set, ck.failed], [BAR_SETS[expected], boundsMet(tables[expected])]);
    picked.push(ck.index);
  }
  assert.deepEqual(picked, [0, 2], 'the loose calibration keeps the install set; the steep one falls back to set (c)');
});

test('simulate: the bar set changes the outcome; the default is SEQUENTIAL', () => {
  const c = cal();
  const child = childRates(c.rates, { shift: 0, novel: 0 });
  assert.deepEqual(simulate(c, child, { draws: 3000 }), simulate(c, child, { draws: 3000, bars: SEQUENTIAL }));
  assert.ok(simulate(c, child, { draws: 3000, bars: BAR_SETS[3] }).pass < simulate(c, child, { draws: 3000 }).pass);
});

test('oneTaskView: 4 rows, each varying rate moves by k / (number of varying rates)', () => {
  assert.deepEqual(ONE_TASK_CHILDREN.map((c) => [c.name, c.k]), [['1 task worse', -1], ['the same', 0], ['1 task better', 1], ['2 tasks better', 2]]);
  const r = [0, 0.25, 0.5, 0.75, 1];
  const up = oneTaskRates(r, 1);
  near(up[0]!, 0); near(up[1]!, 0.25 + 1 / 3); near(up[2]!, 0.5 + 1 / 3); near(up[3]!, 1); near(up[4]!, 1);
  near(oneTaskRates(r, -1)[1]!, 0); near(oneTaskRates(r, -1)[2]!, 0.5 - 1 / 3);
  assert.deepEqual(oneTaskRates(r, 0), r);
  assert.deepEqual(oneTaskRates([0, 1], 2), [0, 1], 'no varying rate: nothing moves');
  const rows = oneTaskView(cal(), { draws: 2000 });
  assert.deepEqual(rows.map((x) => x.child), ['1 task worse', 'the same', '1 task better', '2 tasks better']);
  assert.deepEqual(rows, oneTaskView(cal(), { draws: 2000 }));
});

test('oneTaskView: on 16 rates of 0.5, "1 task worse" (1/16 per task) passes more often than "-0.15 per task"', () => {
  const sixteen = { benchBase: 'b'.repeat(40), runs: 8, rates: Array.from({ length: 16 }, () => 0.5), minutesPerTask: 1.6 };
  const one = oneTaskView(sixteen, { draws: 20_000 }).find((x) => x.child === '1 task worse')!;
  const perTask = calibrationTable(sixteen, { draws: 20_000 }).find((x) => x.child === '-0.15 per task')!;
  assert.ok(one.pass > perTask.pass, `${one.pass} vs ${perTask.pass}`);
});

test('the default active is the A/A shape; the live shape differs', () => {
  assert.deepEqual(calibrationTable(cal(), { draws: 2000 }), calibrationTable(cal(), { draws: 2000, active: 'aa' }));
  assert.notDeepEqual(calibrationTable(cal(), { draws: 2000, active: 'rejudged' }), calibrationTable(cal(), { draws: 2000, active: 'aa' }));
  assert.deepEqual(calibrationTable(cal(), { draws: 2000, active: 'rejudged' }), calibrationTable(cal(), { draws: 2000, active: 'rejudged' }));
});
