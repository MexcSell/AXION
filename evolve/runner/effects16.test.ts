// Evolution step 16, task 3 (S16-R1, R3, R4): the runner's typed wrappers for step-file, step-pin and the step 16 additions of step-state, step-event and
// step-freeze, against canned CLI answers (a fake `docker`). Synthetic values only: made-up shas, step numbers 9xx; no task id, no database, no host path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeEffects, realProc } from './effects.ts';
import type { Proc } from './effects.ts';
import type { Exec } from './workshop.ts';
import { runnerPaths } from './config.ts';

const NO_EXEC: Exec = { async run(cmd) { throw new Error(`real Exec in a test (${cmd})`); }, async sleep() {} };
const BASE = 'a'.repeat(40);
const ok1 = (o: unknown) => ({ code: 0, stdout: `${JSON.stringify(o)}\n` });
const refused = (error: string) => ({ code: 1, stdout: `${JSON.stringify({ error })}\n` });

/** the effects over a temporary root whose `docker run` answers come from `answers` by command name; `last()` is the argv and stdin body of the newest call */
function cliWorld(answers: Record<string, { code: number; stdout: string }>) {
  const root = mkdtempSync(join(tmpdir(), 'evolve-runner-16-'));
  mkdirSync(join(root, 'secrets'), { mode: 0o700 });
  writeFileSync(join(root, 'secrets', 'live.env'), 'DATABASE_URL=postgresql:///axion?host=/var/run/postgresql&user=axion\n', { mode: 0o600 });
  writeFileSync(join(root, 'state.json'), JSON.stringify({ active: 'blue', activeImage: 'abc123-20261127T000000Z', activeSha: BASE, previousImage: null, previousSha: null, database: 'axion' }));
  const calls: { args: string[]; input: string }[] = [];
  const proc: Proc = async (cmd, args, o = {}) => {
    if (cmd !== 'docker') return realProc(cmd, args, o);
    calls.push({ args, input: o.input ?? '' });
    const a = answers[args[args.indexOf('src/cli/evolve-missions.ts') + 1]] ?? { code: 1, stdout: '' };
    return { code: a.code, stdout: a.stdout, stderr: '', truncated: false };
  };
  const fx = makeEffects({ paths: runnerPaths({ AXION_GUARD_ROOT: root }), proc, exec: NO_EXEC, prefix: 'axion-t4', guardBin: join(tmpdir(), 'axion-t4-no-such-guard', 'axion-guard'), log: () => {}, uidGid: '999:999', workerIds: '64999:64998' });
  const last = () => { const c = calls.at(-1)!; return { argv: c.args.slice(c.args.indexOf('src/cli/evolve-missions.ts') + 1), body: c.input === '' ? null : JSON.parse(c.input) }; };
  return { fx, last, count: () => calls.length };
}

const SHA = (c: string) => c.repeat(64);
const STEP = { number: 916, state: 'frozen', title: 'A step', goal: 'A goal', designMd: null, designState: 'published', golive: null };
const PINS = { 'evolve/runner/screen.ts': '1'.repeat(40) };
const buildRules = (pinned = false): Record<string, any> => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: BASE, missionFrom: 901, missionTo: 950, excludeCommitted: true, maxCandidates: 200 }, ...(pinned ? { poolSha256: SHA('c'), poolCount: 38, poolFileSha256: SHA('d') } : {}) },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: 'b'.repeat(40) } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
});
const rules1 = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: SHA('d'), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 }, calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
};
const state16 = (o: Record<string, unknown> = {}) => ({
  step: STEP, rules: { version: 2, rules: buildRules(true), sha256: SHA('e'), codePins: PINS, frozenAt: '2026-12-11T08:00:00.000Z' },
  requests: [{ id: 'q1', fn: 'plan', params: { phase: 'batchA', attempt: 2 }, requestedBy: 'u-owner', at: '2026-12-11T09:00:00.000Z', phase: 'batchA', attempt: 2 },
    { id: 'q2', fn: 'stop', params: {}, requestedBy: 'u-owner', at: '2026-12-11T09:05:00.000Z', phase: null, attempt: null }],
  claimed: [{ id: 'q3', fn: 'F2', claimedAt: '2026-12-11T08:30:00.000Z', phase: 'build', attempt: 1 }],
  ended: [901, 915],
  planRequests: [{ id: 'q3', fn: 'F2', phase: 'build', attempt: 1, state: 'claimed', reason: null, at: '2026-12-11T08:20:00.000Z' },
    { id: 'q4', fn: 'plan', phase: 'batchA', attempt: 1, state: 'refused', reason: 'the step ended', at: '2026-12-11T08:40:00.000Z' }],
  ...o,
});

