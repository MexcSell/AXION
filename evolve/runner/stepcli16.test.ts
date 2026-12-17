// Evolution step 16, task 1 (S16-R1, R3, R7; S16-R10 items 4, 11): the runner's host copy of rules schema 2, the plan requests and the summary
// string keys answers as the contract does (the installed runner has no shared/; server/test/evolve15-runner-copies.test.ts and
// server/test/evolve16-contract.test.ts pin the same). Synthetic values only; no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  canonicalJson, parseStepRules, parseStepRequest, checkStepSummary, withoutPin, StepInputError, STEP_PHASES, STEP_ATTEMPTS, STEP_PIN_FIELDS, STEP_SUMMARY_STRING_KEYS,
  STEP_EVENT_FN_NAMES, STEP_REQUEST_FN_NAMES, STEP_RULES_INVALID, STEP_REQUEST_INVALID,
} from './stepcli.ts';
import * as contract from '../../shared/contracts/src/evolve-steps.ts';

const BASE = 'a'.repeat(40);
const STEP15_HASH = '72c9cbc6c54c51836b0f1c5301e59675918d1a56b4f03eba5010f2c1b7ae74c8';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const PINS = { poolSha256: 'c'.repeat(64), poolCount: 38, poolFileSha256: 'd'.repeat(64) };
const buildRules = (): Record<string, any> => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: BASE, missionFrom: 314, missionTo: 400, excludeCommitted: true, maxCandidates: 200 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: 'b'.repeat(40) } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
});
const pinned = (): Record<string, any> => { const r = buildRules(); Object.assign(r.pool, PINS); return r; };
const reserve = (): Record<string, any> => ({
  ...buildRules(), plan: { kind: 'measure', phases: ['batchA', 'select'] },
  pool: { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'e'.repeat(64), poolCount: 26 },
});
const mut = (make: () => Record<string, any>, f: (r: Record<string, any>) => void) => { const r = make(); f(r); return r; };
const outcome = (f: () => unknown) => { try { return { ok: f() }; } catch (e) { return { err: (e as Error).message, field: (e as { field?: string }).field }; } };
const refusal = (f: () => unknown): { message: string; field: string } => {
  try { f(); } catch (e) { assert.ok(e instanceof StepInputError); return { message: e.message, field: e.field }; }
  throw new Error('expected a refusal');
};

test('step 15 fixture: schema 1, and the hash 72c9cbc6 in the host copy', () => {
  const fixture = JSON.parse(readFileSync(new URL('./steps/fixtures/step15-rules.json', import.meta.url), 'utf8'));
  const r = parseStepRules(fixture);
  assert.equal(r.schema, 1);
  assert.equal(sha(canonicalJson(r)), STEP15_HASH);
  assert.equal(refusal(() => parseStepRules(fixture, 'draft')).field, 'schema');
  assert.equal(refusal(() => parseStepRules(fixture, 'pinned')).field, 'schema');
});

test('constants equal the contract', () => {
  assert.deepEqual([...STEP_PHASES], [...contract.STEP_PHASES]);
  assert.deepEqual(STEP_ATTEMPTS, contract.STEP_ATTEMPTS);
  assert.deepEqual([...STEP_PIN_FIELDS], [...contract.STEP_PIN_FIELDS]);
  assert.deepEqual([...STEP_SUMMARY_STRING_KEYS], [...contract.STEP_SUMMARY_STRING_KEYS]);
  assert.deepEqual([...STEP_EVENT_FN_NAMES], [...contract.STEP_EVENT_FNS]);
  assert.deepEqual([...STEP_REQUEST_FN_NAMES], [...contract.STEP_REQUEST_FNS]);
});

