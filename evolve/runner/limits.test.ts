// The runner's limits (limits.ts): the DB settings can only tighten the host ceilings (C2); the quota pause-until (B8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BENCH_WEEKLY_DEFAULT_MIN, ConfigError, effectiveLimits, HANG_GUARD_MS, HOST_LIMITS, isQuotaError, limitNum, limitText, QUOTA_PATTERNS, quotaUntil, underLimit, weeklyBudgetMin } from './limits.ts';
import { POPULATION } from './population.ts';
import type { DbSettings } from './limits.ts';
import { CAPS, CEILINGS, QUOTA } from './config.ts';

const db = (o: Partial<DbSettings> = {}): DbSettings => ({
  changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true, paused: false,
  pauseReason: null, updatedAt: '2026-11-27T10:00:00.000Z', updatedBy: 'u-1', selfImproveEnabled: false, benchCyclesPerDay: 1, lastRollbackAt: null, ...o,
});

test('CAPS derive from CEILINGS (single source); QUOTA values', () => {
  assert.equal(CAPS.changesPerDay, CEILINGS.changesPerDay);
  assert.equal(CAPS.engineerMs, CEILINGS.engineerMinutes * 60_000);
  assert.equal(CAPS.rollbacksToPause, CEILINGS.rollbacksToPause);
  assert.deepEqual(QUOTA, { defaultMs: 60 * 60_000, minMs: 5 * 60_000, maxMs: 6 * 60 * 60_000, maxRequeues: 3 });
  assert.deepEqual(HOST_LIMITS, { changesPerDay: 48, wallMs: 45 * 60_000, engineerMs: 30 * 60_000, rollbacksToPause: 2, ideasEnabled: false });
});

test('effectiveLimits: DB 60/day → 48; DB 5 → 5; rollbacks 3 → 2; null → HOST_LIMITS with ideas off; "12" (string) → ConfigError', () => {
  assert.equal(effectiveLimits(db({ changesPerDay: 60 })).changesPerDay, 48);
  assert.equal(effectiveLimits(db({ changesPerDay: 5 })).changesPerDay, 5);
  assert.equal(effectiveLimits(db({ rollbacksToPause: 3 })).rollbacksToPause, 2);
  assert.equal(effectiveLimits(db({ rollbacksToPause: 1 })).rollbacksToPause, 1);
  assert.deepEqual(effectiveLimits(db({ wallMinutes: 20, engineerMinutes: 60, ideasEnabled: true })),
    { changesPerDay: 12, wallMs: 20 * 60_000, engineerMs: 30 * 60_000, rollbacksToPause: 2, ideasEnabled: true });
  assert.deepEqual(effectiveLimits(null), HOST_LIMITS);
  assert.equal(effectiveLimits(null).ideasEnabled, false);
  assert.throws(() => effectiveLimits(db({ changesPerDay: '12' as unknown as number })), ConfigError);
  assert.throws(() => effectiveLimits(db({ wallMinutes: 1.5 })), ConfigError);
  assert.throws(() => effectiveLimits(db({ engineerMinutes: Number.NaN })), ConfigError);
  assert.throws(() => effectiveLimits(db({ ideasEnabled: 'yes' as unknown as boolean })), ConfigError);
  assert.throws(() => effectiveLimits([] as unknown as DbSettings), ConfigError);
  assert.throws(() => effectiveLimits('x' as unknown as DbSettings), ConfigError);
});

test('step 9 (S9-R1, S9-R4): a stored 0 → null (no limit, the ceiling included), each of the four; a negative number → ConfigError; absent → ConfigError', () => {
  assert.deepEqual(effectiveLimits(db({ changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0 })),
    { changesPerDay: null, wallMs: null, engineerMs: null, rollbacksToPause: null, ideasEnabled: true });
  assert.equal(effectiveLimits(db({ changesPerDay: 0 })).changesPerDay, null);
  assert.equal(effectiveLimits(db({ wallMinutes: 0 })).wallMs, null);
  assert.equal(effectiveLimits(db({ engineerMinutes: 0 })).engineerMs, null);
  assert.equal(effectiveLimits(db({ rollbacksToPause: 0 })).rollbacksToPause, null, 'no longer floored at 1');
  // one item at 0 leaves the others as they were
  assert.deepEqual(effectiveLimits(db({ rollbacksToPause: 0 })), { changesPerDay: 12, wallMs: 45 * 60_000, engineerMs: 30 * 60_000, rollbacksToPause: null, ideasEnabled: true });
  for (const k of ['changesPerDay', 'wallMinutes', 'engineerMinutes', 'rollbacksToPause'] as const) {
    assert.throws(() => effectiveLimits(db({ [k]: -1 })), ConfigError, `${k} -1`);
    assert.throws(() => effectiveLimits(db({ [k]: -3 })), ConfigError, `${k} -3`);
    // absent (S9-R3): never 0, never no limit
    const { [k]: _gone, ...rest } = db();
    assert.throws(() => effectiveLimits(rest as DbSettings), ConfigError, `${k} absent`);
    assert.throws(() => effectiveLimits(db({ [k]: null as unknown as number })), ConfigError, `${k} null`);
  }
  // never Infinity: a no-limit value survives JSON as null, and HOST_LIMITS stays numeric
  assert.ok(Object.values(HOST_LIMITS).every((v) => v !== null));
});

