// Task 2 of step 6: the pure helpers of the journeys script (signature, resultLine, planRuns, stepsOf), the contract's markers in
// web/src, and the proof that the result line parses with the Guard's one parser (journeysFromStdout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractMarkers, JOURNEYS_RESULT_MARK, MEASURE_BOUNDS, parseContract, roundOrder } from '../guard/measure-types.ts';
import type { JourneyRun } from '../guard/measure-types.ts';
import { journeysFromStdout } from '../guard/measure.ts';
// @ts-expect-error the script is plain JavaScript (it runs in the browsers image without a build)
import { planRuns, resultLine, signature, stepsOf } from './journeys.mjs';

const CONTRACT_PATH = new URL('./journey-contract.json', import.meta.url);
const contract = () => parseContract(readFileSync(CONTRACT_PATH, 'utf8'));

test('signature strips numbers, ids, query strings', () => {
  assert.equal(signature('GET http://10.0.3.7:4190/api/v1/missions?limit=50&x=abc failed with 500'), 'GET http://#.#.#.#:#/api/v#/missions failed with #');
  assert.equal(signature('Mission M-1234 not found'), 'Mission M-# not found');
  assert.equal(signature('id 3f2b8a9c-1d4e-4b6a-9c0d-7e8f9a0b1c2d and deadbeefcafe1234 gone'), 'id <id> and <id> gone');
  assert.equal(signature('Unexpected token "abc 12" in \'x y\' and `z`'), 'Unexpected token <str> in <str> and <str>');
  assert.equal(signature('line one\n\tline two\u0000 \u001b[31mred'), 'line one line two [#mred');
  // the same failure on two copies reads the same
  assert.equal(signature('Failed to load http://10.0.3.7:4190/a?b=1 (404)'), signature('Failed to load http://10.0.4.9:4190/a?b=2 (404)'));
  assert.equal(signature('x'.repeat(500)).length, MEASURE_BOUNDS.signature);
  assert.equal(signature(undefined), '');
  assert.equal(signature(null), '');
});

test('the plan gives one fresh context per round and side', () => {
  assert.deepEqual(planRuns(roundOrder()), [
    { round: 1, side: 'base' }, { round: 1, side: 'cand' }, { round: 2, side: 'cand' }, { round: 2, side: 'base' }, { round: 3, side: 'base' }, { round: 3, side: 'cand' },
  ]);
  assert.deepEqual(planRuns([['cand']]), [{ round: 1, side: 'cand' }]);
  for (const bad of [[], 'x', [['base', 'base']], [['other']], [[]], [['base'], 3], Array.from({ length: 11 }, () => ['base'])]) {
    assert.throws(() => planRuns(bad as never), /plan/, JSON.stringify(bad));
  }
});

test('stepsOf walks ready, open, then, post, sent in that order', () => {
  assert.deepEqual(stepsOf({ name: 'a', route: '/a', ready: 'a-ready' }), [{ wait: 'a-ready' }]);
  assert.deepEqual(stepsOf({ name: 'a', route: '/a', ready: 'a-ready', open: 'a-row', then: 'a-open' }), [{ wait: 'a-ready' }, { click: 'a-row' }, { wait: 'a-open' }]);
  assert.deepEqual(stepsOf({ name: 'c', route: '/c', ready: 'c-launch', open: 'c-launch', then: 'c-ready', post: true, sent: 'c-sent' }),
    [{ wait: 'c-launch' }, { click: 'c-launch' }, { wait: 'c-ready' }, { post: 'c-ready' }, { sent: 'c-sent' }]);
  assert.deepEqual(stepsOf({ name: 'p', route: '/p', ready: 'p-ready', post: true, sent: 'p-sent' }), [{ wait: 'p-ready' }, { post: 'p-ready' }, { sent: 'p-sent' }]);
  // inputs (the sign-in form): wait for the first, fill the first two, click the last, then the ready marker
  assert.deepEqual(stepsOf({ name: 'sign-in', route: '/o', ready: 'o-ready', inputs: ['si-name', 'si-pass', 'si-go'] }),
    [{ form: ['si-name', 'si-pass', 'si-go'] }, { wait: 'o-ready' }]);
  // a post without a sent marker has nothing to wait for; the journey ends with the post's own marker
  assert.deepEqual(stepsOf({ name: 'q', route: '/q', ready: 'q-ready', post: true }), [{ wait: 'q-ready' }, { post: 'q-ready' }]);
});

