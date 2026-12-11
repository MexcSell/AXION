import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalJson, parseStepRules, parseStepRequest, parseStepSummary, withoutPin, StepInputError, STEP_PHASES, STEP_PLAN_MARKS, STEP_WAITING_ON, STEP_ATTEMPTS,
  STEP_EVENT_FNS, STEP_REQUEST_FNS, STEP_PIN_FIELDS, STEP_SUMMARY_STRING_KEYS, STEP_RULES_INVALID, STEP_REQUEST_INVALID, STEP_SUMMARY_INVALID } from '../../shared/contracts/src/evolve-steps.ts';

// Evolution step 16, task 1 (S16-R1, R3, R7; S16-R10 items 4 and 11): rules schema 2 (a plan, a build-sourced pool, the pin forms), the plan
// requests and events, the summary string keys. Pure: no database. Every value here is synthetic.
const BASE = 'a'.repeat(40);
const SET_BASE = 'b'.repeat(40);
const STEP15_HASH = '72c9cbc6c54c51836b0f1c5301e59675918d1a56b4f03eba5010f2c1b7ae74c8';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const common = () => ({
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: SET_BASE } },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 0 },
});
const buildRules = (): Record<string, any> => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: BASE, missionFrom: 314, missionTo: 400, excludeCommitted: true, maxCandidates: 200 } },
  ...common(),
});
const PINS = { poolSha256: 'c'.repeat(64), poolCount: 38, poolFileSha256: 'd'.repeat(64) };
const pinnedRules = (): Record<string, any> => { const r = buildRules(); Object.assign(r.pool, PINS); return r; };
const reserveRules = (): Record<string, any> => ({
  schema: 2, plan: { kind: 'measure', phases: ['batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'e'.repeat(64), poolCount: 26 },
  ...common(),
});
const fails = (f: () => unknown, message = STEP_RULES_INVALID) => {
  try { f(); } catch (e) { expect(e).toBeInstanceOf(StepInputError); expect((e as Error).message).toBe(message); return (e as StepInputError).field; }
  throw new Error('expected a refusal');
};
const mutate = (make: () => Record<string, any>, f: (r: Record<string, any>) => void) => { const r = make(); f(r); return r; };

describe('step 15 stays as it was (item 4)', () => {
  const fixture = JSON.parse(readFileSync(new URL('../../evolve/runner/steps/fixtures/step15-rules.json', import.meta.url), 'utf8'));
  it('the fixture parses as schema 1 and keeps its hash', () => {
    const r = parseStepRules(fixture);
    expect(r.schema).toBe(1);
    expect(sha(canonicalJson(r))).toBe(STEP15_HASH);
    expect(sha(canonicalJson(fixture))).toBe(STEP15_HASH);
  });
  it('schema 1 is a frozen form only', () => {
    expect(parseStepRules(fixture, 'frozen').schema).toBe(1);
    expect(fails(() => parseStepRules(fixture, 'draft'))).toBe('schema');
    expect(fails(() => parseStepRules(fixture, 'pinned'))).toBe('schema');
  });
  it('a schema 1 object with an unknown schema or an extra key is refused as before', () => {
    expect(fails(() => parseStepRules({ ...fixture, schema: 3 }))).toBe('schema');
    expect(fails(() => parseStepRules({ ...fixture, plan: { kind: 'measure', phases: ['batchA'] } }))).toBe('rules');
  });
});

describe('schema 2 rules and their forms (S16-R1, S16-R3)', () => {
  it('constants', () => {
    expect([...STEP_PHASES]).toEqual(['build', 'batchA', 'batchB', 'select', 'report']);
    expect([...STEP_PLAN_MARKS]).toEqual(['start', 'done', 'failed', 'ready']);
    expect([...STEP_WAITING_ON]).toEqual(['runner', 'owner-freeze', 'owner-retry', 'owner-close', 'controller']);
    expect(STEP_ATTEMPTS).toEqual({ min: 1, max: 3 });
    expect([...STEP_EVENT_FNS]).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'note', 'plan']);
    expect([...STEP_REQUEST_FNS]).toEqual(['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'plan', 'stop']);
    expect([...STEP_PIN_FIELDS]).toEqual(['poolSha256', 'poolCount', 'poolFileSha256']);
  });
  it('a build pool without a pin is frozen (the default) and a draft; a reserve pool needs its two pins to be frozen', () => {
    for (const form of [undefined, 'draft', 'frozen'] as const) expect(parseStepRules(buildRules(), form)).toEqual(buildRules());
    expect(parseStepRules(reserveRules())).toEqual(reserveRules());
    expect(parseStepRules(reserveRules(), 'frozen')).toEqual(reserveRules());
  });
  it('a copy is returned, not the input', () => {
    const r = buildRules();
    const out = parseStepRules(r) as any;
    out.pool.build.base = 'x';
    out.plan.phases.pop();
    expect(r.pool.build.base).toBe(BASE);
    expect(r.plan.phases).toHaveLength(5);
  });
  it('a pin field fails frozen and draft; all three pass pinned', () => {
    for (const pin of STEP_PIN_FIELDS) {
      const r = mutate(buildRules, (x) => { x.pool[pin] = (PINS as any)[pin]; });
      expect(fails(() => parseStepRules(r, 'frozen'))).toBe('pool');
      expect(fails(() => parseStepRules(r, 'draft'))).toBe('pool');
      expect(fails(() => parseStepRules(r, 'pinned'))).toBe('pool');
    }
    expect(parseStepRules(pinnedRules(), 'pinned')).toEqual(pinnedRules());
    expect(fails(() => parseStepRules(pinnedRules(), 'frozen'))).toBe('pool');
    expect(fails(() => parseStepRules(pinnedRules(), 'draft'))).toBe('pool');
    expect(fails(() => parseStepRules(pinnedRules()))).toBe('pool');
  });
  it('pinned needs a build pool, all three pins, in range', () => {
    expect(fails(() => parseStepRules(reserveRules(), 'pinned'))).toBe('pool');
    expect(fails(() => parseStepRules(buildRules(), 'pinned'))).toBe('pool');
    expect(fails(() => parseStepRules(mutate(pinnedRules, (r) => { r.pool.poolSha256 = 'C'.repeat(64); }), 'pinned'))).toBe('pool.poolSha256');
    expect(fails(() => parseStepRules(mutate(pinnedRules, (r) => { r.pool.poolFileSha256 = 'd'.repeat(63); }), 'pinned'))).toBe('pool.poolFileSha256');
    expect(fails(() => parseStepRules(mutate(pinnedRules, (r) => { r.pool.poolCount = 0; }), 'pinned'))).toBe('pool.poolCount');
    expect(fails(() => parseStepRules(mutate(pinnedRules, (r) => { r.pool.poolCount = 1.5; }), 'pinned'))).toBe('pool.poolCount');
  });
  it('a reserve pool: no draft without pins either way, no file pin, both pins', () => {
    expect(fails(() => parseStepRules(reserveRules(), 'draft'))).toBe('pool');
    expect(parseStepRules(mutate(reserveRules, (r) => { delete r.pool.poolSha256; delete r.pool.poolCount; }), 'draft').schema).toBe(2);
    expect(fails(() => parseStepRules(mutate(reserveRules, (r) => { delete r.pool.poolCount; })))).toBe('pool');
    expect(fails(() => parseStepRules(mutate(reserveRules, (r) => { delete r.pool.poolSha256; })))).toBe('pool');
    expect(fails(() => parseStepRules(mutate(reserveRules, (r) => { r.pool.poolFileSha256 = 'd'.repeat(64); })))).toBe('pool');
    expect(fails(() => parseStepRules(mutate(reserveRules, (r) => { r.pool.reserveFile = 'x.json'; })))).toBe('pool.reserveFile');
    expect(fails(() => parseStepRules(mutate(reserveRules, (r) => { r.pool.excludeSet.splits = []; })))).toBe('pool.excludeSet.splits');
  });
  it('countEarlierScreen must be false with a build pool', () => {
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.screening.countEarlierScreen = true; })))).toBe('screening.countEarlierScreen');
    expect(fails(() => parseStepRules(mutate(pinnedRules, (r) => { r.screening.countEarlierScreen = true; }), 'pinned'))).toBe('screening.countEarlierScreen');
    expect(parseStepRules(mutate(reserveRules, (r) => { r.screening.countEarlierScreen = true; })).schema).toBe(2);
  });
  it('the plan: a non-empty subsequence in order, build exactly with a build pool, batchB and select need batchA', () => {
    const plan = (make: () => Record<string, any>, phases: unknown) => mutate(make, (r) => { r.plan.phases = phases; });
    for (const phases of [['batchA', 'build', 'batchB', 'select', 'report'], ['select'], ['build', 'batchB'], ['build', 'select'], ['build', 'report', 'select'], ['build', 'build', 'batchA'],
      [], ['build', 'batchA', 'batchC'], 'build', ['report', 'build']]) expect(fails(() => parseStepRules(plan(buildRules, phases))), JSON.stringify(phases)).toBe('plan.phases');
    expect(fails(() => parseStepRules(plan(buildRules, ['batchA', 'batchB', 'select', 'report'])))).toBe('plan.phases'); // a build pool without `build`
    expect(fails(() => parseStepRules(plan(reserveRules, ['build', 'batchA'])))).toBe('plan.phases'); // `build` with a reserve pool
    expect(fails(() => parseStepRules(plan(reserveRules, ['select'])))).toBe('plan.phases');
    for (const phases of [['build'], ['build', 'batchA'], ['build', 'batchA', 'select'], ['build', 'report'], ['build', 'batchA', 'batchB', 'select', 'report']]) expect(parseStepRules(plan(buildRules, phases)).schema).toBe(2);
    for (const phases of [['batchA'], ['batchA', 'select', 'report'], ['report']]) expect(parseStepRules(plan(reserveRules, phases)).schema).toBe(2);
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.plan.kind = 'other'; })))).toBe('plan.kind');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.plan.extra = 1; })))).toBe('plan');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { delete r.plan; })))).toBe('rules');
  });
  it('the build pool and the current set: ranges', () => {
    const b = (f: (build: Record<string, any>) => void) => mutate(buildRules, (r) => f(r.pool.build));
    expect(fails(() => parseStepRules(b((x) => { x.missionFrom = 0; })))).toBe('pool.build.missionFrom');
    expect(fails(() => parseStepRules(b((x) => { x.missionTo = 1_000_000; })))).toBe('pool.build.missionTo');
    expect(fails(() => parseStepRules(b((x) => { x.missionFrom = 401; })))).toBe('pool.build.missionTo');
    expect(parseStepRules(b((x) => { x.missionFrom = 400; })).schema).toBe(2);
    expect(parseStepRules(b((x) => { x.missionFrom = 1; x.missionTo = 999_999; })).schema).toBe(2);
    expect(fails(() => parseStepRules(b((x) => { x.maxCandidates = 0; })))).toBe('pool.build.maxCandidates');
    expect(fails(() => parseStepRules(b((x) => { x.maxCandidates = 401; })))).toBe('pool.build.maxCandidates');
    expect(parseStepRules(b((x) => { x.maxCandidates = 400; })).schema).toBe(2);
    expect(fails(() => parseStepRules(b((x) => { x.excludeCommitted = false; })))).toBe('pool.build.excludeCommitted');
    expect(fails(() => parseStepRules(b((x) => { x.base = 'A'.repeat(40); })))).toBe('pool.build.base');
    expect(fails(() => parseStepRules(b((x) => { x.extra = 1; })))).toBe('pool.build');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.pool.source = 'other'; })))).toBe('pool.source');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.select.currentSet.version = 0; })))).toBe('select.currentSet.version');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.select.currentSet.version = 1001; })))).toBe('select.currentSet.version');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.select.currentSet.base = 'b'.repeat(39); })))).toBe('select.currentSet.base');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { delete r.select.currentSet; })))).toBe('select');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.select.pickLow = 0.9; })))).toBe('select.pickHigh');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.screening.earlyStopSame = 12; })))).toBe('screening.earlyStopSame');
    expect(fails(() => parseStepRules(mutate(buildRules, (r) => { r.extra = 1; })))).toBe('rules');
  });
  it('withoutPin: the rules minus the three pin fields, and the same canonical JSON as the frozen rules', () => {
    const pinned = parseStepRules(pinnedRules(), 'pinned') as any;
    const frozen = parseStepRules(buildRules(), 'frozen') as any;
    expect(canonicalJson(withoutPin(pinned))).toBe(canonicalJson(frozen));
    expect(canonicalJson(pinned)).not.toBe(canonicalJson(frozen));
    expect(Object.keys(withoutPin(pinned).pool).sort()).toEqual(['build', 'source']);
    expect(Object.keys(withoutPin(parseStepRules(reserveRules()) as any).pool)).not.toContain('poolSha256');
    expect(pinned.pool.poolSha256).toBe(PINS.poolSha256); // the input is not changed
  });
});

