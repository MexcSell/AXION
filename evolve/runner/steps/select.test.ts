// Evolution step 15 (S15-R4, R10): the selection helpers on synthetic counts (9xx ids; nothing real is named).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchAState, pickA, v6Candidate } from './select.ts';
import type { StepRules } from '../../../shared/contracts/src/evolve-steps.ts';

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
