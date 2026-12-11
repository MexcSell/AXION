// Evolution step 15 (S15-R4, R10): the selection helpers on synthetic counts (9xx ids; nothing real is named).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, renameSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { batchAState, MID_NEEDED, pickA, screenedA, selectCandidate, selectPhase, SELECT_REASONS, v6Candidate } from './select.ts';
import { codePins, PINNED, poolIdsSha256, rulesSha256 } from './rules.ts';
import type { SelectInput } from './select.ts';
import { parseStepSummary } from '../../../shared/contracts/src/evolve-steps.ts';
import type { StepRules, StepRules2 } from '../../../shared/contracts/src/evolve-steps.ts';
import { SPLIT_SEED } from '../../bench/build-tasks.ts';
import type { RunnerEffects } from '../loop.ts';

const SCREENING: StepRules['screening'] = { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 };
const SELECT: StepRules['select'] = { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 };
const m = (o: Record<string, [number, number]>) => new Map(Object.entries(o).map(([id, [s, n]]) => [id, { s, n }]));

test('batchAState: all the same at 6 stops; mixed at 6 goes on to 9; at 9 full; under 6 open (the map\'s order kept)', () => {
  assert.deepEqual(batchAState(m({ t901: [6, 6], t902: [0, 6], t903: [5, 6], t904: [5, 9], t905: [9, 9], t906: [0, 0], t907: [3, 3], t908: [0, 5], t909: [7, 8], t910: [0, 10] }), SCREENING), {
    open: ['t903', 't906', 't907', 't908', 't909'],
    stopped: ['t901', 't902'],
    full: ['t904', 't905', 't910'],
  });
  // the rules decide: an early stop at 3 stops 3 of 3
  assert.deepEqual(batchAState(m({ t901: [3, 3], t902: [1, 3] }), { ...SCREENING, earlyStopSame: 3 }), { open: ['t902'], stopped: ['t901'], full: [] });
});

test('pickA: the bounds 0.2 and 0.85 are inclusive; no results is never picked', () => {
  const c = m({ t901: [1, 5], t902: [17, 20], t903: [1, 6], t904: [18, 20], t905: [4, 9], t906: [0, 0], t907: [0, 6], t908: [6, 6], t909: [2, 10] });
  // 1/5 = 0.2 and 17/20 = 0.85 in; 1/6 and 18/20 out; 2/10 = 0.2 in
  assert.deepEqual(pickA(c, SELECT), ['t901', 't902', 't905', 't909']);
  // batch A's own shapes: 5 of 6 (0.83) and 2 of 9 (0.22) in, 1 of 6 (0.17) and 8 of 9 (0.89) out
  assert.deepEqual(pickA(m({ t911: [5, 6], t912: [2, 9], t913: [1, 6], t914: [8, 9] }), SELECT), ['t911', 't912']);
  assert.deepEqual(pickA(c, { ...SELECT, pickLow: 0, pickHigh: 1 }), ['t901', 't902', 't903', 't904', 't905', 't907', 't908', 't909']);
});

