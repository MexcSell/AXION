// Step 8 (Task 1): the sequential rule, the repeat subset and the seeded calibration simulation (calibrate.ts). Pure; reads only the two bench files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CALIBRATION_DRAWS, CALIBRATION_FILE, CALIBRATION_HOLDOUT_TASKS, CALIBRATION_SEED, CHILDREN, SEQUENTIAL,
  barText, calibrationTable, childRates, mulberry32, parseCalibration, repeatSubset, sequentialStep,
} from './calibrate.ts';
import { EVOLVE_SEQUENTIAL_PASS3 } from '../../shared/contracts/src/evolve-loop.ts';

const GOOD = {
  benchBase: 'b9d4418130c2a42a3c66f7557ce9cc4f2cb09541',
  runs: 6,
  rates: [0, 0, 0, 0, 0, 0.16666666666666666, 0.3333333333333333, 0.5, 0.5, 0.5, 0.6666666666666666, 0.8333333333333334, 1, 1],
  minutesPerTask: 1.6428571428571428,
};
const cal = () => parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8')));
const near = (a: number, b: number, eps = 1e-12) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test('the constants are the design\'s', () => {
  assert.deepEqual(SEQUENTIAL, { go: 1 / 2, pass2: 2, continue2: 1, pass3: 4 / 3 });
  assert.equal(EVOLVE_SEQUENTIAL_PASS3, SEQUENTIAL.pass3);
});

test('sequentialStep: run 1', () => {
  assert.equal(sequentialStep(1, 1 / 3), 'refuse');
  assert.equal(sequentialStep(1, 1 / 2), 'continue');
  assert.equal(sequentialStep(1, 2 / 3), 'continue');
  assert.equal(sequentialStep(1, -1 / 3), 'refuse');
  assert.equal(sequentialStep(1, 1), 'continue');
  assert.equal(sequentialStep(1, 5), 'continue');
});

test('sequentialStep: run 2', () => {
  assert.equal(sequentialStep(2, 2), 'pass');
  assert.equal(sequentialStep(2, 11 / 6), 'continue');
  assert.equal(sequentialStep(2, 1), 'continue');
  assert.equal(sequentialStep(2, 5 / 6), 'refuse');
});

test('sequentialStep: run 3 (the float sums that miss the bar still pass)', () => {
  assert.equal(sequentialStep(3, 4 / 3), 'pass');
  assert.ok(19 / 3 - 5 < 4 / 3, 'the float really is under 4/3');
  assert.equal(sequentialStep(3, 19 / 3 - 5), 'pass');
  assert.equal(sequentialStep(3, 20.5 / 3 - 5.5), 'pass');
  assert.equal(sequentialStep(3, 7 / 6), 'refuse');
});

test('barText builds the bars as text (S10-R4)', () => {
  assert.equal(barText(1 / 2), '+0.5');
  assert.equal(barText(1), '+1');
  assert.equal(barText(2), '+2');
  assert.equal(barText(4 / 3), '+1.33');
  assert.equal(barText(SEQUENTIAL.go), '+0.5');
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

test('the calibration is for the current task set (S8-R8)', () => {
  const tasks = JSON.parse(readFileSync(new URL('../bench/tasks.json', import.meta.url), 'utf8')) as { benchBase: string; tasks: { split: string }[] };
  assert.equal(cal().benchBase, tasks.benchBase);
  assert.equal(CALIBRATION_HOLDOUT_TASKS, tasks.tasks.filter((t) => t.split === 'holdout').length);
});

test('childRates', () => {
  const r = [0, 1 / 6, 0.5, 5 / 6, 1];
  const up = childRates(r, { shift: 2, novel: 0 });
  near(up[0]!, 0); near(up[2]!, 0.8); near(up[3]!, 1); near(up[4]!, 1);
  near(childRates(r, { shift: -1, novel: 0 })[1]!, 1 / 6 - 0.15);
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

// S10-R2b: both shapes of the active meet the bounds; the numbers are this module's output at one decimal (100 000 draws, seed 20261203).
const pct1 = (x: number): string => (x * 100).toFixed(1);
for (const [active, worse, plus2, maxTrain] of [['aa', '1.7', '74.1', '38.1'], ['rejudged', '0.9', '76.4', '37.8']] as const) {
  test(`the exit bounds hold, active ${active} (100 000 draws, the fixed seed)`, () => {
    assert.equal(CALIBRATION_DRAWS, 100_000);
    const rows = calibrationTable(cal(), { active });
    const row = (n: string) => rows.find((r) => r.child === n)!;
    assert.ok(row('1 task worse').pass <= 0.02, `worse by 1 passes ${row('1 task worse').pass}`);
    assert.ok(row('2 tasks better').pass >= 0.60, `+2 passes ${row('2 tasks better').pass}`);
    for (const r of rows) {
      assert.ok(r.trainMinutes <= 40, `${r.child}: ${r.trainMinutes} min`);
      assert.ok(r.third <= r.second && r.second <= 1, `${r.child}: shares`);
    }
    assert.equal(pct1(row('1 task worse').pass), worse);
    assert.equal(pct1(row('2 tasks better').pass), plus2);
    assert.equal(Math.max(...rows.map((r) => r.trainMinutes)).toFixed(1), maxTrain);
  });
}

test('the default active is the A/A shape; the live shape differs', () => {
  assert.deepEqual(calibrationTable(cal(), { draws: 2000 }), calibrationTable(cal(), { draws: 2000, active: 'aa' }));
  assert.notDeepEqual(calibrationTable(cal(), { draws: 2000, active: 'rejudged' }), calibrationTable(cal(), { draws: 2000, active: 'aa' }));
  assert.deepEqual(calibrationTable(cal(), { draws: 2000, active: 'rejudged' }), calibrationTable(cal(), { draws: 2000, active: 'rejudged' }));
});