test('step 16 wrappers: stepFile sends {number, fn, params} on stdin; the answer is an id or existed; a refusal comes back as { ok: false }', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-file': ok1({ ok: true, id: 'req-1' }) };
  const { fx, last } = cliWorld(answers);
  const q = { number: 916, fn: 'F2' as const, params: { phase: 'build', attempt: 1 } };
  assert.deepEqual(await fx.missions.stepFile(q), { ok: true, id: 'req-1', existed: false });
  assert.deepEqual(last(), { argv: ['step-file'], body: q });
  answers['step-file'] = ok1({ ok: true, existed: true });
  assert.deepEqual(await fx.missions.stepFile(q), { ok: true, id: null, existed: true });
  for (const error of ['no_such_step', 'step_closed', 'busy']) {
    answers['step-file'] = refused(error);
    assert.deepEqual(await fx.missions.stepFile(q), { ok: false, refusal: { error } });
  }
  for (const bad of [{ ok: true }, { ok: true, id: 5 }, { ok: true, id: '' }, { ok: true, id: 'a', existed: true }, { ok: true, existed: true, id: 'a' }, { ok: true, id: 'a', existed: false }]) {
    answers['step-file'] = ok1(bad);
    await assert.rejects(fx.missions.stepFile(q), /step-file/, JSON.stringify(bad));
  }
  answers['step-file'] = { code: 2, stdout: '{"error":"bad_input"}\n' };
  await assert.rejects(fx.missions.stepFile(q), /step-file/);
});

test('step 16 wrappers: stepPin sends {number, rules}; the answer is checked; the refusal words come back as { ok: false }', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-pin': ok1({ ok: true, version: 2, sha256: SHA('a'), previous: SHA('b') }) };
  const { fx, last } = cliWorld(answers);
  const rules = buildRules(true) as never;
  assert.deepEqual(await fx.missions.stepPin({ number: 916, rules }), { ok: true, version: 2, sha256: SHA('a'), previous: SHA('b') });
  assert.deepEqual(last(), { argv: ['step-pin'], body: { number: 916, rules } });
  for (const error of ['not_build', 'already_pinned', 'differs', 'rules_final', 'step_closed', 'no_such_step']) {
    answers['step-pin'] = refused(error);
    assert.deepEqual(await fx.missions.stepPin({ number: 916, rules }), { ok: false, refusal: { error } });
  }
  for (const bad of [{ ok: true, version: 1, sha256: SHA('a'), previous: SHA('b') }, { ok: true, version: 2, sha256: 'xyz', previous: SHA('b') }, { ok: true, version: 2, sha256: SHA('a'), previous: null },
    { ok: true, version: 2, sha256: SHA('a') }, { ok: true, version: '2', sha256: SHA('a'), previous: SHA('b') }]) {
    answers['step-pin'] = ok1(bad);
    await assert.rejects(fx.missions.stepPin({ number: 916, rules }), /step-pin/, JSON.stringify(bad));
  }
});