test('schema 2: the forms', () => {
  for (const form of [undefined, 'draft', 'frozen'] as const) assert.deepEqual(parseStepRules(buildRules(), form), buildRules());
  assert.deepEqual(parseStepRules(pinned(), 'pinned'), pinned());
  assert.deepEqual(parseStepRules(reserve()), reserve());
  for (const form of [undefined, 'draft', 'frozen'] as const) assert.equal(refusal(() => parseStepRules(pinned(), form)).field, 'pool');
  for (const pin of STEP_PIN_FIELDS) assert.equal(refusal(() => parseStepRules(mut(buildRules, (r) => { r.pool[pin] = (PINS as any)[pin]; }))).field, 'pool');
  assert.equal(refusal(() => parseStepRules(buildRules(), 'pinned')).field, 'pool');
  assert.equal(refusal(() => parseStepRules(reserve(), 'pinned')).field, 'pool');
  assert.equal(refusal(() => parseStepRules(reserve(), 'draft')).message, STEP_RULES_INVALID);
  assert.equal(refusal(() => parseStepRules(mut(reserve, (r) => { delete r.pool.poolCount; }))).field, 'pool');
});

test('schema 2: ranges and the plan', () => {
  const field = (r: unknown, form?: 'draft' | 'frozen' | 'pinned') => refusal(() => parseStepRules(r, form)).field;
  assert.equal(field(mut(buildRules, (r) => { r.screening.countEarlierScreen = true; })), 'screening.countEarlierScreen');
  for (const phases of [['batchA', 'build'], ['select'], ['build', 'batchB'], ['build', 'build'], [], ['batchA', 'batchB', 'select', 'report']])
    assert.equal(field(mut(buildRules, (r) => { r.plan.phases = phases; })), 'plan.phases', JSON.stringify(phases));
  assert.equal(field(mut(reserve, (r) => { r.plan.phases = ['build', 'batchA']; })), 'plan.phases');
  assert.equal(field(mut(buildRules, (r) => { r.pool.build.missionFrom = 401; })), 'pool.build.missionTo');
  assert.equal(field(mut(buildRules, (r) => { r.pool.build.maxCandidates = 401; })), 'pool.build.maxCandidates');
  assert.equal(field(mut(buildRules, (r) => { r.pool.build.base = 'A'.repeat(40); })), 'pool.build.base');
  assert.equal(field(mut(buildRules, (r) => { r.select.currentSet.version = 1001; })), 'select.currentSet.version');
  assert.equal(field(mut(buildRules, (r) => { r.select.currentSet.base = 'b'.repeat(39); })), 'select.currentSet.base');
  assert.equal(field(mut(pinned, (r) => { r.pool.poolFileSha256 = 'd'.repeat(63); }), 'pinned'), 'pool.poolFileSha256');
});

test('withoutPin: the pinned rules minus the pins hash as the frozen rules', () => {
  const p = parseStepRules(pinned(), 'pinned') as contract.StepRules2;
  assert.equal(canonicalJson(withoutPin(p)), canonicalJson(parseStepRules(buildRules(), 'frozen')));
  assert.notEqual(canonicalJson(p), canonicalJson(withoutPin(p)));
  assert.equal(p.pool.poolSha256, PINS.poolSha256);
});

