// Evolution step 15, F3 (S15-R5): the calibration as a step function. Synthetic fixtures (9xx ids); the reproduction fixture holds the 16 runs of one
// earlier base as `step-train-runs` returns them (no ids, task columns permuted into ascending order of their rate).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { calibrationFrom, calibrationText, run } from './f3-calibrate.ts';
import type { TrainRun } from './f3-calibrate.ts';
import { PINNED, codePins } from './rules.ts';
import { BAR_SETS, boundsMet, calibrationTable, CALIBRATION_FILE, chooseBars, parseCalibration, powerMet } from '../calibrate.ts';
import type { RunnerEffects } from '../loop.ts';

const B14 = 'ca2daf17a6d26f04f34d58266b97684eb49727a1';
const BASE = 'b'.repeat(40);
const fixture = (): TrainRun[] => JSON.parse(readFileSync(new URL('./fixtures/b14-runs.json', import.meta.url), 'utf8')) as TrainRun[];
const committed = () => parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE, 'utf8')));
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} vs ${b}`);

test('calibrationFrom: a 4-run, 3-task input gives the hand-computed rates, constant count, disagreement, variance and minutes', () => {
  const runs: TrainRun[] = [
    { purpose: 'aa', strategyVersion: 1, engineerSeconds: 60, solved: [1, 1, 0] },
    { purpose: 'aa', strategyVersion: 1, engineerSeconds: 120, solved: [1, 0, 0] },
    { purpose: 'seed', strategyVersion: 2, engineerSeconds: 180, solved: [1, 1, 1] },
    { purpose: 'seed', strategyVersion: 2, engineerSeconds: 240, solved: [1, 0, 1] },
  ];
  const r = calibrationFrom(runs, BASE, 4);
  assert.deepEqual(r.cal.rates, [0.5, 0.5, 1]);
  assert.equal(r.cal.runs, 4);
  assert.equal(r.cal.benchBase, BASE);
  near(r.cal.minutesPerTask, 600 / 60 / 12);
  assert.equal(r.constant, 1);
  assert.deepEqual([r.disagreement.samePairs, r.disagreement.crossPairs], [2, 4]);
  near(r.disagreement.same, 1 / 3);
  near(r.disagreement.cross, 0.5);
  near(r.disagreement.luck, 1 / 3);
  near(r.variance.observed, 0.5);
  near(r.variance.luck, 0.5);
  // the first n runs only, and a column permutation changes nothing
  const flipped = runs.map((x) => ({ ...x, solved: [...x.solved].reverse() }));
  assert.deepEqual(calibrationFrom([...flipped, runs[0]!], BASE, 4), r);
  assert.throws(() => calibrationFrom(runs, BASE, 5), /fewer runs/);
  assert.throws(() => calibrationFrom([runs[0]!, { ...runs[1]!, solved: [1] }], BASE, 2), /task list/);
});

test('calibrationText is the canonical bytes of the committed file', () => {
  const text = readFileSync(CALIBRATION_FILE, 'utf8');
  assert.equal(calibrationText(committed()), text);
  assert.ok(text.endsWith('}\n') && !text.includes('runsPerRate'));
});

test('reproduction: the 16 earlier runs give the committed calibration, chooseBars gives the committed test\'s index and failed list', () => {
  const r = calibrationFrom(fixture(), B14, 16);
  assert.deepEqual(r.cal, committed());
  assert.equal(r.cal.rates.length, 16);
  const FULL = { aa: calibrationTable(r.cal, { active: 'aa', bars: BAR_SETS[0]! }), rejudged: calibrationTable(r.cal, { active: 'rejudged', bars: BAR_SETS[0]! }) };
  const c = chooseBars(r.cal);
  assert.equal(c.index, 0);
  assert.deepEqual(c.failed, [...boundsMet(FULL), ...powerMet(FULL)]);
  assert.equal(c.failed.length, 4);
});

// ---- run ----
function setup(over: { runs?: TrainRun[]; pins?: Record<string, string>; rules?: boolean; step?: boolean; stepState?: string; eventOk?: boolean; trainRuns?: number; band?: { pickLow: number; pickHigh: number }; eventThrows?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'f3-test-'));
  const root = join(dir, 'tree');
  PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic ${i}\n`); });
  const stepsDir = join(dir, 'steps');
  const calls: { cmd: string; arg?: unknown }[] = [];
  const state = {
    step: over.step === false ? null : { number: 915, state: over.stepState ?? 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: null },
    rules: over.rules === false ? null : { version: 1, rules: { select: over.band ?? { pickLow: 0.2, pickHigh: 0.85 }, calibration: { trainRuns: over.trainRuns ?? 16 } }, sha256: 'f'.repeat(64), codePins: over.pins ?? codePins(root) },
    requests: [],
  };
  const fx = {
    missions: {
      async stepState() { calls.push({ cmd: 'stepState' }); return state; },
      async stepTrainRuns(q: unknown) { calls.push({ cmd: 'stepTrainRuns', arg: q }); return over.runs ?? fixture(); },
      async stepEvent(b: unknown) { calls.push({ cmd: 'stepEvent', arg: b }); if (over.eventThrows) throw new Error('boom'); return { ok: over.eventOk !== false as boolean } as { ok: boolean }; },
    },
  } as unknown as RunnerEffects;
  const out: string[] = [], err: string[] = [];
  const go = (args: string[]) => run(fx, args, (s) => out.push(s), (s) => err.push(s), { root, stepsDir });
  const events = () => calls.filter((c) => c.cmd === 'stepEvent').map((c) => c.arg as { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null });
  return { dir, root, stepsDir, calls, out, err, go, events, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('run refuses --n 7, --n 33, a non-hex base, repeated and unknown flags (exit 2, no CLI call)', async () => {
  const t = setup();
  try {
    for (const args of [['--base', B14, '--n', '7'], ['--base', B14, '--n', '33'], ['--base', 'Z'.repeat(40), '--n', '16'], ['--base', B14.slice(1), '--n', '16'],
      ['--base', B14, '--n', '16', '--n', '16'], ['--base', B14], ['--n', '16'], ['--base', B14, '--n', '1e1'], ['--base', B14, '--n', '16', '--x', '1'], []]) {
      assert.equal(await t.go(args), 2, args.join(' '));
    }
    assert.deepEqual(t.calls, []);
    assert.ok(t.err.some((l) => l.startsWith('usage: axion-evolve step run F3')));
  } finally { t.done(); }
});

test('run: a pin that differs refuses with one event, no file and no train-runs call; so do no step, no rules and too few runs', async () => {
  const s0 = setup();
  const pins = { ...codePins(s0.root), [PINNED[0]!]: '0'.repeat(40) };
  s0.done();
  let t = setup({ pins });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 1);
    assert.deepEqual(t.calls.map((c) => c.cmd), ['stepState', 'stepEvent']);
    assert.deepEqual(t.events()[0]!.summary, { refused: true, reason: 'the code pins differ from the frozen ones', pinsDiffer: 1 });
    assert.ok(!existsSync(t.stepsDir));
  } finally { t.done(); }
  t = setup({ rules: false });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 1);
    assert.equal(t.events().length, 1);
    assert.ok(!t.calls.some((c) => c.cmd === 'stepTrainRuns'));
  } finally { t.done(); }
  t = setup({ stepState: 'draft' });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 1);
    assert.equal(t.events().length, 1);
    assert.deepEqual(t.events()[0]!.summary, { refused: true, reason: 'the step is not frozen' });
    assert.ok(!t.calls.some((c) => c.cmd === 'stepTrainRuns'));
  } finally { t.done(); }
  t = setup({ step: false });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 1);
    assert.equal(t.events().length, 0);
  } finally { t.done(); }
  t = setup({ runs: fixture().slice(0, 15) });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 1);
    assert.deepEqual(t.calls.map((c) => c.cmd), ['stepState', 'stepTrainRuns', 'stepEvent']);
    assert.deepEqual(t.calls[1]!.arg, { base: B14, n: 16 });
    assert.deepEqual(t.events()[0]!.summary, { refused: true, reason: 'fewer complete train runs than n', runs: 15, wanted: 16 });
    assert.ok(!existsSync(t.stepsDir));
  } finally { t.done(); }
});