test('step 16 wrappers: stepState reads ended, planRequests, the phase and attempt of the requests, frozenAt and schema 2 rules (a pinned version too)', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-state': ok1(state16()) };
  const { fx, last } = cliWorld(answers);
  const s = await fx.missions.stepState();
  assert.deepEqual(last(), { argv: ['step-state'], body: null });
  assert.deepEqual(s.ended, [901, 915]);
  assert.deepEqual(s.planRequests.map((x) => [x.id, x.fn, x.phase, x.attempt, x.state, x.reason]), [['q3', 'F2', 'build', 1, 'claimed', null], ['q4', 'plan', 'batchA', 1, 'refused', 'the step ended']]);
  assert.deepEqual(s.requests.map((x) => [x.id, x.fn, x.phase, x.attempt]), [['q1', 'plan', 'batchA', 2], ['q2', 'stop', null, null]]); // plan and stop are request functions now
  assert.deepEqual(s.claimed, [{ id: 'q3', fn: 'F2', claimedAt: '2026-12-11T08:30:00.000Z', phase: 'build', attempt: 1 }]);
  assert.equal(s.rules?.frozenAt, '2026-12-11T08:00:00.000Z');
  assert.deepEqual(s.rules?.rules, buildRules(true), 'the runner-pinned version (the pinned form)');
  // a human-frozen build version has no pin; a reserve schema 2 version carries its two; schema 1 is read as before
  for (const rules of [buildRules(false), rules1]) {
    answers['step-state'] = ok1(state16({ rules: { version: 1, rules, sha256: SHA('e'), codePins: PINS, frozenAt: '2026-12-11T08:00:00.000Z' } }));
    assert.deepEqual((await fx.missions.stepState()).rules?.rules, rules);
  }
});

test('step 16 wrappers: a step 15-shaped step-state (no ended, planRequests, phase, attempt or frozenAt) reads with the defaults', async () => {
  const old = { step: STEP, rules: { version: 1, rules: rules1, sha256: SHA('e'), codePins: PINS },
    requests: [{ id: 'q1', fn: 'F3', params: { base: BASE, n: 16 }, requestedBy: 'u-1', at: '2026-12-10T10:00:00.000Z' }] };
  const answers: Record<string, { code: number; stdout: string }> = { 'step-state': ok1(old) };
  const { fx } = cliWorld(answers);
  assert.deepEqual(await fx.missions.stepState(), {
    step: STEP, rules: { version: 1, rules: rules1, sha256: SHA('e'), codePins: PINS, frozenAt: null },
    requests: [{ id: 'q1', fn: 'F3', params: { base: BASE, n: 16 }, requestedBy: 'u-1', at: '2026-12-10T10:00:00.000Z', phase: null, attempt: null }],
    claimed: [], ended: [], planRequests: [],
  });
  answers['step-state'] = ok1({ step: null, rules: null, requests: [] });
  assert.deepEqual(await fx.missions.stepState(), { step: null, rules: null, requests: [], claimed: [], ended: [], planRequests: [] });
  // no step governs, yet steps have ended: the numbers are still answered (the trial roots go)
  answers['step-state'] = ok1({ step: null, rules: null, requests: [], claimed: [], ended: [7, 8], planRequests: [] });
  assert.deepEqual((await fx.missions.stepState()).ended, [7, 8]);
});