test('v6Candidate: ranks by |rate - 0.5|; ties go to prev first, then the seeded order; takes trainSize', () => {
  const reverse = (ids: string[]) => [...ids].sort().reverse();
  const prev = [{ id: 't901', rate: 0.3 }, { id: 't902', rate: 0.9 }, { id: 't903', rate: 0.5 }];
  const confirmed = [{ id: 't951', rate: 0.7 }, { id: 't952', rate: 0.5 }, { id: 't953', rate: 0.3 }, { id: 't954', rate: 0.1 }];
  // 0.5 (t903 prev, t952) → 0.3/0.7 (t901 prev; then t953, t951 in the seeded order: reverse puts t953 before t951) → 0.9 (t902 prev), 0.1 (t954)
  assert.deepEqual(v6Candidate(prev, confirmed, 10, reverse), {
    train: ['t903', 't952', 't901', 't953', 't951', 't902', 't954'], rates: [0.5, 0.5, 0.3, 0.3, 0.7, 0.9, 0.1],
  });
  // another seeded order changes only the ties within one list
  assert.deepEqual(v6Candidate(prev, confirmed, 10, (ids) => [...ids].sort()).train, ['t903', 't952', 't901', 't951', 't953', 't902', 't954']);
  // trainSize cuts
  assert.deepEqual(v6Candidate(prev, confirmed, 3, reverse), { train: ['t903', 't952', 't901'], rates: [0.5, 0.5, 0.3] });
  // floating ties (|0.3 - 0.5| vs |0.7 - 0.5|) are ties: prev's 0.7 before confirmed's 0.3
  assert.deepEqual(v6Candidate([{ id: 't905', rate: 0.7 }], [{ id: 't960', rate: 0.3 }], 2, reverse).train, ['t905', 't960']);
  // an id in both lists counts once, as prev's
  assert.deepEqual(v6Candidate([{ id: 't901', rate: 0.4 }], [{ id: 't901', rate: 0.5 }], 16, reverse), { train: ['t901'], rates: [0.4] });
});

// ---- step 16 (S16-R5): the selection as a function, on step 15's counts (synthetic ids; nothing real is named) ----
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/step15-select.json', import.meta.url), 'utf8')) as {
  currentRates: number[]; batchA: Record<string, { solved: number; of: number }>; batchB: Record<string, { solved: number; of: number }>;
  expected: { picked: number; confirmed: number; constant: number; plus015: [number, number] };
};
const CUR_BASE = 'b'.repeat(40), POOL_BASE = 'a'.repeat(40);
const RULES2: StepRules2 = {
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: POOL_BASE, missionFrom: 314, missionTo: 400, excludeCommitted: true, maxCandidates: 200 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: CUR_BASE } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
};
const fixtureInput = (): SelectInput => {
  const keys = Object.keys(FIXTURE.batchA);
  const batchB = new Map<number, { solved: number; of: number }>();
  for (const [id, c] of Object.entries(FIXTURE.batchB)) batchB.set(keys.indexOf(id), c);
  return { currentRates: FIXTURE.currentRates, batchA: keys.map((k) => FIXTURE.batchA[k]!), batchB, rules: RULES2, seed: SPLIT_SEED };
};

test('selectCandidate on step 15\'s counts: 3 picked, 1 confirmed, 9 constant, the +0.15 shares of step 15, nothing ships', () => {
  const { summary, chosen, kept } = selectCandidate(fixtureInput());
  const e = FIXTURE.expected;
  assert.equal(summary.aMid, e.picked);
  assert.equal(summary.bConfirmed, e.confirmed);
  assert.equal(summary.midFound, e.confirmed);
  assert.equal(summary.midNeeded, MID_NEEDED);
  assert.equal(MID_NEEDED, 12);
  assert.equal(summary.constant, e.constant);
  assert.equal(summary.plus015aa.toFixed(3), e.plus015[0].toFixed(3));
  assert.equal(summary.plus015rj.toFixed(3), e.plus015[1].toFixed(3));
  assert.equal(summary.ships, false);
  assert.equal(summary.pool, Object.keys(FIXTURE.batchA).length);
  assert.equal(summary.aAlways + summary.aNever + summary.aMid <= summary.pool, true);
  assert.ok(summary.minus015aa < 0.02 && summary.minus015rj < 0.02 && summary.plus030aa > summary.plus015aa);
  assert.equal(chosen.length + kept.length, 16);
  // the seeded simulation is deterministic: the same input twice gives the same summary
  assert.deepEqual(selectCandidate(fixtureInput()).summary, summary);
});

test('selectCandidate: the summary is aggregates only and passes the contract\'s summary check', () => {
  const { summary } = selectCandidate(fixtureInput());
  assert.deepEqual(parseStepSummary({ ...summary }), { ...summary });
  assert.deepEqual(Object.keys(summary).sort(), ['aAlways', 'aMid', 'aNever', 'bConfirmed', 'constant', 'kind', 'midFound', 'midNeeded', 'minus015aa', 'minus015rj',
    'plus015aa', 'plus015rj', 'plus030aa', 'plus030rj', 'pool', 'ships', 'unscreened']);
});

