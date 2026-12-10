// Step 8 (Task 1): the sequential rule, the repeat subset and the seeded calibration simulation (calibrate.ts). Pure; reads only the bench files.
// Step 12 (Task 5, S12-R7/R8/R10): the strict bars, the children named by shift, the one-task view, the fixed bar list, the bounds, holdout 8.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  BAR_SETS, CALIBRATION_BOUNDS, CALIBRATION_DRAWS, CALIBRATION_FILE, CALIBRATION_HOLDOUT_TASKS, CALIBRATION_SEED, CHILDREN, ONE_TASK_CHILDREN, SEQUENTIAL,
  B12_BASE, B13_BASE, barSetIndex, barText, boundsMet, calibrationTable, childRates, chooseBars, chosenBars, chosenBarsOnDisk, mulberry32, oneTaskRates, oneTaskView,
  parseCalibration, pickBars, powerMet,
  chooseIndex, repeatSubset, sequentialStep, simulate,
  type CalibrationRow,
} from './calibrate.ts';
import { EVOLVE_SEQUENTIAL, EVOLVE_SEQUENTIAL_PASS3, evolveBarText } from '../../shared/contracts/src/evolve-loop.ts';

// S14-R6: the committed file is B14's (v5's base, read from tasks.json, never typed); its rates are v5's binding 16-run calibration.
type TaskSet = { version: number; benchBase: string; tasks: { split: string }[] };
const readSet = (name: string): TaskSet => JSON.parse(readFileSync(new URL(`../bench/${name}`, import.meta.url), 'utf8')) as TaskSet;
const GOOD = {
  // S14-R6: the binding rewrite on v5's first 16 complete train runs: the current set's base
  benchBase: readSet('tasks.json').benchBase,
  runs: 16,
  rates: [0.25, 0.3125, 0.5, 0.875, 0.9375, 0.9375, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  minutesPerTask: 1.2957682291666666,
};
const cal = () => parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8')));
/**
 * S13-R5 (controller ruling): the committed calibration is checked at the bars it was chosen under (`chosenBarsOnDisk`, shared with the
 * calibrate.ts CLI): the install bars once it is the current set's (B13's 8-run file: set (a), the third go-live); B12's file (the
 * previous set's, before that rewrite) at set (a), the recorded fact of step 12's choice; any other previous-set file throws until
 * its set is recorded.
 */
const calibrationBars = () => chosenBarsOnDisk(cal());
const near = (a: number, b: number, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test('the constants are the design\'s (S13-R5: the install bars are set (a) of the fixed list; the contract mirrors them)', () => {
  assert.deepEqual(SEQUENTIAL, { go: 1, pass2: 5 / 2, continue2: 3 / 2, pass3: 5 / 3 });
  // S13-R5: (a) is a literal, so changing SEQUENTIAL never changes the list; the 8-run calibration on B13 chose (a) (go-live 2 had (b)); the 16-run one on B14 keeps (a) (S14-R6)
  assert.deepEqual(BAR_SETS[0], SEQUENTIAL);
  assert.notStrictEqual(BAR_SETS[0], SEQUENTIAL);
  assert.deepEqual(BAR_SETS[4], { go: 1, continue2: 3 / 2, pass2: 2, pass3: 3 / 2 });
  assert.deepEqual(BAR_SETS, [
    { go: 1, continue2: 3 / 2, pass2: 5 / 2, pass3: 5 / 3 },
    { go: 1, continue2: 3 / 2, pass2: 3, pass3: 2 },
    { go: 1, continue2: 2, pass2: 3, pass3: 7 / 3 },
    { go: 3 / 2, continue2: 2, pass2: 3, pass3: 7 / 3 },
    { go: 1, continue2: 3 / 2, pass2: 2, pass3: 3 / 2 },
  ]);
  // every bar is a multiple of 1/6 (sequentialStep compares in sixths)
  for (const b of BAR_SETS) for (const x of Object.values(b)) near(6 * x, Math.round(6 * x), 1e-9);
  assert.deepEqual({ ...EVOLVE_SEQUENTIAL }, { ...SEQUENTIAL });
  assert.equal(EVOLVE_SEQUENTIAL_PASS3, SEQUENTIAL.pass3);
  for (const x of [...Object.values(SEQUENTIAL), 1 / 2, 4 / 3, 7 / 3, 3]) assert.equal(evolveBarText(x), barText(x));
  assert.deepEqual(CALIBRATION_BOUNDS, { worsePass: 0.02, betterPass: 0.6, samePass: 0.15, sameTrainMinutes: 45, betterPass15: 0.5 });
});

test(`sequentialStep: run 1 (go ${barText(SEQUENTIAL.go)})`, () => {
  assert.equal(sequentialStep(1, 5 / 6), 'refuse');
  assert.equal(sequentialStep(1, 1), 'continue');
  assert.equal(sequentialStep(1, 1 / 2), 'refuse');
  assert.equal(sequentialStep(1, -1 / 3), 'refuse');
  assert.equal(sequentialStep(1, 7 / 6), 'continue');
  assert.equal(sequentialStep(1, 5), 'continue');
});

test(`sequentialStep: run 2 (continue ${barText(SEQUENTIAL.continue2)}, pass ${barText(SEQUENTIAL.pass2)})`, () => {
  // a sixth under each bar, each bar exactly, and half a task over the pass bar (every bar is a multiple of 1/6, so these are exact)
  const { continue2, pass2 } = SEQUENTIAL;
  assert.equal(sequentialStep(2, continue2 - 1 / 6), 'refuse');
  assert.equal(sequentialStep(2, continue2), 'continue');
  assert.equal(sequentialStep(2, pass2 - 1 / 6), 'continue');
  assert.equal(sequentialStep(2, pass2), 'pass');
  assert.equal(sequentialStep(2, pass2 + 1 / 2), 'pass');
});

test(`sequentialStep: run 3 (pass ${barText(SEQUENTIAL.pass3)}; the float sums that miss the bar still pass)`, () => {
  const { pass3 } = SEQUENTIAL;
  assert.equal(sequentialStep(3, pass3 - 1 / 6), 'refuse');
  assert.equal(sequentialStep(3, pass3), 'pass');
  // two differences that are the bar exactly (in sixths) but fall under it as floats; the second is a 3-run mean of 9.5 / 3 over
  // an active's 1.5
  for (const d of [26 / 3 - 7, 9.5 / 3 - 1.5]) {
    assert.equal(Math.round(6 * d), 6 * pass3, `${d} is the bar in sixths`);
    assert.ok(d < pass3, `the float ${d} really is under the bar`);
    assert.equal(sequentialStep(3, d), 'pass');
  }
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

test('the calibration is for the current task set or the previous one (S8-R8, S13-R4: tasks-v<n-1>.json until the new set\'s runs exist)', () => {
  const read = readSet;
  const tasks = read('tasks.json');
  // the previous set of a set of version n is tasks-v<n-1>.json (S13-R4); a v2 set has none (its v1 set predates the calibration)
  const prevFile = `tasks-v${tasks.version - 1}.json`;
  const prev = tasks.version >= 3 && existsSync(new URL(`../bench/${prevFile}`, import.meta.url)) ? read(prevFile) : null;
  const candidates = [tasks, ...(prev ? [prev] : [])];
  const mine = candidates.find((t) => t.benchBase === cal().benchBase);
  assert.ok(mine, `${cal().benchBase} is none of ${candidates.map((t) => t.benchBase).join(', ')}`);
  // S12-R10: the holdout follows the set the calibration is of (8 on v3, which the rates came from)
  assert.equal(CALIBRATION_HOLDOUT_TASKS, mine.tasks.filter((t) => t.split === 'holdout').length);
});

test('chosenBars (S13-R5): current base → the install bars; B12 as the previous base → set (a); any other previous base or none → throws', () => {
  const cur = 'f'.repeat(40);
  assert.equal(barSetIndex(SEQUENTIAL), 0);
  assert.equal(barSetIndex({ go: 9, continue2: 9, pass2: 9, pass3: 9 }), -1);
  assert.deepEqual(chosenBars(cur, cur, B12_BASE), { bars: SEQUENTIAL, index: barSetIndex(SEQUENTIAL), of: 'current' });
  assert.deepEqual(chosenBars(B12_BASE, cur, B12_BASE), { bars: BAR_SETS[0], index: 0, of: 'previous' });
  assert.throws(() => chosenBars('e'.repeat(40), cur, 'e'.repeat(40)), /record the bar set the previous file was chosen under/);
  assert.throws(() => chosenBars(B12_BASE, cur, null), /neither/);
  assert.throws(() => chosenBars('e'.repeat(40), cur, B12_BASE), /neither/);
  // the committed file today: the current set's, else the previous set's (B12's or B13's, both recorded)
  assert.equal(calibrationBars().of, cal().benchBase === readSet('tasks.json').benchBase ? 'current' : 'previous');
});

test('chosenBars (S14-R5): B13 as the previous base → set (a), index 0; an unrecorded previous base still throws', () => {
  const cur = 'f'.repeat(40);
  assert.equal(B13_BASE, '0619ffed3662fd06e4516735f0da1f48d9e2f88c');
  assert.deepEqual(chosenBars(B13_BASE, cur, B13_BASE), { bars: BAR_SETS[0], index: 0, of: 'previous' });
  assert.deepEqual(chosenBars(B13_BASE, B13_BASE, B12_BASE), { bars: SEQUENTIAL, index: barSetIndex(SEQUENTIAL), of: 'current' });
  assert.throws(() => chosenBars('d'.repeat(40), cur, 'd'.repeat(40)), /record the bar set the previous file was chosen under/);
  assert.throws(() => chosenBars(B13_BASE, cur, B12_BASE), /neither/);
  assert.throws(() => chosenBars(B13_BASE, cur, null), /neither/);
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

// S10-R2b, S12-R7/R8: both shapes of the active at the bars the committed calibration was chosen under (`calibrationBars`, S13-R5:
// the install bars, set (a), now that the file is the current set's, B14's). S14-R6: on B14's 16 runs the error bounds hold and the
// "+0.30 per task" bound does not (step 14's exit check 6 failed and is reported, not hidden); the numbers are this module's output
// at one decimal at those bars (100 000 draws, seed 20261203).
const CAL_BARS = calibrationBars();
const FULL = { aa: calibrationTable(cal(), { active: 'aa', bars: CAL_BARS.bars }), rejudged: calibrationTable(cal(), { active: 'rejudged', bars: CAL_BARS.bars }) };
const pct1 = (x: number): string => (x * 100).toFixed(1);
for (const [active, worse, same, sameTrain, plus30] of [['aa', '0.2', '2.9', '23.3', '28.4'], ['rejudged', '0.1', '1.9', '22.8', '26.6']] as const) {
  test(`the error bounds hold at the bars calibration.json was chosen under (S13-R5, S14-R6), active ${active} (100 000 draws, the fixed seed)`, () => {
    assert.equal(CALIBRATION_DRAWS, 100_000);
    const rows = FULL[active];
    const row = (n: string) => rows.find((r) => r.child === n)!;
    assert.ok(row('-0.15 per task').pass <= 0.02, `-0.15 per task passes ${row('-0.15 per task').pass}`);
    // S14-R6: the "+0.30 per task" bound fails on B14 (exit check 6, reported); pinned below with the rest
    assert.ok(row('+0.30 per task').pass < 0.60, `+0.30 per task passes ${row('+0.30 per task').pass}`);
    assert.ok(row('the same').pass <= 0.15, `the same passes ${row('the same').pass}`);
    assert.ok(row('the same').trainMinutes <= 45, `the same: ${row('the same').trainMinutes} train minutes`);
    for (const r of rows) assert.ok(r.third <= r.second && r.second <= 1, `${r.child}: shares`);
    assert.equal(pct1(row('-0.15 per task').pass), worse);
    assert.equal(pct1(row('the same').pass), same);
    assert.equal(row('the same').trainMinutes.toFixed(1), sameTrain);
    assert.equal(pct1(row('+0.30 per task').pass), plus30);
  });
}

test('boundsMet on calibration.json at the bars it was chosen under (S13-R5: calibrationBars): only "+0.30 per task" fails, both shapes (S14-R6)', () => {
  assert.deepEqual(boundsMet(FULL), [
    'active A/A: "+0.30 per task" passes 28.4% (bound: at least 60%)',
    'active re-judged: "+0.30 per task" passes 26.6% (bound: at least 60%)',
  ]);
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

test('chooseBars on calibration.json returns the set it was chosen under (S13-R5: calibrationBars); what fails is reported, not asserted to pass (S14-R6)', () => {
  const c = chooseBars(cal());
  console.log(`chooseBars on calibration.json (the ${CAL_BARS.of} set's base): set ${c.index} ${JSON.stringify(c.set)}, failed ${JSON.stringify(c.failed)}`);
  assert.equal(c.set, BAR_SETS[c.index]);
  assert.equal(c.index, CAL_BARS.index, 'no set of (a) to (d) meets every bound; the S12-R7 fallback picks the set the file was chosen under');
  assert.deepEqual(c.set, CAL_BARS.bars);
  assert.deepEqual(c.failed, [...boundsMet(FULL), ...powerMet(FULL)], 'what fails is "+0.30 per task" and the power bound, reported');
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
    const tables = BAR_SETS.slice(0, 4).map((bars) => ({ aa: calibrationTable(k, { draws: 4000, bars, active: 'aa' }), rejudged: calibrationTable(k, { draws: 4000, bars, active: 'rejudged' }) }));
    assert.ok(tables.every((t) => boundsMet(t).length > 0), 'no set meets every bound');
    const pass = (rows: CalibrationRow[], child: string) => rows.find((r) => r.child === child)!.pass;
    const worse = tables.map((t) => Math.max(pass(t.aa, '-0.15 per task'), pass(t.rejudged, '-0.15 per task')));
    const better = tables.map((t) => Math.min(pass(t.aa, '+0.30 per task'), pass(t.rejudged, '+0.30 per task')));
    const safe = tables.map((_, i) => i).filter((i) => worse[i] <= CALIBRATION_BOUNDS.worsePass);
    const firstBest = (score: number[], among: number[]) => among.reduce((b, i) => (score[i] > score[b] ? i : b));
    const expected = safe.length > 0 ? firstBest(better, safe) : firstBest(worse.map((w) => -w), tables.map((_, i) => i));
    assert.equal(ck.index, expected, JSON.stringify({ worse, better, safe }));
    assert.deepEqual([ck.set, ck.failed], [BAR_SETS[expected], [...boundsMet(tables[expected]!), ...powerMet(tables[expected]!)]]);
    picked.push(ck.index);
  }
  assert.deepEqual(picked, [0, 2], 'the loose calibration keeps the install set; the steep one falls back to set (c)');
});

// S13-R5: the power bound, per-task run counts, the chooser's fixed order
/** a hand-made table where only the "+0.15 per task" row's pass share differs */
const rows15 = (plus15: number, o: { worse: number; same: number; plus30: number } = OK): CalibrationRow[] =>
  rowsOf(o).map((r) => (r.child === '+0.15 per task' ? { ...r, pass: plus15 } : r));

test('powerMet names a failing "+0.15 per task" row with its shape and number, and passes the bound exactly', () => {
  assert.equal(CALIBRATION_BOUNDS.betterPass15, 0.5);
  assert.deepEqual(powerMet({ aa: rows15(0.5), rejudged: rows15(0.9) }), []);
  assert.deepEqual(powerMet({ aa: rows15(0.49), rejudged: rows15(0.5) }), ['active A/A: "+0.15 per task" passes 49.0% (bound: at least 50%)']);
  assert.deepEqual(powerMet({ aa: rows15(0.5), rejudged: rows15(0.3) }), ['active re-judged: "+0.15 per task" passes 30.0% (bound: at least 50%)']);
  // boundsMet does not look at the new row
  assert.deepEqual(boundsMet({ aa: rows15(0), rejudged: rows15(0) }), []);
});

test('parseCalibration: runsPerRate (S13-R5) is optional, as long as rates, integers >= 1', () => {
  assert.equal(parseCalibration(GOOD).runsPerRate, undefined);
  const three = { ...GOOD, runs: 3, rates: [0, 1 / 3, 2 / 3, 1], runsPerRate: [3, 3, 3, 2] };
  assert.deepEqual(parseCalibration(three).runsPerRate, [3, 3, 3, 2]);
  assert.throws(() => parseCalibration({ ...three, runsPerRate: [3, 3, 3] }), /runsPerRate/);
  assert.throws(() => parseCalibration({ ...three, runsPerRate: [3, 3, 3, 0] }), /runsPerRate/);
  assert.throws(() => parseCalibration({ ...three, runsPerRate: [3, 3, 3, 1.5] }), /runsPerRate/);
  assert.throws(() => parseCalibration({ ...three, runsPerRate: 'x' }), /runsPerRate/);
  assert.throws(() => parseCalibration({ ...three, runsPerRate: [3, 3, 3, '2'] }), /runsPerRate/);
  assert.deepEqual(parseCalibration(three).rates, three.rates);
});

test('simulate: runsPerRate sets what is known per task (a rate of 2/3 with 3 runs varies in the rejudged shape)', () => {
  // known(0) with the global count of 1 run: round(2/3 * 1) = 1 of 1, a constant solved task (no repeat run unless run 1 failed it);
  // with 3 runs for that task: 2 of 3, varying, so the repeat runs always cover it
  const one = { benchBase: 'd'.repeat(40), runs: 1, rates: [2 / 3], minutesPerTask: 1 };
  const three = { ...one, runsPerRate: [3] };
  const o = { draws: 4000, active: 'rejudged' } as const;
  assert.ok(simulate(three, [2 / 3], o).trainMinutes > simulate(one, [2 / 3], o).trainMinutes);
  // an entry equal to the global count changes nothing
  assert.deepEqual(simulate({ ...one, runsPerRate: [1] }, [2 / 3], o), simulate(one, [2 / 3], o));
});

test('chooseIndex (S13-R5): every bound, else boundsMet, else pickBars over (a) to (d) only; never (e) by the 2% rule', () => {
  const t = (o: { worse: number; same: number; plus30: number; plus15: number }) => ({ aa: rows15(o.plus15, o), rejudged: rows15(o.plus15, o) });
  const strong = { worse: 0.01, same: 0.1, plus30: 0.9, plus15: 0.8 };
  const noPower = { ...strong, plus15: 0.3 };
  const failsSame = { ...strong, same: 0.3 };
  // (e) alone meets power but fails "the same"; the first set meeting boundsMet wins, never (e)
  assert.equal(chooseIndex([failsSame, noPower, noPower, noPower, failsSame].map(t)).index, 1);
  assert.deepEqual(chooseIndex([failsSame, noPower, noPower, noPower, failsSame].map(t)).failed, powerMet(t(noPower)));
  // the first set meeting every bound wins, even after sets meeting boundsMet only
  const c = chooseIndex([failsSame, noPower, noPower, noPower, strong].map(t));
  assert.deepEqual([c.index, c.failed], [4, []]);
  assert.equal(chooseIndex([strong, strong].map(t)).index, 0);
  // no set meets boundsMet: pickBars over (a) to (d), even when (e) has the best "+0.30" and passes the 2% bound
  const sets = [{ ...failsSame, plus30: 0.5 }, { ...failsSame, plus30: 0.7 }, { ...failsSame, plus30: 0.6 }, { ...failsSame, plus30: 0.55 }, { ...failsSame, plus30: 0.99 }].map(t);
  const f = chooseIndex(sets);
  assert.equal(f.index, 1);
  assert.deepEqual(f.failed, [...boundsMet(sets[1]!), ...powerMet(sets[1]!)]);
  assert.throws(() => chooseIndex([]));
});

test('chooseBars (S13-R5) is chooseIndex over the simulated tables of the fixed list, and failed names both kinds of bound', () => {
  const calx = { benchBase: 'e'.repeat(40), runs: 8, rates: [0.25, 0.375, 0.5, 0.5, 0.625, 0.75, 0.75, 0.875], minutesPerTask: 1 };
  const c = chooseBars(calx, { draws: 4000 });
  assert.equal(c.set, BAR_SETS[c.index]);
  const tables = BAR_SETS.map((bars) => ({ aa: calibrationTable(calx, { draws: 4000, bars, active: 'aa' }), rejudged: calibrationTable(calx, { draws: 4000, bars, active: 'rejudged' }) }));
  const expected = chooseIndex(tables);
  assert.equal(c.index, expected.index);
  assert.deepEqual(c.failed, expected.failed);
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
