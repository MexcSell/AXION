// The runner's limits (limits.ts): the DB settings can only tighten the host ceilings (C2); the quota pause-until (B8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, effectiveLimits, HOST_LIMITS, isQuotaError, QUOTA_PATTERNS, quotaUntil } from './limits.ts';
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
  assert.equal(effectiveLimits(db({ rollbacksToPause: 0 })).rollbacksToPause, 1, 'rollbacks floored at 1');
  assert.equal(effectiveLimits(db({ changesPerDay: -3 })).changesPerDay, 0, 'floored at 0');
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