test('selectCandidate: a pool with many mid tasks ships; unscreened tasks are counted; the bounds of the band are inclusive', () => {
  // 16 current tasks at one half and 12 pool tasks at 0.2..0.85 in both batches: a set of mid tasks has power
  const batchA = Array.from({ length: 14 }, (_, i) => (i < 12 ? { solved: 4, of: 8 } : i === 12 ? { solved: 0, of: 0 } : { solved: 9, of: 9 }));
  const batchB = new Map(Array.from({ length: 12 }, (_, i) => [i, { solved: 3, of: 6 }] as const));
  const { summary, chosen } = selectCandidate({ currentRates: Array.from({ length: 16 }, () => 0.5), batchA, batchB, rules: RULES2, seed: SPLIT_SEED });
  assert.equal(summary.unscreened, 1);
  assert.equal(summary.aAlways, 1);
  assert.equal(summary.aMid, 12);
  assert.equal(summary.bConfirmed, 12);
  assert.equal(summary.midFound, 12);
  assert.equal(summary.constant, 0);
  assert.equal(summary.ships, true);
  assert.ok(summary.plus015aa >= 0.5 && summary.plus015rj >= 0.5);
  // ties go to the current set first: the candidate is the 16 current tasks, none of batch A's
  assert.deepEqual(chosen, []);
  // a batch B rate of exactly 0.2 or 0.85 confirms, 1/6 does not
  const edge = selectCandidate({ currentRates: [0.5], batchA: [{ solved: 5, of: 10 }, { solved: 5, of: 10 }, { solved: 5, of: 10 }],
    batchB: new Map([[0, { solved: 1, of: 5 }], [1, { solved: 17, of: 20 }], [2, { solved: 1, of: 6 }]]), rules: { ...RULES2, select: { ...RULES2.select, trainSize: 8 } }, seed: SPLIT_SEED });
  assert.equal(edge.summary.bConfirmed, 2);
});

test('S16-R1, R6: a batch A task with fewer results than the early-stop size is unscreened: never picked or confirmed, even at a mid rate (the rule batchStatus ends batch B by)', () => {
  assert.deepEqual([screenedA({ n: 5 }, RULES2.screening), screenedA({ n: 6 }, RULES2.screening)], [false, true]);
  // the total cap ended batch A: index 1 has 2 of 4 (a mid rate) but only 4 results; it has batch B results too
  const batchA = [{ solved: 4, of: 8 }, { solved: 2, of: 4 }, { solved: 0, of: 6 }, { solved: 3, of: 3 }];
  const batchB = new Map([[0, { solved: 3, of: 6 }], [1, { solved: 3, of: 6 }]]);
  const { summary, chosen } = selectCandidate({ currentRates: Array.from({ length: 16 }, () => 0.9), batchA, batchB, rules: RULES2, seed: SPLIT_SEED });
  assert.deepEqual([summary.aMid, summary.bConfirmed, summary.unscreened, summary.aNever, summary.aAlways], [1, 1, 2, 1, 0]);
  assert.ok(!chosen.includes(1), 'an unscreened task never makes the candidate');
});

// ---- selectPhase ----
const setOf = (version: number, base: string, train: number) => ({
  benchBase: base, built: 'x', version, skipped: [], dropTests: [],
  tasks: Array.from({ length: train + 1 }, (_, i) => ({
    id: `t${900 + i}`, missions: [`M-${900 + i}`], request: 'synthetic request', revertPatch: 'diff', judgeTests: ['web/scripts/syn.mjs'], judgeFiles: { 'web/scripts/syn.mjs': 'x' },
    hiddenTests: [], split: i < train ? 'train' : 'holdout',
  })),
});

