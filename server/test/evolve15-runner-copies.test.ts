import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalJson as contractCanonical, parseStepRequest as contractRequest, parseStepRules as contractRules, STEP_NUMBER, STEP_TEXT_LIMITS, STEP_RULE_RANGES,
  STEP_RULES_INVALID, STEP_REQUEST_INVALID, STEP_ACTORS, STEP_EVENT_FNS, STEP_REQUEST_FNS, STEP_PHASES, STEP_ATTEMPTS, STEP_PIN_FIELDS, STEP_SUMMARY_STRING_KEYS,
  STEP_PLAN_MARKS, STEP_WAITING_ON,
  parseStepSummary as contractSummary } from '../../shared/contracts/src/evolve-steps.ts';
import { canonicalJson, parseStepRequest, parseStepRules, STEP_NUMBER_BOUNDS, STEP_TEXT_BOUNDS, STEP_RULE_RANGES as HOST_RANGES, STEP_RULES_INVALID as HOST_RULES_INVALID,
  STEP_REQUEST_INVALID as HOST_REQUEST_INVALID, STEP_ACTOR_NAMES, STEP_EVENT_FN_NAMES, STEP_REQUEST_FN_NAMES, STEP_PHASES as HOST_PHASES, STEP_ATTEMPTS as HOST_ATTEMPTS,
  STEP_PIN_FIELDS as HOST_PIN_FIELDS, STEP_SUMMARY_STRING_KEYS as HOST_STRING_KEYS, STEP_PLAN_MARKS as HOST_PLAN_MARKS, STEP_WAITING_ON as HOST_WAITING_ON,
  checkStepSummary } from '../../evolve/runner/stepcli.ts';