describe('requests (S16-R1, S16-R7)', () => {
  const req = (x: unknown) => parseStepRequest(x);
  const bad = (x: unknown) => fails(() => req(x), STEP_REQUEST_INVALID);
  it('F2 names the build phase and an attempt of 1 to 3', () => {
    expect(req({ fn: 'F2', phase: 'build', attempt: 1 })).toEqual({ fn: 'F2', phase: 'build', attempt: 1 });
    expect(req({ fn: 'F2', phase: 'build', attempt: 3 })).toEqual({ fn: 'F2', phase: 'build', attempt: 3 });
    expect(bad({ fn: 'F2', phase: 'build', attempt: 4 })).toBe('attempt');
    expect(bad({ fn: 'F2', phase: 'build', attempt: 0 })).toBe('attempt');
    expect(bad({ fn: 'F2', phase: 'build', attempt: 1.5 })).toBe('attempt');
    expect(bad({ fn: 'F2', phase: 'batchA', attempt: 1 })).toBe('phase');
    expect(bad({ fn: 'F2' })).toBe('request');
    expect(bad({ fn: 'F2', phase: 'build', attempt: 1, x: 1 })).toBe('request');
  });
  it('F3 has the calibration form and the select form', () => {
    expect(req({ fn: 'F3', base: BASE, n: 16 })).toEqual({ fn: 'F3', base: BASE, n: 16 });
    expect(req({ fn: 'F3', mode: 'select', phase: 'select', attempt: 2 })).toEqual({ fn: 'F3', mode: 'select', phase: 'select', attempt: 2 });
    expect(bad({ fn: 'F3', mode: 'select', phase: 'select', attempt: 4 })).toBe('attempt');
    expect(bad({ fn: 'F3', mode: 'select', phase: 'build', attempt: 1 })).toBe('phase');
    expect(bad({ fn: 'F3', mode: 'other', phase: 'select', attempt: 1 })).toBe('mode');
    expect(bad({ fn: 'F3', mode: 'select', phase: 'select' })).toBe('request');
    expect(bad({ fn: 'F3', base: BASE, n: 16, mode: 'select' })).toBe('request');
    expect(bad({ fn: 'F3', base: BASE, n: 7 })).toBe('n');
  });
  it('F6 result, with phase and attempt together or not at all', () => {
    expect(req({ fn: 'F6', kind: 'result' })).toEqual({ fn: 'F6', kind: 'result' });
    expect(req({ fn: 'F6', kind: 'result', phase: 'report', attempt: 3 })).toEqual({ fn: 'F6', kind: 'result', phase: 'report', attempt: 3 });
    expect(bad({ fn: 'F6', kind: 'result', phase: 'report' })).toBe('attempt');
    expect(bad({ fn: 'F6', kind: 'result', attempt: 1 })).toBe('phase');
    expect(bad({ fn: 'F6', kind: 'release' })).toBe('kind');
    expect(bad({ fn: 'F6', kind: 'result', phase: 'select', attempt: 1 })).toBe('phase');
    expect(bad({ fn: 'F6', kind: 'result', phase: 'report', attempt: 4 })).toBe('attempt');
  });
  it('plan and stop', () => {
    expect(req({ fn: 'plan', phase: 'batchA', attempt: 1 })).toEqual({ fn: 'plan', phase: 'batchA', attempt: 1 });
    expect(req({ fn: 'plan', phase: 'batchB', attempt: 3 })).toEqual({ fn: 'plan', phase: 'batchB', attempt: 3 });
    expect(bad({ fn: 'plan', phase: 'select', attempt: 1 })).toBe('phase');
    expect(bad({ fn: 'plan', phase: 'batchA', attempt: 4 })).toBe('attempt');
    expect(req({ fn: 'stop' })).toEqual({ fn: 'stop' });
    expect(bad({ fn: 'stop', x: 1 })).toBe('request');
  });
  it('F1 takes either schema; F4 and F5 are as before', () => {
    expect(req({ fn: 'F1', rules: buildRules() })).toEqual({ fn: 'F1', rules: buildRules() });
    expect(bad({ fn: 'F1', rules: pinnedRules() })).toBe('rules');
    // schema 2 parses as a draft (S16-R2: the site never sends a reserve pool's two pins; the tick fills them in), schema 1 as frozen
    const noPins = mutate(reserveRules, (r) => { delete r.pool.poolSha256; delete r.pool.poolCount; });
    expect(req({ fn: 'F1', rules: noPins })).toEqual({ fn: 'F1', rules: noPins });
    expect(bad({ fn: 'F1', rules: reserveRules() })).toBe('rules');
    expect(bad({ fn: 'F1', rules: mutate(buildRules, (r) => { r.pool.poolSha256 = 'c'.repeat(64); }) })).toBe('rules');
    expect(req({ fn: 'F1', rules: JSON.parse(readFileSync(new URL('../../evolve/runner/steps/fixtures/step15-rules.json', import.meta.url), 'utf8')) }).fn).toBe('F1');
    expect(bad({ fn: 'F1', rules: mutate(buildRules, (r) => { r.plan.phases = ['select']; }) })).toBe('rules');
    expect(req({ fn: 'F5' })).toEqual({ fn: 'F5' });
    expect(req({ fn: 'F4', model: false })).toEqual({ fn: 'F4', model: false });
    expect(bad({ fn: 'F7' })).toBe('fn');
  });
});

