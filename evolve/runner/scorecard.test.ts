// The scorecard sync (scorecard.ts): rows from the Guard's history, the runner status, the payload hash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { payloadHash, runnerStatus, scorecardRows } from './scorecard.ts';
import type { HistoryEntry } from './loop.ts';
import { HOST_LIMITS } from './limits.ts';
import { secretForms } from './gates.ts';

const SECRET = ['sk', 'ant', 'oat01', randomBytes(24).toString('base64url')].join('-');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const g = (sha: string, at: string, e: Record<string, unknown>) => ({ at, sha, ...e });

test('rows from Guard lines: tests from the checks detail "passed 4878 (baseline 4822)" → 4878; rollbackSeconds 130 from switch end → outcome; mission and origin from the runner deploy line', () => {
  const guard = [
    g(A, '2026-11-27T10:00:00.000Z', { step: 'checks', event: 'end', ok: true, detail: 'passed 4870 (baseline 4822)' }),
    g(A, '2026-11-27T10:00:01.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
    g(B, '2026-11-27T11:00:00.000Z', { step: 'checks', event: 'end', ok: true, detail: 'passed 4878 (baseline 4822)' }),
    g(B, '2026-11-27T11:05:00.000Z', { step: 'switch', event: 'end', ok: true }),
    g(B, '2026-11-27T11:07:10.000Z', { step: 'record', event: 'outcome', outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed: 3 bad polls' }),
  ];
  const runner: HistoryEntry[] = [
    { at: '2026-11-27T10:55:00.000Z', event: 'claim', mission: 'M-9', origin: 'idea' },
    { at: '2026-11-27T10:58:00.000Z', event: 'deploy', mission: 'M-9', attempt: 1, commit: B, origin: 'idea' },
  ];
  const rows = scorecardRows(guard, runner, [SECRET]);
  assert.deepEqual(rows, [
    { commit: A, at: '2026-11-27T10:00:01.000Z', outcome: 'live', testsPassed: 4870 },
    { commit: B, at: '2026-11-27T11:07:10.000Z', outcome: 'rolled_back', failedStep: 'watch', mission: 'M-9', origin: 'idea', testsPassed: 4878, rollbackSeconds: 130, reason: 'watch failed: 3 bad polls' },
  ]);
  for (const r of rows) for (const [k, v] of Object.entries(r)) assert.notEqual(v, null, `${k} is omitted, never null`);
});

test('origin from the claim line when the deploy line has none; the newest checks line before the outcome', () => {
  const guard = [
    g(A, '2026-11-27T10:00:00.000Z', { step: 'checks', event: 'end', ok: true, detail: 'passed 10 (baseline 9)' }),
    g(A, '2026-11-27T10:00:05.000Z', { step: 'record', event: 'outcome', outcome: 'rejected', failedStep: 'smoke', reason: 'smoke failed' }),
    g(A, '2026-11-27T10:10:00.000Z', { step: 'checks', event: 'end', ok: true, detail: 'passed 12 (baseline 9)' }),
    g(A, '2026-11-27T10:10:05.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
  ];
  const runner: HistoryEntry[] = [
    { at: '2026-11-27T09:59:00.000Z', event: 'claim', mission: 'M-3', origin: 'owner' },
    { at: '2026-11-27T09:59:30.000Z', event: 'deploy', mission: 'M-3', attempt: 1, commit: A },
  ];
  const rows = scorecardRows(guard, runner, [SECRET]);
  assert.deepEqual(rows.map((r) => [r.outcome, r.testsPassed, r.mission, r.origin]), [['rejected', 10, 'M-3', 'owner'], ['live', 12, 'M-3', 'owner']]);
  assert.equal(rows[0].rollbackSeconds, undefined, 'only for rolled_back');
});

test('F9: a 900-character unredacted reason is redacted and cut to 300; rows that would fail the CLI checks are dropped; the newest 500', () => {
  const long = `checks failed: ${SECRET} ${'x'.repeat(900)}`;
  const guard: unknown[] = [
    g(A, '2026-11-27T10:00:00.000Z', { step: 'record', event: 'outcome', outcome: 'rejected', failedStep: 'checks', reason: long }),
    g('abc', '2026-11-27T10:00:00.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
    g(A, 'not a time', { step: 'record', event: 'outcome', outcome: 'live' }),
    g(A, '0000-01-01T00:00:00.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
    g(A, '2026-11-27T10:00:00.000Z', { step: 'record', event: 'outcome', outcome: 'unclear' }),
    g(A, '2026-11-27T10:00:00.000Z', { step: 'watch', event: 'outcome', ok: false, failedStep: 'watch', reason: 'no outcome field' }),
    'a string', null, 42,
  ];
  const rows = scorecardRows(guard, [], [SECRET]);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].reason!.length <= 300);
  for (const f of secretForms(SECRET)) assert.ok(!rows[0].reason!.includes(f.slice(0, 12)));
  assert.match(rows[0].reason!, /\[redacted\]/);
  const many = Array.from({ length: 600 }, (_, i) => g(A, new Date(Date.parse('2026-11-01T00:00:00Z') + i * 60_000).toISOString(), { step: 'record', event: 'outcome', outcome: 'live' }));
  const r2 = scorecardRows(many, [], [SECRET]);
  assert.equal(r2.length, 500);
  assert.equal(r2.at(-1)!.at, (many.at(-1) as { at: string }).at, 'the newest 500');
});

test('runnerStatus: minutes, the redacted pause reason cut to 200, quota until, streak, day count, blocked areas', () => {
  const now = Date.parse('2026-11-27T12:00:00Z');
  const history: HistoryEntry[] = [
    { at: '2026-11-27T09:00:00.000Z', event: 'claim', mission: 'M-1' },
    { at: '2026-11-27T09:30:00.000Z', event: 'end', mission: 'M-1', outcome: 'rolled_back' },
  ];
  const churn = [
    { at: 'x', kind: 'rolled_back' as const, mission: 'M-1', commit: A, patchId: '', areas: ['web/src/a'] },
    { at: 'x', kind: 'reverted' as const, mission: 'M-2', commit: B, patchId: '', areas: ['web/src/a'] },
  ];
  const s = runnerStatus({ now, paused: `PAUSED: ${SECRET} ${'y'.repeat(400)}`, quotaUntil: now + 3_600_000, history, limits: HOST_LIMITS, churn, secrets: [SECRET] });
  assert.equal(s.at, '2026-11-27T12:00:00.000Z');
  assert.ok(s.paused!.length <= 200);
  assert.ok(!s.paused!.includes(SECRET.slice(0, 12)));
  assert.equal(s.quotaUntil, '2026-11-27T13:00:00.000Z');
  assert.equal(s.streak, 1);
  assert.equal(s.changesToday, 1);
  assert.deepEqual(s.limits, { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false });
  assert.deepEqual(s.blockedAreas, ['web/src/a']);
  assert.equal(s.lastIdeaAt, null);
  const free = runnerStatus({ now, paused: null, quotaUntil: null, history: [], limits: HOST_LIMITS, churn: [], secrets: [SECRET] });
  assert.equal(free.paused, null);
  assert.equal(free.quotaUntil, null);
});

test('payloadHash ignores runner.at only', () => {
  const st = runnerStatus({ now: Date.parse('2026-11-27T12:00:00Z'), paused: null, quotaUntil: null, history: [], limits: HOST_LIMITS, churn: [], secrets: [SECRET] });
  const p = { changes: [], runner: st };
  assert.equal(payloadHash(p), payloadHash({ changes: [], runner: { ...st, at: '2026-11-27T12:05:00.000Z' } }));
  assert.notEqual(payloadHash(p), payloadHash({ changes: [], runner: { ...st, paused: 'x' } }));
  assert.match(payloadHash(p), /^[0-9a-f]{64}$/);
});

test('m1 (S3-R12): the Guard outcomes of `once --inject-failure` commits (runner lines marked injected) are not scorecard rows', () => {
  const C = 'c'.repeat(40);
  const guard = [
    g(A, '2026-11-27T10:00:00.000Z', { step: 'switch', event: 'end', ok: true }),
    g(A, '2026-11-27T10:02:00.000Z', { step: 'record', event: 'outcome', outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed' }),
    g(C, '2026-11-27T10:30:00.000Z', { step: 'record', event: 'outcome', outcome: 'rolled_back', failedStep: 'watch', reason: 'watch failed' }),
    g(B, '2026-11-27T11:00:00.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
  ];
  const runner: HistoryEntry[] = [
    { at: '2026-11-27T09:59:00.000Z', event: 'claim', mission: 'M-5', origin: 'owner' },
    { at: '2026-11-27T09:59:30.000Z', event: 'deploy', mission: 'M-5', attempt: 1, commit: A, injected: true },
    { at: '2026-11-27T10:02:01.000Z', event: 'end', mission: 'M-5', attempt: 1, commit: A, outcome: 'rolled_back', injected: true },
    // an injected deploy whose deploy line was trimmed: its end (or unsettled) line still marks the commit
    { at: '2026-11-27T10:30:01.000Z', event: 'end', mission: 'M-6', attempt: 1, commit: C, outcome: 'rolled_back', injected: true },
    { at: '2026-11-27T10:58:00.000Z', event: 'deploy', mission: 'M-7', attempt: 1, commit: B, origin: 'owner' },
  ];
  assert.deepEqual(scorecardRows(guard, runner, [SECRET]).map((r) => [r.commit, r.outcome, r.mission]), [[B, 'live', 'M-7']]);
});

test('G1 (m12): the checks detail with the browser scripts (and an approved drop) still gives the passed count', () => {
  const details = [
    'passed 4956 (baseline 4956); browser scripts: api-auth-flow.mjs api-livestatus-loading.mjs h6-live-loading.mjs',
    'passed 4957 (baseline 4956); browser scripts: api-auth-flow.mjs; dropped (approved deletion): api-ledger-diff-retry.mjs',
  ];
  for (const [i, detail] of details.entries()) {
    const rows = scorecardRows([
      g(A, '2026-11-29T10:00:00.000Z', { step: 'checks', event: 'end', ok: true, detail }),
      g(A, '2026-11-29T10:00:01.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
    ], [], [SECRET]);
    assert.equal(rows[0].testsPassed, 4956 + i, detail);
  }
});

test('step 4 (P4): strategyVersion from the newest claim line of the mission before its deploy line, only when the CLI knows it', () => {
  const C = 'c'.repeat(40);
  const guard = [
    g(A, '2026-11-27T10:00:01.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
    g(B, '2026-11-27T11:00:01.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
    g(C, '2026-11-27T12:00:01.000Z', { step: 'record', event: 'outcome', outcome: 'live' }),
  ];
  const runner: HistoryEntry[] = [
    { at: '2026-11-27T09:55:00.000Z', event: 'claim', mission: 'M-1', origin: 'owner', strategyVersion: 2 },
    { at: '2026-11-27T09:58:00.000Z', event: 'deploy', mission: 'M-1', attempt: 1, commit: A },
    // claimed again later (a Retry) with v3: the earlier deploy keeps v2, the new one gets v3
    { at: '2026-11-27T10:55:00.000Z', event: 'claim', mission: 'M-1', origin: 'owner', strategyVersion: 3 },
    { at: '2026-11-27T10:58:00.000Z', event: 'deploy', mission: 'M-1', attempt: 1, commit: B },
    // a claim without a version (the seed text) never inherits an earlier one; a bad value is dropped
    { at: '2026-11-27T11:55:00.000Z', event: 'claim', mission: 'M-1', origin: 'owner' },
    { at: '2026-11-27T11:56:00.000Z', event: 'claim', mission: 'M-2', origin: 'owner', strategyVersion: -1 },
    { at: '2026-11-27T11:58:00.000Z', event: 'deploy', mission: 'M-1', attempt: 1, commit: C },
  ];
  const rows = scorecardRows(guard, runner, [SECRET], { strategyVersion: true });
  assert.deepEqual(rows.map((r) => r.strategyVersion), [2, 3, undefined]);
  assert.ok(!('strategyVersion' in rows[2]));
  // without the flag (an older mission CLI's strict sync would skip such rows): never carried
  assert.ok(scorecardRows(guard, runner, [SECRET]).every((r) => !('strategyVersion' in r)));
});