/** the pinned version of a build pool's rules: its pool file's ids hash, count and file hash (as the plan's pin writes them) */
const pinnedOf = (r: StepRules2, ids: string[], bytes: Buffer): StepRules2 =>
  ({ ...structuredClone(r), pool: { ...structuredClone(r.pool), poolSha256: poolIdsSha256([...ids].sort()), poolCount: ids.length, poolFileSha256: createHash('sha256').update(bytes).digest('hex') } as StepRules2['pool'] });

function phaseSetup(over: { version?: number; base?: string; rules?: StepRules2; unpinned?: boolean; sha256?: string; runs?: number; eventOk?: boolean; input?: SelectInput; state?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sel-test-'));
  const root = join(dir, 'tree'), stepsDir = join(dir, 'steps'), stepDir = join(stepsDir, '916');
  mkdirSync(join(root, 'evolve', 'bench'), { recursive: true });
  // the installed tree's pinned modules (synthetic), so the step's code pins hold
  PINNED.forEach((p, i) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), `// synthetic ${i}\n`); });
  const input = over.input ?? fixtureInput();
  writeFileSync(join(root, 'evolve', 'bench', 'tasks.json'), JSON.stringify(setOf(over.version ?? 5, over.base ?? CUR_BASE, input.currentRates.length)));
  mkdirSync(stepDir, { recursive: true });
  const poolIds = input.batchA.map((_, i) => `t${950 + i}`);
  // the pool file the build wrote: a version 3 task set on the pool's base, all train (9xx ids)
  const bytes = Buffer.from(`${JSON.stringify({ version: 3, benchBase: POOL_BASE, built: 'x', skipped: [], dropTests: [], tasks: poolIds.map((id) => ({ ...setOf(5, POOL_BASE, 1).tasks[0]!, id, split: 'train' })) }, null, 1)}\n`);
  writeFileSync(join(stepDir, 'pool.json'), bytes);
  const rules = over.rules ?? (over.unpinned ? RULES2 : pinnedOf(RULES2, poolIds, bytes));
  const calls: { cmd: string; arg?: unknown }[] = [];
  // v5's runs: one column per train task; the rate of column t is currentRates[t] (n = 16 runs: round(rate * 16) ones)
  const nRuns = over.runs ?? 16;
  const runs = Array.from({ length: nRuns }, (_, r) => ({ id: `b${r}`, purpose: 'seed', strategyVersion: 5, engineerSeconds: 60, solved: input.currentRates.map((x) => (r < Math.round(x * 16) ? 1 : 0)) as (0 | 1)[] }));
  const state = {
    step: { number: 916, state: over.state ?? 'frozen', title: 't', goal: 'g', designMd: null, designState: 'published', golive: null },
    rules: { version: 2, rules, sha256: over.sha256 ?? rulesSha256(rules), codePins: codePins(root) }, requests: [],
  };
  const fx = {
    missions: {
      async stepState() { calls.push({ cmd: 'stepState' }); return state; },
      async stepTrainRuns(q: unknown) { calls.push({ cmd: 'stepTrainRuns', arg: q }); return runs; },
      async benchTaskCounts(q: { step: { batch: 'A' | 'B' } }) {
        calls.push({ cmd: 'benchTaskCounts', arg: q });
        const src = q.step.batch === 'A' ? input.batchA.map((c, i) => [i, c] as const) : [...input.batchB.entries()];
        return { tasks: src.filter(([, c]) => c.of > 0).map(([i, c]) => ({ taskId: poolIds[i]!, solved: c.solved, of: c.of })), seconds: 0, secondsToday: 0, running: [] };
      },
      async stepEvent(b: unknown) { calls.push({ cmd: 'stepEvent', arg: b }); return { ok: over.eventOk !== false }; },
    },
    // as the real effects read it: <steps>/<n>/pool.json, its bytes parsed and hashed; null when missing
    async stepPool(n: number) {
      const f = join(stepsDir, String(n), 'pool.json');
      if (!existsSync(f)) return null;
      const b = readFileSync(f);
      return { raw: JSON.parse(b.toString('utf8')) as unknown, sha256: createHash('sha256').update(b).digest('hex') };
    },
  } as unknown as RunnerEffects;
  const events = () => calls.filter((c) => c.cmd === 'stepEvent').map((c) => c.arg as { number: number; fn: string; actor: string; summary: Record<string, unknown>; textMd: string | null });
  return { dir, root, stepsDir, stepDir, calls, fx, events, go: () => selectPhase(fx, 916, 1, { root, stepsDir }), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const quiet = async <T>(f: () => Promise<T>): Promise<T> => {
  const l = console.log, e = console.error;
  console.log = () => {}; console.error = () => {};
  try { return await f(); } finally { console.log = l; console.error = e; }
};

test('selectPhase on step 15\'s counts: exit 0, one F3 event (kind select, the fixture\'s numbers), no candidate file', async () => {
  const t = phaseSetup();
  try {
    assert.equal(await quiet(t.go), 0);
    const ev = t.events();
    assert.equal(ev.length, 1);
    assert.equal(ev[0]!.fn, 'F3');
    assert.equal(ev[0]!.actor, 'runner');
    const sm = ev[0]!.summary;
    assert.equal(sm.kind, 'select');
    assert.equal(sm.aMid, FIXTURE.expected.picked);
    assert.equal(sm.bConfirmed, FIXTURE.expected.confirmed);
    assert.equal(sm.constant, FIXTURE.expected.constant);
    assert.equal((sm.plus015aa as number).toFixed(3), FIXTURE.expected.plus015[0].toFixed(3));
    assert.equal(sm.ships, false);
    assert.deepEqual(parseStepSummary(sm), sm);
    assert.ok(!existsSync(join(t.stepDir, 'v6-candidate.json')));
    // the reads: the rules, then the current set's runs at its base, then batch A and batch B at the pool's base
    assert.deepEqual(t.calls.filter((c) => c.cmd === 'stepTrainRuns').map((c) => c.arg), [{ base: CUR_BASE, n: 16 }]);
    assert.deepEqual(t.calls.filter((c) => c.cmd === 'benchTaskCounts').map((c) => c.arg),
      [{ benchBase: POOL_BASE, purpose: 'screen', step: { number: 916, batch: 'A', includeUnstamped: false } }, { benchBase: POOL_BASE, purpose: 'screen', step: { number: 916, batch: 'B', includeUnstamped: false } }]);
  } finally { t.done(); }
});

test('selectPhase: a different installed version or base refuses with one event and exit 1, before any run or count is read', async () => {
  for (const over of [{ version: 4 }, { base: 'c'.repeat(40) }]) {
    const t = phaseSetup(over);
    try {
      assert.equal(await quiet(t.go), 1);
      assert.deepEqual(t.calls.map((c) => c.cmd), ['stepState', 'stepEvent']);
      const sm = t.events()[0]!.summary;
      assert.equal(sm.kind, 'select');
      assert.equal(sm.refused, true);
      assert.deepEqual(parseStepSummary(sm), sm);
    } finally { t.done(); }
  }
});

test('selectPhase: a step that is not frozen, rules of schema 1, or too few runs refuse with one event', async () => {
  let t = phaseSetup({ state: 'draft' });
  try { assert.equal(await quiet(t.go), 1); assert.equal(t.events().length, 1); assert.ok(!t.calls.some((c) => c.cmd === 'stepTrainRuns')); } finally { t.done(); }
  t = phaseSetup({ rules: { ...RULES2, schema: 1 } as unknown as StepRules2 });
  try { assert.equal(await quiet(t.go), 1); assert.equal(t.events().length, 1); } finally { t.done(); }
  t = phaseSetup({ runs: 15 });
  try {
    assert.equal(await quiet(t.go), 1);
    assert.equal(t.events().length, 1);
    assert.ok(!t.calls.some((c) => c.cmd === 'benchTaskCounts'));
  } finally { t.done(); }
});

test('selectPhase: a build pool step with only a tasks.json in its directory (no pool.json) refuses with one event, no counts read', async () => {
  const t = phaseSetup();
  try {
    renameSync(join(t.stepDir, 'pool.json'), join(t.stepDir, 'tasks.json'));
    assert.equal(await quiet(t.go), 1);
    assert.equal(t.events().length, 1);
    assert.equal(t.events()[0]!.summary.refused, true);
    assert.ok(!t.calls.some((c) => c.cmd === 'benchTaskCounts'));
  } finally { t.done(); }
});

test('final review I-2: selectPhase refuses, with one event of a fixed reason and no count read, when the rules hash differs, a code pin differs, the pool file changed after its pin, or the build pool is not pinned', async () => {
  const refusal = async (t: ReturnType<typeof phaseSetup>, reason: string, name: string) => {
    try {
      assert.equal(await quiet(t.go), 1, name);
      const ev = t.events();
      assert.equal(ev.length, 1, name);
      assert.deepEqual(ev[0]!.summary, { kind: 'select', refused: true, reason, attempt: 1 }, name);
      assert.ok(!t.calls.some((c) => c.cmd === 'benchTaskCounts'), `${name}: no count read`);
      assert.ok(!JSON.stringify(ev).match(/t9\d\d/), `${name}: no id in the event`);
    } finally { t.done(); }
  };
  await refusal(phaseSetup({ sha256: '0'.repeat(64) }), SELECT_REASONS.rules, 'the stored hash is of other rules');
  let t = phaseSetup();
  appendFileSync(join(t.root, PINNED[3]!), '// changed\n');
  await refusal(t, SELECT_REASONS.pins, 'a pinned module changed after the freeze');
  t = phaseSetup();
  appendFileSync(join(t.stepDir, 'pool.json'), ' ');
  await refusal(t, SELECT_REASONS.pool, 'the pool file changed after its pin (same ids, other bytes)');
  t = phaseSetup();
  const f = JSON.parse(readFileSync(join(t.stepDir, 'pool.json'), 'utf8')) as { tasks: unknown[] };
  f.tasks.pop();
  writeFileSync(join(t.stepDir, 'pool.json'), JSON.stringify(f));
  await refusal(t, SELECT_REASONS.pool, 'a task dropped from the pool file');
  await refusal(phaseSetup({ unpinned: true }), SELECT_REASONS.pool, 'a build pool that is not pinned');
  // the rules and pins are checked before the installed set and the runs are read
  t = phaseSetup({ sha256: '0'.repeat(64) });
  try { await quiet(t.go); assert.deepEqual(t.calls.map((c) => c.cmd), ['stepState', 'stepEvent']); } finally { t.done(); }
});

test('selectPhase ships: the candidate file (ids, root only, mode 0600) and the event; no file when the event is not stored', async () => {
  const batchA = Array.from({ length: 14 }, (_, i) => (i < 12 ? { solved: 4, of: 8 } : { solved: 9, of: 9 }));
  const batchB = new Map(Array.from({ length: 12 }, (_, i) => [i, { solved: 3, of: 6 }] as const));
  const input: SelectInput = { currentRates: Array.from({ length: 16 }, () => 0.5), batchA, batchB, rules: RULES2, seed: SPLIT_SEED };
  let t = phaseSetup({ input });
  try {
    assert.equal(await quiet(t.go), 0);
    assert.equal(t.events()[0]!.summary.ships, true);
    const file = join(t.stepDir, 'v6-candidate.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const body = JSON.parse(readFileSync(file, 'utf8')) as { train: string[] };
    assert.equal(body.train.length, 16);
    assert.ok(body.train.every((id) => /^t9\d\d$/.test(id)));
    assert.deepEqual(Object.keys(body), ['train']);
  } finally { t.done(); }
  t = phaseSetup({ input, eventOk: false });
  try {
    assert.equal(await quiet(t.go), 1);
    assert.ok(!existsSync(join(t.stepDir, 'v6-candidate.json')));
  } finally { t.done(); }
});