const run = (o: Partial<JourneyRun> = {}): JourneyRun => ({ round: 1, side: 'base', journey: 'overview', ok: true, readyMs: 120, failedRequests: 0, consoleErrors: [], ...o });

test('resultLine is the last line and parses with the Guard\'s parser', () => {
  const c = contract();
  const names = c.journeys.map((j) => j.name);
  const plan = roundOrder();
  const runs: JourneyRun[] = plan.flatMap((sides, i) => sides.flatMap((side) => names.map((journey, k) => run({ round: i + 1, side, journey, readyMs: 100 + k, consoleErrors: k % 2 ? ['x'] : [] }))));
  const line = resultLine(runs);
  assert.ok(line.startsWith(JOURNEYS_RESULT_MARK));
  assert.ok(!line.includes('\n'));
  const stdout = `Chromium noise\nsome log line\n${line}\n`;
  const parsed = journeysFromStdout(stdout, { plan, journeys: names, secrets: [] });
  assert.equal(parsed.length, plan.flat().length * names.length);
  assert.deepEqual(parsed.find((r) => r.round === 2 && r.side === 'cand' && r.journey === names[1]), run({ round: 2, side: 'cand', journey: names[1], readyMs: 101, consoleErrors: ['x'] }));
});

test('resultLine keeps exactly the JourneyRun keys, whole numbers and bounded errors', () => {
  const messy = { ...run(), extra: 1, readyMs: 12.7, failedRequests: 3.2, consoleErrors: Array.from({ length: 30 }, (_, i) => `e${i}${'y'.repeat(400)}`) };
  const out = JSON.parse(resultLine([messy as never]).slice(JOURNEYS_RESULT_MARK.length));
  assert.deepEqual(Object.keys(out), ['v', 'runs']);
  assert.deepEqual(Object.keys(out.runs[0]), ['round', 'side', 'journey', 'ok', 'readyMs', 'failedRequests', 'consoleErrors']);
  assert.equal(out.runs[0].readyMs, 13);
  assert.equal(out.runs[0].failedRequests, 3);
  assert.equal(out.runs[0].consoleErrors.length, MEASURE_BOUNDS.signaturesPerRun);
  assert.ok(out.runs[0].consoleErrors.every((e: string) => e.length <= MEASURE_BOUNDS.signature));
  // a failed journey carries no time
  assert.equal(JSON.parse(resultLine([run({ ok: false, readyMs: null })]).slice(JOURNEYS_RESULT_MARK.length)).runs[0].readyMs, null);
});

test('the installed contract is what the script and the Guard both read', () => {
  const c = contract();
  assert.deepEqual(c.journeys.map((j) => j.name), ['sign-in', 'overview', 'missions', 'agents', 'evolution', 'settings', 'gm-chat']);
  for (const j of c.journeys) assert.ok(!j.route.includes('//') && /^\/[A-Za-z0-9/_?&=.-]*$/.test(j.route), j.route);
  assert.equal(c.journeys.find((j) => j.name === 'gm-chat')?.post, true);
  // the sign-in journey reaches its form by markers, never by labels (T2-C2)
  assert.deepEqual(c.journeys.find((j) => j.name === 'sign-in')?.inputs, ['signin-name', 'signin-password', 'signin-submit']);
  assert.ok(!/getByLabel|getByRole|getByText|getByPlaceholder/.test(readFileSync(new URL('./journeys.mjs', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '')), 'journeys.mjs must not find elements by label, role or text');
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

test('every contract marker exists in web/src', () => {
  const root = fileURLToPath(new URL('../../web/src', import.meta.url));
  const text = sources(root).map((p) => readFileSync(p, 'utf8')).join('\n');
  for (const marker of contractMarkers(contract())) {
    assert.ok(new RegExp(`data-journey=(\\{[^}]*['"\`]${marker}['"\`]|["']${marker}["'])`).test(text), `data-journey="${marker}" is missing in web/src`);
  }
});