test('run on the 16 earlier runs: the file is the committed one (mode 0600), one F3 event with the aggregates and the four failed bounds', async () => {
  const t = setup();
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 0, t.err.join('\n'));
    const file = join(t.stepsDir, '915', 'calibration.json');
    assert.equal(readFileSync(file, 'utf8'), readFileSync(CALIBRATION_FILE, 'utf8'));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(join(t.stepsDir, '915')).mode & 0o777, 0o700);
    const ev = t.events();
    assert.equal(ev.length, 1);
    const e = ev[0]!;
    assert.deepEqual([e.number, e.fn, e.actor], [915, 'F3', 'runner']);
    const s = e.summary;
    assert.deepEqual([s.runs, s.chooserIndex, s.installedIndex, s.failed], [16, 0, 0, 4]);
    assert.ok(!('rates' in s), 'no per-task rate in the event');
    const rs = committed().rates;
    assert.deepEqual([s.always, s.never, s.mid, s.other], [rs.filter((x) => x === 1).length, rs.filter((x) => x === 0).length, rs.filter((x) => x >= 0.2 && x <= 0.85).length, rs.filter((x) => x !== 0 && x !== 1 && !(x >= 0.2 && x <= 0.85)).length]);
    assert.equal((s.always as number) + (s.never as number) + (s.mid as number) + (s.other as number), 16);
    assert.equal(s.binding, true);
    near(s.minutesPerTask as number, committed().minutesPerTask);
    assert.equal(typeof s.constant, 'number');
    for (const k of ['disagreementSame', 'disagreementCross', 'disagreementLuck', 'varianceObserved', 'varianceLuck']) assert.equal(typeof s[k], 'number', k);
    for (const set of 'ABCDE') for (const shape of ['aa', 'rejudged']) {
      const v = s[`set${set}_${shape}`] as number[];
      assert.equal(v.length, 5, `${set} ${shape}`);
      assert.ok(v.slice(0, 4).every((x) => x >= 0 && x <= 1));
    }
    // set (a)'s figures are step 14's (calibrate.test.ts pins the same ones): -0.15, the same, +0.30 at one decimal, and the same's train minutes
    const one = (v: number[]): number[] => [v[0]! * 100, v[1]! * 100, v[3]! * 100, v[4]!].map((x) => Number(x.toFixed(1)));
    assert.deepEqual(one(s.setA_aa as number[]), [0.2, 2.9, 28.4, 23.3]);
    assert.deepEqual(one(s.setA_rejudged as number[]), [0.1, 1.9, 26.6, 22.8]);
    const text = e.textMd!;
    const lines = text.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
    assert.deepEqual(lines, chooseBars(committed()).failed);
    assert.match(out0(t.out), /chooser picks set \(a\), 4 bounds not met/);
  } finally { t.done(); }
});
const out0 = (o: string[]): string => o.join('\n');