test('step 9: underLimit, limitText, limitNum; HANG_GUARD_MS is 4 h and safe for setTimeout', () => {
  assert.equal(underLimit(0, null), true);
  assert.equal(underLimit(1_000_000, null), true);
  assert.equal(underLimit(3, 4), true);
  assert.equal(underLimit(4, 4), false);
  assert.equal(underLimit(0, 0), false, 'a numeric 0 limit (never produced by effectiveLimits) is a full cap, not no limit');
  assert.equal(limitText(null, 'min'), 'no limit');
  assert.equal(limitText(45, 'min'), '45 min');
  assert.equal(limitText(2, ''), '2');
  assert.equal(limitNum(null), 0);
  assert.equal(limitNum(48), 48);
  assert.equal(HANG_GUARD_MS, 4 * 60 * 60_000);
  assert.ok(HANG_GUARD_MS < 2 ** 31 - 1);
});

test('step 9 (S9-R3, S9-R6): weeklyBudgetMin: absent → 240 (a step 8 image after a Guard rollback); 0 → null; a value as stored; wrong type or negative → ConfigError', () => {
  assert.equal(BENCH_WEEKLY_DEFAULT_MIN, 240);
  assert.equal(BENCH_WEEKLY_DEFAULT_MIN, POPULATION.weeklyEngineerMin, 'the default is the step 8 host value');
  assert.equal(weeklyBudgetMin(db()), 240, 'absent: the step 8 config answer has no benchWeeklyMinutes');
  assert.equal(weeklyBudgetMin(null), 240, 'no settings row');
  assert.equal(weeklyBudgetMin(db({ benchWeeklyMinutes: 0 })), null);
  assert.equal(weeklyBudgetMin(db({ benchWeeklyMinutes: 600 })), 600);
  assert.equal(weeklyBudgetMin(db({ benchWeeklyMinutes: 10080 })), 10080);
  for (const bad of [null, '0', '240', -1, 0.5, Number.NaN, true, {}]) {
    assert.throws(() => weeklyBudgetMin(db({ benchWeeklyMinutes: bad as unknown as number })), ConfigError, JSON.stringify(bad));
  }
});

test('quotaUntil: "usage limit reached|<now+2h>" → that time; no epoch → now+60 min; epoch in 1 min → now+5 min; epoch in 2 days → now+6 h', () => {
  const now = Date.parse('2026-11-27T10:00:00Z');
  const sec = (ms: number) => Math.floor(ms / 1000);
  assert.equal(quotaUntil(`Claude AI usage limit reached|${sec(now + 2 * 3_600_000)}`, now), now + 2 * 3_600_000);
  assert.equal(quotaUntil('Claude AI usage limit reached', now), now + 60 * 60_000);
  assert.equal(quotaUntil(`usage limit reached|${sec(now + 60_000)}`, now), now + 5 * 60_000);
  assert.equal(quotaUntil(`usage limit reached|${sec(now + 2 * 86_400_000)}`, now), now + 6 * 3_600_000);
  assert.equal(quotaUntil(`usage limit reached|${sec(now - 3_600_000)}`, now), now + 5 * 60_000, 'an epoch in the past → the minimum');
});

test('isQuotaError on each pattern; false on "the reviewer limited the scope"', () => {
  const hits = ['Claude AI usage limit reached|1764240000', 'Your 5-hour limit reached, resets 3pm', 'weekly limit reached', "You've hit your usage limit",
    'You’ve hit your limit', 'API Error: rate_limit_error', 'rate-limited by the server', 'ratelimited', 'HTTP 429', 'quota exceeded for this org',
    'Quota exhausted', 'Too Many Requests',
    // the real Claude CLI 2.1.325 messages
    'Usage limit reached · resets 3pm', "You've hit your 5-hour limit · resets 3pm", "You've hit your weekly limit · resets Mon 9am",
    "You've hit your monthly spend limit. See Usage in Settings", 'You’ve hit your monthly limit — raise it below to continue',
    "You've hit your team's shared budget. /model to switch models.", "You've hit your channel's monthly spend limit.",
    "You're out of usage credits. /model to switch models.", 'Your org is out of usage · add funds to continue',
    'spend limit reached', 'Spend limit reached · resets Dec 1', 'credit balance too low'];
  for (const h of hits) assert.equal(isQuotaError(h), true, h);
  assert.equal(QUOTA_PATTERNS.length, 11);
  for (const re of QUOTA_PATTERNS) assert.ok(hits.some((h) => re.test(h)), `pattern ${re} has a positive case`);
  for (const no of ['the reviewer limited the scope', 'a limit of 4290 rows', 'limit reached the end of the list',
    'Context limit reached', 'Subagent nesting limit reached', 'account device limit reached', '']) {
    assert.equal(isQuotaError(no), false, no);
  }
});