// the web's stepHash.ts imports the contract through the `@contracts` alias, which this config does not know: point it at the contract file itself
vi.mock('@contracts', async () => await import('../../shared/contracts/src/evolve-steps.ts'));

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
    // step 16: the plan's requests and events, the phases, the attempts, the pin fields and the summary string keys
    expect([...STEP_REQUEST_FN_NAMES]).toEqual([...STEP_REQUEST_FNS]);
    expect([...HOST_PHASES]).toEqual([...STEP_PHASES]);
    expect(HOST_ATTEMPTS).toEqual(STEP_ATTEMPTS);
    expect([...HOST_PIN_FIELDS]).toEqual([...STEP_PIN_FIELDS]);
    expect([...HOST_STRING_KEYS]).toEqual([...STEP_SUMMARY_STRING_KEYS]);
    // the plan's marks and what a step waits on (the plan module writes both into every mark)
    expect([...HOST_PLAN_MARKS]).toEqual([...STEP_PLAN_MARKS]);
    expect([...HOST_WAITING_ON]).toEqual([...STEP_WAITING_ON]);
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

  // ---- step 16 (S16-R1, R3, R7; S16-R10 items 4 and 11): schema 2, the plan requests, the summary keys, and step 15's hash in all three copies
  const BUILD = (): Record<string, any> => ({
    schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
    pool: { source: 'build', build: { base: BASE, missionFrom: 314, missionTo: 400, excludeCommitted: true, maxCandidates: 200 } },
    screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
    select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: 'b'.repeat(40) } },
    calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
  });
  const PINNED = (): Record<string, any> => { const r = BUILD(); Object.assign(r.pool, { poolSha256: 'c'.repeat(64), poolCount: 38, poolFileSha256: 'd'.repeat(64) }); return r; };
  const RESERVE2 = (): Record<string, any> => ({ ...BUILD(), plan: { kind: 'measure', phases: ['batchA'] }, pool: { source: 'reserve', ...clone().pool } });

  it('parseStepRules schema 2: the same copy or the same refusal in every form', () => {
    const mut = (make: () => Record<string, any>, f: (r: Record<string, any>) => void) => { const r = make(); f(r); return r; };
    const samples: unknown[] = [BUILD(), PINNED(), RESERVE2(), mut(BUILD, (r) => { r.pool.poolSha256 = 'c'.repeat(64); }), mut(RESERVE2, (r) => { delete r.pool.poolCount; }),
      mut(BUILD, (r) => { r.screening.countEarlierScreen = true; }), mut(BUILD, (r) => { r.plan.phases = ['batchA', 'build']; }), mut(BUILD, (r) => { r.plan.phases = ['select']; }),
      mut(BUILD, (r) => { r.plan.phases = ['batchA']; }), mut(BUILD, (r) => { r.pool.build.maxCandidates = 401; }), mut(BUILD, (r) => { r.select.currentSet.version = 0; }), mut(BUILD, (r) => { delete r.plan; })];
    for (const x of samples) for (const form of [undefined, 'draft', 'frozen', 'pinned'] as const)
      expect(outcome(() => parseStepRules(x, form)), `${JSON.stringify(x)?.slice(0, 60)} ${form}`).toEqual(outcome(() => contractRules(x, form)));
    expect(parseStepRules(PINNED(), 'pinned')).toEqual(PINNED());
  });

  it('parseStepRequest for the plan: the same copy or the same refusal', () => {
    const samples: unknown[] = [{ fn: 'F2', phase: 'build', attempt: 1 }, { fn: 'F2', phase: 'build', attempt: 4 }, { fn: 'F3', mode: 'select', phase: 'select', attempt: 2 }, { fn: 'F3', mode: 'select', phase: 'select' },
      { fn: 'F6', kind: 'result' }, { fn: 'F6', kind: 'result', phase: 'report', attempt: 1 }, { fn: 'F6', kind: 'result', phase: 'report' }, { fn: 'plan', phase: 'batchB', attempt: 3 }, { fn: 'plan', phase: 'select', attempt: 1 },
      { fn: 'stop' }, { fn: 'stop', x: 1 }, { fn: 'F1', rules: BUILD() }, { fn: 'F1', rules: PINNED() },
      { fn: 'F1', rules: (() => { const r = RESERVE2(); delete r.pool.poolSha256; delete r.pool.poolCount; return r; })() }, { fn: 'F1', rules: RESERVE2() }];
    for (const x of samples) expect(outcome(() => parseStepRequest(x)), JSON.stringify(x)).toEqual(outcome(() => contractRequest(x)));
  });

  it('summaries: a string only under an allow-listed key, in both copies', () => {
    const samples: unknown[] = [{ verdict: 'x' }, { taskName: 'x' }, { phase: 'build', mark: 'start', attempt: 1 }, { a: 'x' }, { reason: 'x'.repeat(81) }, { rates: [1, 2], ok: true }, { a: [1, 'x'] }, { a: null }];
    for (const x of samples) { const a = outcome(() => checkStepSummary(x)), b = outcome(() => contractSummary(x)); expect({ ...a, field: undefined }, JSON.stringify(x)).toEqual({ ...b, field: undefined }); } // the host's refusal has no field
  });

  it('step 15\'s frozen rules keep their hash 72c9cbc6… in the contract, the runner\'s copy and the web\'s stepHash (item 4)', async () => {
    const fixture = JSON.parse(readFileSync(new URL('../../evolve/runner/steps/fixtures/step15-rules.json', import.meta.url), 'utf8'));
    const want = '72c9cbc6c54c51836b0f1c5301e59675918d1a56b4f03eba5010f2c1b7ae74c8';
    const { rulesHash } = await import('../../web/src/features/evolution/stepHash.ts');
    expect(createHash('sha256').update(contractCanonical(contractRules(fixture))).digest('hex')).toBe(want);
    expect(createHash('sha256').update(canonicalJson(parseStepRules(fixture))).digest('hex')).toBe(want);
    expect(rulesHash(fixture)).toBe(want);
    expect(rulesHash(PINNED())).toBe(createHash('sha256').update(contractCanonical(PINNED())).digest('hex'));
  });
});