test('the host copy answers as the contract: the same copy or the same refusal and field', () => {
  const samples: unknown[] = [buildRules(), pinned(), reserve(), null, 5, [], {}, { schema: 2 }, { schema: 3 },
    mut(buildRules, (r) => { r.extra = 1; }), mut(buildRules, (r) => { r.plan.kind = 'x'; }), mut(buildRules, (r) => { r.pool.source = 'x'; }), mut(buildRules, (r) => { r.pool.build.excludeCommitted = false; }),
    mut(buildRules, (r) => { r.pool.build.missionTo = 1_000_000; }), mut(buildRules, (r) => { r.select.pickLow = 0.9; }), mut(reserve, (r) => { r.pool.reserveVersion = 0; }),
    mut(reserve, (r) => { r.pool.poolFileSha256 = 'd'.repeat(64); }), mut(reserve, (r) => { r.screening.countEarlierScreen = true; }), mut(buildRules, (r) => { delete r.select.currentSet; })];
  for (const x of samples) for (const form of [undefined, 'draft', 'frozen', 'pinned'] as const)
    assert.deepEqual(outcome(() => parseStepRules(x, form)), outcome(() => contract.parseStepRules(x, form)), `${JSON.stringify(x)?.slice(0, 60)} ${form}`);
  const noPins = mut(reserve, (r) => { delete r.pool.poolSha256; delete r.pool.poolCount; });
  const requests: unknown[] = [{ fn: 'F1', rules: buildRules() }, { fn: 'F1', rules: pinned() }, { fn: 'F1', rules: noPins }, { fn: 'F1', rules: reserve() }, { fn: 'F2', phase: 'build', attempt: 1 }, { fn: 'F2', phase: 'build', attempt: 4 }, { fn: 'F2', phase: 'batchA', attempt: 1 },
    { fn: 'F2' }, { fn: 'F3', base: BASE, n: 16 }, { fn: 'F3', mode: 'select', phase: 'select', attempt: 3 }, { fn: 'F3', mode: 'select', phase: 'build', attempt: 3 }, { fn: 'F3', mode: 'x', phase: 'select', attempt: 3 },
    { fn: 'F3', base: BASE, n: 16, mode: 'select' }, { fn: 'F4', model: true }, { fn: 'F5' }, { fn: 'F6' }, { fn: 'F6', kind: 'result' }, { fn: 'F6', kind: 'result', phase: 'report', attempt: 2 },
    { fn: 'F6', kind: 'result', phase: 'report' }, { fn: 'F6', kind: 'result', attempt: 1 }, { fn: 'F6', kind: 'release' }, { fn: 'plan', phase: 'batchA', attempt: 1 }, { fn: 'plan', phase: 'batchB', attempt: 3 },
    { fn: 'plan', phase: 'select', attempt: 1 }, { fn: 'plan', phase: 'batchA', attempt: 0 }, { fn: 'stop' }, { fn: 'stop', x: 1 }, { fn: 'F9' }, null, 'stop', []];
  for (const x of requests) assert.deepEqual(outcome(() => parseStepRequest(x)), outcome(() => contract.parseStepRequest(x)), JSON.stringify(x)?.slice(0, 80));
  assert.deepEqual(parseStepRequest({ fn: 'F1', rules: noPins }), { fn: 'F1', rules: noPins }); // schema 2 as a draft: a reserve pool without its pins
  assert.equal(refusal(() => parseStepRequest({ fn: 'F1', rules: reserve() })).field, 'rules'); // with its pins: refused
  assert.equal(refusal(() => parseStepRequest({ fn: 'F2', phase: 'build', attempt: 4 })).message, STEP_REQUEST_INVALID);
  assert.equal(refusal(() => parseStepRequest({ fn: 'stop', x: 1 })).message, STEP_REQUEST_INVALID);
});

test('summaries: a string only under an allow-listed key, as the contract', () => {
  assert.deepEqual(checkStepSummary({ verdict: 'x' }), { verdict: 'x' });
  assert.deepEqual(checkStepSummary({ phase: 'build', attempt: 1, mark: 'done', waitingOn: 'runner', rates: [1, 2] }), { phase: 'build', attempt: 1, mark: 'done', waitingOn: 'runner', rates: [1, 2] });
  const samples: unknown[] = [{ taskName: 'x' }, { a: 'x' }, { phase: 'x'.repeat(81) }, { reason: 'ok' }, { kind: 'result', n: 1 }, { a: { b: 1 } }, { a: null }, { a: [1, 'x'] }, { 'a b': 1 }, [1], null];
  for (const x of samples) assert.deepEqual(outcome(() => checkStepSummary(x)).err === undefined, outcome(() => contract.parseStepSummary(x)).err === undefined, JSON.stringify(x));
  assert.throws(() => checkStepSummary({ taskName: 'x' }), { message: 'The step event summary is not valid.' });
});