test('step 16 wrappers: a bad step-state throws without a value', async () => {
  const answers: Record<string, { code: number; stdout: string }> = {};
  const { fx } = cliWorld(answers);
  const good = state16();
  const planReq = good.planRequests[0]!;
  const bads: unknown[] = [
    { ...good, ended: {} }, { ...good, ended: ['x'] }, { ...good, ended: [0] }, { ...good, ended: [10_000] }, { ...good, ended: [1.5] },
    { ...good, planRequests: {} }, { ...good, planRequests: [{ ...planReq, phase: 'later' }] }, { ...good, planRequests: [{ ...planReq, phase: null }] }, { ...good, planRequests: [{ ...planReq, attempt: 0 }] },
    { ...good, planRequests: [{ ...planReq, attempt: 4 }] }, { ...good, planRequests: [{ ...planReq, state: 'lost' }] }, { ...good, planRequests: [{ ...planReq, fn: 'F9' }] },
    { ...good, planRequests: [{ ...planReq, reason: 5 }] }, { ...good, planRequests: [{ ...planReq, at: 'noon' }] }, { ...good, planRequests: [{ ...planReq, reason: undefined }] },
    { ...good, requests: [{ ...good.requests[0], phase: 'batchA', attempt: null }] }, { ...good, requests: [{ ...good.requests[0], phase: 'x', attempt: 1 }] }, { ...good, requests: [{ ...good.requests[0], attempt: 9 }] },
    { ...good, claimed: [{ ...good.claimed[0], phase: 'build', attempt: 'one' }] },
    { ...good, rules: { ...good.rules, frozenAt: 'yesterday' } }, { ...good, rules: { ...good.rules, rules: { ...buildRules(true), schema: 3 } } },
    { ...good, rules: { ...good.rules, rules: { ...buildRules(true), plan: { kind: 'measure', phases: ['select', 'build'] } } } },
    { ...good, rules: { ...good.rules, rules: (() => { const r = buildRules(true); delete r.pool.poolFileSha256; return r; })() } }, // pins must be all or none
    { step: null, rules: null, requests: [], claimed: [], ended: [], planRequests: [planReq] },
  ];
  for (const b of bads) {
    answers['step-state'] = ok1(b);
    await assert.rejects(fx.missions.stepState(), /step-state/, JSON.stringify(b).slice(0, 80));
  }
});

test('step 16 wrappers: stepEvent answers existed for a plan mark that was written before; stepFreeze takes schema 2 rules; stepRequest names plan and stop', async () => {
  const answers: Record<string, { code: number; stdout: string }> = { 'step-event': ok1({ ok: true, number: 916, existed: true }) };
  const { fx, last } = cliWorld(answers);
  const ev = { number: 916, fn: 'plan' as const, actor: 'runner' as const, summary: { phase: 'batchA', attempt: 1, mark: 'start', waitingOn: 'runner' }, textMd: null };
  assert.deepEqual(await fx.missions.stepEvent(ev), { ok: true, existed: true });
  assert.deepEqual(last(), { argv: ['step-event'], body: ev });
  answers['step-event'] = ok1({ ok: true, number: 916 });
  assert.deepEqual(await fx.missions.stepEvent(ev), { ok: true }, 'a first write has no existed key');
  answers['step-freeze'] = ok1({ ok: true, version: 1, sha256: SHA('a'), previous: null });
  const rules = buildRules(false) as never;
  assert.deepEqual(await fx.missions.stepFreeze({ number: 916, rules, codePins: PINS }), { ok: true, version: 1, sha256: SHA('a'), previous: null });
  assert.deepEqual(last(), { argv: ['step-freeze'], body: { number: 916, rules: buildRules(false), codePins: PINS } });
  for (const fn of ['plan', 'stop']) {
    answers['step-request'] = ok1({ ok: true, id: 'q1', state: 'claimed', fn, params: {}, requestedBy: 'u-owner' });
    assert.equal((await fx.missions.stepRequest({ id: 'q1', state: 'claimed' }) as { fn: string }).fn, fn);
  }
  answers['step-request'] = ok1({ ok: true, id: 'q1', state: 'claimed', fn: 'F9', params: {}, requestedBy: 'u-owner' });
  await assert.rejects(fx.missions.stepRequest({ id: 'q1', state: 'claimed' }), /step-request/);
  // the 81-character rejection samples now fail on the length, not on the key (a string is allowed under `reason`)
  for (const summary of [{ reason: 'x'.repeat(81) }, { reason: 'x'.repeat(80) + 'y' }]) {
    await assert.rejects(fx.missions.stepEvent({ ...ev, summary: summary as never }), /summary is not valid/);
  }
  await fx.missions.stepEvent({ ...ev, summary: { reason: 'x'.repeat(80) } });
});
