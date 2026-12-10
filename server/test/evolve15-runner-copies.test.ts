import { describe, it, expect } from 'vitest';
import { canonicalJson as contractCanonical, parseStepRequest as contractRequest, parseStepRules as contractRules, STEP_NUMBER, STEP_TEXT_LIMITS, STEP_RULE_RANGES,
  STEP_RULES_INVALID, STEP_REQUEST_INVALID, STEP_ACTORS, STEP_EVENT_FNS } from '../../shared/contracts/src/evolve-steps.ts';
import { canonicalJson, parseStepRequest, parseStepRules, STEP_NUMBER_BOUNDS, STEP_TEXT_BOUNDS, STEP_RULE_RANGES as HOST_RANGES, STEP_RULES_INVALID as HOST_RULES_INVALID,
  STEP_REQUEST_INVALID as HOST_REQUEST_INVALID, STEP_ACTOR_NAMES, STEP_EVENT_FN_NAMES } from '../../evolve/runner/stepcli.ts';

// Evolution step 15, task 3 (S15-R2): the runner's host copies of parseStepRules, parseStepRequest and canonicalJson (the installed runner has no shared/)
// give the same answers and the same refusals as the contract. No database. Fixtures are synthetic.
const BASE = 'a'.repeat(40);
const RULES = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'b'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};
const clone = () => structuredClone(RULES) as Record<string, any>;
const outcome = (f: () => unknown) => { try { return { ok: f() }; } catch (e) { return { err: (e as Error).message, field: (e as { field?: string }).field }; } };

describe('the runner\'s host copies of the rules checks equal the contract', () => {
  it('constants', () => {
    expect(HOST_RANGES).toEqual(STEP_RULE_RANGES);
    expect(STEP_NUMBER_BOUNDS).toEqual(STEP_NUMBER);
    expect(STEP_TEXT_BOUNDS).toEqual(STEP_TEXT_LIMITS);
    expect(HOST_RULES_INVALID).toBe(STEP_RULES_INVALID);
    expect(HOST_REQUEST_INVALID).toBe(STEP_REQUEST_INVALID);
    // task 10: the event kinds and actors step-events answers
    expect([...STEP_ACTOR_NAMES]).toEqual([...STEP_ACTORS]);
    expect([...STEP_EVENT_FN_NAMES]).toEqual([...STEP_EVENT_FNS]);
  });

  it('parseStepRules: the same copy or the same refusal (and field) on valid, mutated and malformed input', () => {
    const mutate = (f: (r: Record<string, any>) => void) => { const r = clone(); f(r); return r; };
    const samples: unknown[] = [RULES, null, 5, 'x', [], {},
      mutate((r) => { r.extra = 1; }), mutate((r) => { r.schema = 2; }), mutate((r) => { delete r.pool; }),
      mutate((r) => { r.pool.benchBase = 'A'.repeat(40); }), mutate((r) => { r.pool.poolSha256 = 'b'.repeat(63); }), mutate((r) => { r.pool.poolCount = 0; }), mutate((r) => { r.pool.poolCount = 10_001; }),
      mutate((r) => { r.pool.excludeSet.splits = []; }), mutate((r) => { r.pool.excludeSet.splits = ['train', 'train']; }), mutate((r) => { r.pool.excludeSet.splits = ['holdout']; }),
      mutate((r) => { r.pool.reserveFile = 'x.json'; }), mutate((r) => { r.pool.excludeSet.file = 'x.json'; }),
      mutate((r) => { r.screening.maxResults = 2; }), mutate((r) => { r.screening.maxResults = 5; r.screening.earlyStopSame = 6; }), mutate((r) => { r.screening.countEarlierScreen = 'yes'; }),
      mutate((r) => { r.screening.batchBResults = 0; }), mutate((r) => { r.screening.batchBResults = 13; }), mutate((r) => { r.screening.capMin = 2001; }), mutate((r) => { r.screening.dailyCapMin = 0; }),
      mutate((r) => { r.select.pickLow = 0.9; }), mutate((r) => { r.select.pickHigh = 1.1; }), mutate((r) => { r.select.powerBound = 0; }), mutate((r) => { r.select.trainSize = 7; }), mutate((r) => { r.select.pickLow = Number.NaN; }),
      mutate((r) => { r.calibration.trainRuns = 7; }), mutate((r) => { r.calibration.trainRuns = 33; }), mutate((r) => { r.reviews.perDay = 11; }), mutate((r) => { r.reviews.perDay = 1.5; })];
    for (const x of samples) expect(outcome(() => parseStepRules(x)), JSON.stringify(x)?.slice(0, 80)).toEqual(outcome(() => contractRules(x)));
    expect(parseStepRules(RULES)).toEqual(RULES);
  });

  it('parseStepRequest: the same copy or the same refusal on every function and malformed input', () => {
    const samples: unknown[] = [{ fn: 'F1', rules: RULES }, { fn: 'F1', rules: { schema: 1 } }, { fn: 'F1' }, { fn: 'F3', base: BASE, n: 16 }, { fn: 'F3', base: BASE, n: 7 }, { fn: 'F3', base: BASE, n: 33 }, { fn: 'F3', base: 'x', n: 16 },
      { fn: 'F3', base: BASE }, { fn: 'F4', model: true }, { fn: 'F4', model: false, from: BASE, to: 'c'.repeat(40) }, { fn: 'F4', model: true, from: BASE }, { fn: 'F4', from: BASE, to: BASE }, { fn: 'F4', model: 'yes' },
      { fn: 'F4', model: true, extra: 1 }, { fn: 'F5' }, { fn: 'F6' }, { fn: 'F5', x: 1 }, { fn: 'F2' }, { fn: 'F9' }, {}, null, 'F3', [], 7];
    for (const x of samples) expect(outcome(() => parseStepRequest(x)), JSON.stringify(x)?.slice(0, 80)).toEqual(outcome(() => contractRequest(x)));
  });

  it('canonicalJson: the same text', () => {
    const samples: unknown[] = [RULES, { b: 1, a: { d: [3, { z: 1, y: undefined }], c: null } }, [1, undefined, () => 1], 'x', 5, null, undefined, { a: () => 1, b: 'é"' }];
    for (const x of samples) expect(canonicalJson(x)).toBe(contractCanonical(x));
  });
});