describe('event summaries: a string only under an allow-listed key (S16-R10 item 11)', () => {
  const bad = (x: unknown) => fails(() => parseStepSummary(x), STEP_SUMMARY_INVALID);
  it('the list holds the keys the step 15 writers use and the plan keys', () => {
    for (const k of ['stage', 'phase', 'refused', 'sha12', 'from12', 'to12', 'version', 'rulesSha256', 'previousSha256', 'state', 'from', 'verdict', 'mark', 'waitingOn', 'kind', 'reason'])
      expect(STEP_SUMMARY_STRING_KEYS, k).toContain(k);
  });
  it('a string under a listed key passes; under any other key it fails', () => {
    expect(parseStepSummary({ verdict: 'x' })).toEqual({ verdict: 'x' });
    expect(parseStepSummary({ phase: 'build', attempt: 1, mark: 'start', waitingOn: 'runner' })).toEqual({ phase: 'build', attempt: 1, mark: 'start', waitingOn: 'runner' });
    expect(bad({ taskName: 'x' })).toBe('summary');
    expect(bad({ a: 'x' })).toBe('summary');
    expect(bad({ phase: 'x'.repeat(81) })).toBe('summary');
  });
  it('numbers, booleans and number lists stay allowed under any key', () => {
    const s = { count: 3, ok: true, rates: [0.25, 0.5], setA_x: [1, 2, 3] };
    expect(parseStepSummary(s)).toEqual(s);
    for (const x of [{ a: { b: 1 } }, { a: null }, { rates: [1, 'x'] }, { 'a b': 1 }, [1], null]) expect(() => parseStepSummary(x), JSON.stringify(x)).toThrow(StepInputError);
  });
});