test('run: --n other than the rules\' trainRuns is not binding; a refused event leaves no candidate file behind', async () => {
  let t = setup({ trainRuns: 12 });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 0, t.err.join('\n'));
    assert.equal(t.events()[0]!.summary.binding, false);
  } finally { t.done(); }
  t = setup({ eventOk: false });
  try {
    assert.equal(await t.go(['--base', B14, '--n', '16']), 1);
    assert.equal(t.events().length, 1);
    assert.ok(!existsSync(join(t.stepsDir, '915', 'calibration.json')));
    assert.ok(t.err.some((l) => l.includes('the event was refused')));
  } finally { t.done(); }
});

test('run: the mid band is the rules\' select band (pickLow, pickHigh), both bounds inclusive, not a constant', async () => {
  const rs = committed().rates;
  const inBand = (lo: number, hi: number) => rs.filter((x) => x >= lo && x <= hi).length;
  const bands = [{ pickLow: 0.2, pickHigh: 0.85 }, { pickLow: 0.4, pickHigh: 0.6 }];
  const seen = new Set<number>();
  for (const band of bands) {
    const t = setup({ band });
    try {
      assert.equal(await t.go(['--base', B14, '--n', '16']), 0, t.err.join('\n'));
      const s = t.events()[0]!.summary;
      const mid = inBand(band.pickLow, band.pickHigh);
      seen.add(mid);
      assert.deepEqual([s.mid, s.other], [mid, rs.filter((x) => x !== 0 && x !== 1).length - mid], JSON.stringify(band));
      assert.equal((s.always as number) + (s.never as number) + (s.mid as number) + (s.other as number), 16);
    } finally { t.done(); }
  }
  assert.ok(seen.size > 1, 'the fixture tells the bands apart');
});

const EARLIER = `${JSON.stringify({ benchBase: 'c'.repeat(40), runs: 8, rates: [0.5], minutesPerTask: 1 })}\n`; // valid JSON: the step scrubber reads every .json of a step's directory
test('run: a failed run (the event refused, or its call throwing) never removes an earlier calibration.json candidate', async () => {
  for (const over of [{ eventOk: false }, { eventThrows: true }]) {
    const t = setup(over);
    try {
      const file = join(t.stepsDir, '915', 'calibration.json');
      mkdirSync(join(t.stepsDir, '915'), { recursive: true });
      writeFileSync(file, EARLIER, { mode: 0o600 });
      await t.go(['--base', B14, '--n', '16']).then((c) => assert.equal(c, 1), () => undefined);
      assert.equal(readFileSync(file, 'utf8'), EARLIER, JSON.stringify(over));
      assert.deepEqual(readdirSync(join(t.stepsDir, '915')), ['calibration.json'], 'no temporary file stays');
    } finally { t.done(); }
  }
  // a refusal (too few runs) after an earlier candidate leaves it too
  const r = setup({ runs: fixture().slice(0, 15) });
  try {
    mkdirSync(join(r.stepsDir, '915'), { recursive: true });
    writeFileSync(join(r.stepsDir, '915', 'calibration.json'), EARLIER);
    assert.equal(await r.go(['--base', B14, '--n', '16']), 1);
    assert.equal(readFileSync(join(r.stepsDir, '915', 'calibration.json'), 'utf8'), EARLIER);
  } finally { r.done(); }
  // a successful run replaces it
  const ok = setup();
  try {
    mkdirSync(join(ok.stepsDir, '915'), { recursive: true });
    writeFileSync(join(ok.stepsDir, '915', 'calibration.json'), EARLIER);
    assert.equal(await ok.go(['--base', B14, '--n', '16']), 0);
    assert.equal(readFileSync(join(ok.stepsDir, '915', 'calibration.json'), 'utf8'), readFileSync(CALIBRATION_FILE, 'utf8'));
    assert.equal(statSync(join(ok.stepsDir, '915', 'calibration.json')).mode & 0o777, 0o600);
  } finally { ok.done(); }
});
