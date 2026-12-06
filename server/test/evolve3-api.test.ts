import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp, type Browser } from './helpers.ts';
import { tx } from '../src/db.ts';
import { upsertChanges, revertRequests, recordRevert, hasSettingsRow, type ChangeRow } from '../src/evolve-loop/store.ts';
import { EVOLVE_LIMITS, EVOLVE_BENCH_WEEKLY } from '../../shared/contracts/src/index.ts';
import { CEILINGS } from '../../evolve/runner/config.ts';

// Evolution step 3, task 1: the admin API /evolve/* (Settings › Evolution, the scorecard, thumbs) over migration 0066.
let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
let n = 0;
const key = () => ({ 'idempotency-key': 'evo3-' + Date.now() + '-' + n++ });
const TENANT = 't-1';
const sha = (c: string) => c.repeat(40);
/** midday UTC, k days ago: never near a day edge or the 7-day edge */
const middayAgo = (k: number) => { const d = new Date(); d.setUTCHours(12, 0, 0, 0); d.setUTCDate(d.getUTCDate() - k); return d.toISOString(); };
const dayOf = (iso: string) => iso.slice(0, 10);

async function setup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  const A = await withAdmin(t.app);
  const mina = await A.member('Mina');
  return { A, mina: mina.b, minaId: mina.id };
}

/** an improve mission of this admin browser, then given an evolve state (as the runner's CLI would write it) */
async function improveMission(b: Browser, evolve: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  const id = (await b.req('POST', '/missions', { text: 'Make the missions list denser.', files: [], shared: false, improve: true }, key())).body.mission.id as string;
  const p = { ...(evolve ? { evolve: { attempt: 1, updatedAt: new Date().toISOString(), ...evolve } } : {}), ...extra };
  await t.pool.query(`update missions set presentation = presentation || $2::jsonb where id = $1`, [id, JSON.stringify(p)]);
  return id;
}
const seed = (rows: ChangeRow[]) => tx(t.pool, (c) => upsertChanges(c, TENANT, rows));

describe('/evolve/settings', () => {
  it('GET settings without a row: the defaults and ideas off', async () => {
    const { A } = await setup();
    const r = await A.admin.req('GET', '/evolve/settings');
    expect(r.status).toBe(200);
    expect(r.body.settings).toMatchObject({ changesPerDay: 48, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false });
    expect(r.body.settings).toMatchObject({ benchCyclesPerDay: 1, benchWeeklyMinutes: 240 }); // step 9: the weekly bench budget defaults to 240
    expect(r.body.settings).toMatchObject({ pauseReason: null, updatedAt: null, updatedBy: null });
    expect(r.body.limits).toEqual(EVOLVE_LIMITS);
    expect(r.body.runner).toBeNull();
    expect(await hasSettingsRow(t.pool, TENANT)).toBe(false);
  });

  it('PUT settings out of range → 400', async () => {
    const { A } = await setup();
    // step 9 (S9-R1): 0 is now valid (no limit), but a value between 0 and the old minimum is not; benchCyclesPerDay goes to 20, benchWeeklyMinutes is 0 or EVOLVE_BENCH_WEEKLY.min..max (120..10080 since step 14, S14-R7)
    for (const body of [{ changesPerDay: 49 }, { changesPerDay: -1 }, { wallMinutes: 46 }, { wallMinutes: 5 }, { wallMinutes: 9 }, { rollbacksToPause: 3 }, { rollbacksToPause: -1 }, { engineerMinutes: 4 }, { engineerMinutes: 31 }, { engineerMinutes: -1 },
      { benchCyclesPerDay: 21 }, { benchCyclesPerDay: -1 }, { benchCyclesPerDay: 1.5 }, { benchWeeklyMinutes: 59 }, { benchWeeklyMinutes: 60 }, { benchWeeklyMinutes: EVOLVE_BENCH_WEEKLY.min - 1 }, { benchWeeklyMinutes: 1 }, { benchWeeklyMinutes: 10081 }, { benchWeeklyMinutes: -60 }, { benchWeeklyMinutes: 90.5 }, { benchWeeklyMinutes: '240' },
      { changesPerDay: 2.5 }, { ideasEnabled: 'yes' }, { paused: true }, { nope: 1 }, {}]) { // {} changes nothing: refused, so no settings row and no empty audit row appear
      const r = await A.admin.req('PUT', '/evolve/settings', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.code).toBe('VALIDATION');
    }
    expect(await hasSettingsRow(t.pool, TENANT)).toBe(false);
  });

  it('PUT settings: 0 = no limit for each of the six numbers, 20 cycles, the range edges (S9-R1)', async () => {
    const { A } = await setup();
    const zero = await A.admin.req('PUT', '/evolve/settings', { changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 });
    expect(zero.status).toBe(200);
    expect(zero.body.settings).toMatchObject({ changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 });
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings).toMatchObject({ changesPerDay: 0, benchWeeklyMinutes: 0 }); // 0 is stored, not read back as a default
    const edges = await A.admin.req('PUT', '/evolve/settings', { changesPerDay: 1, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1, benchCyclesPerDay: 20, benchWeeklyMinutes: EVOLVE_BENCH_WEEKLY.min });
    expect(edges.status).toBe(200);
    expect(edges.body.settings).toMatchObject({ changesPerDay: 1, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1, benchCyclesPerDay: 20, benchWeeklyMinutes: EVOLVE_BENCH_WEEKLY.min });
    const top = await A.admin.req('PUT', '/evolve/settings', { changesPerDay: 48, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, benchWeeklyMinutes: 10080 });
    expect(top.status).toBe(200);
    expect(top.body.settings).toMatchObject({ changesPerDay: 48, benchWeeklyMinutes: 10080 });
  });

  it('PUT settings partial → only those fields change, audit row evolve.settings', async () => {
    const { A } = await setup();
    const a = await A.admin.req('PUT', '/evolve/settings', { wallMinutes: 20 });
    expect(a.status).toBe(200);
    expect(a.body.settings).toMatchObject({ changesPerDay: 48, wallMinutes: 20, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, updatedBy: A.adminId });
    expect(typeof a.body.settings.updatedAt).toBe('string');
    const b = await A.admin.req('PUT', '/evolve/settings', { ideasEnabled: true, rollbacksToPause: 1 });
    expect(b.body.settings).toMatchObject({ changesPerDay: 48, wallMinutes: 20, engineerMinutes: 30, rollbacksToPause: 1, ideasEnabled: true, paused: false });
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings).toEqual(b.body.settings);
    const audits = (await t.pool.query(`select actor, detail from audit_events where action = 'evolve.settings' order by id`)).rows;
    expect(audits.map((x) => x.detail)).toEqual([{ wallMinutes: 20 }, { ideasEnabled: true, rollbacksToPause: 1 }]);
    expect(audits.every((x) => x.actor === A.adminId)).toBe(true);
  });

  it('pause needs a reason', async () => {
    const { A } = await setup();
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true })).status).toBe(400);
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true, reason: '   ' })).status).toBe(400);
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true, reason: 'x'.repeat(201) })).status).toBe(400);
    expect((await A.admin.req('POST', '/evolve/pause', { paused: false, reason: 'not allowed here' })).status).toBe(400);
    expect(await hasSettingsRow(t.pool, TENANT)).toBe(false);
    const on = await A.admin.req('POST', '/evolve/pause', { paused: true, reason: 'checking' });
    expect(on.status).toBe(200);
    expect(on.body.settings).toMatchObject({ paused: true, pauseReason: 'checking', updatedBy: A.adminId, changesPerDay: 48 });
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true, reason: 'y'.repeat(200) })).body.settings.pauseReason).toBe('y'.repeat(200));
    const off = await A.admin.req('POST', '/evolve/pause', { paused: false });
    expect(off.body.settings).toMatchObject({ paused: false, pauseReason: null });
    const actions = (await t.pool.query(`select action, detail from audit_events where action like 'evolve.%' order by id`)).rows;
    expect(actions.map((x) => x.action)).toEqual(['evolve.pause', 'evolve.pause', 'evolve.resume']);
    expect(actions[0].detail).toEqual({ reason: 'checking' });
  });
});

describe('/evolve/scorecard', () => {
  it("the scorecard change row carries the owner's name", async () => {
    const { A } = await setup();
    const bea = await A.member('Bea');
    expect((await A.admin.req('PATCH', `/users/${bea.id}`, { role: 'admin' })).status).toBe(200);
    const own = await improveMission(bea.b, { state: 'live', commit: sha('a') });
    const idea = await improveMission(A.admin, { state: 'live', commit: sha('b') }, { origin: 'idea' });
    await seed([{ commit: sha('a'), at: middayAgo(1), outcome: 'live', mission: own }, { commit: sha('b'), at: middayAgo(0), outcome: 'live', mission: idea, origin: 'idea' },
      { commit: sha('c'), at: middayAgo(2), outcome: 'rejected', failedStep: 'checks' }]);
    const r = await A.admin.req('GET', '/evolve/scorecard');
    expect(r.status).toBe(200);
    const by = (c: string) => r.body.changes.find((x: { commit: string }) => x.commit === c);
    expect(by(sha('a'))).toMatchObject({ mission: own, owner: 'Bea', origin: 'owner', title: expect.any(String), outcome: 'live', canVote: true, thumb: null, revert: null });
    expect(by(sha('b'))).toMatchObject({ mission: idea, owner: 'Luca', origin: 'idea', canVote: true });
    expect(by(sha('c'))).toMatchObject({ mission: null, owner: null, title: null, origin: null, failedStep: 'checks', canVote: false });
    expect(r.body.changes.map((x: { commit: string }) => x.commit)).toEqual([sha('b'), sha('a'), sha('c')]); // newest first
  });

  it('member → 403 on all five routes', async () => {
    const { A, mina } = await setup();
    const id = await improveMission(A.admin, { state: 'live', commit: sha('d') });
    for (const [m, u, b] of [['GET', '/evolve/settings'], ['PUT', '/evolve/settings', { wallMinutes: 20 }], ['POST', '/evolve/pause', { paused: true, reason: 'x' }],
      ['GET', '/evolve/scorecard'], ['PUT', `/evolve/changes/${id}/thumb`, { vote: 'down' }]] as [string, string, unknown?][]) {
      const r = await mina.req(m, u, b);
      expect(r.status, `${m} ${u}`).toBe(403);
      expect(r.body.code).toBe('FORBIDDEN');
    }
    expect(await hasSettingsRow(t.pool, TENANT)).toBe(false);
    expect((await t.pool.query('select count(*)::int as n from evolve_thumbs')).rows[0].n).toBe(0);
  });

  it('scorecard: perDay buckets by UTC day; median/max rollback seconds; liveRate7d = live/(live+rolled_back+rejected)', async () => {
    const { A } = await setup();
    await seed([
      { commit: sha('1'), at: middayAgo(1), outcome: 'live', testsPassed: 4878 },
      { commit: sha('2'), at: middayAgo(1), outcome: 'live', testsPassed: 4880 },
      { commit: sha('3'), at: middayAgo(2), outcome: 'live' },
      { commit: sha('4'), at: middayAgo(2), outcome: 'rolled_back', failedStep: 'watch', rollbackSeconds: 130, reason: 'health check failed' },
      { commit: sha('5'), at: middayAgo(3), outcome: 'rejected', failedStep: 'checks' },
      { commit: sha('6'), at: middayAgo(3), outcome: 'needs_owner' },
      { commit: sha('7'), at: middayAgo(10), outcome: 'rolled_back', rollbackSeconds: 70 },
      { commit: sha('8'), at: middayAgo(20), outcome: 'live' },
    ]);
    const r7 = (await A.admin.req('GET', '/evolve/scorecard?days=7')).body;
    expect(r7.days).toBe(7);
    expect(r7.liveRate7d).toBe(0.6);
    expect(r7.rollback).toEqual({ count: 1, medianS: 130, maxS: 130 });
    expect(r7.perDay).toHaveLength(7);
    const d = (k: number) => r7.perDay.find((x: { day: string }) => x.day === dayOf(middayAgo(k)));
    expect(d(1)).toEqual({ day: dayOf(middayAgo(1)), live: 2, rolledBack: 0, rejected: 0, needsOwner: 0 });
    expect(d(2)).toEqual({ day: dayOf(middayAgo(2)), live: 1, rolledBack: 1, rejected: 0, needsOwner: 0 });
    expect(d(3)).toEqual({ day: dayOf(middayAgo(3)), live: 0, rolledBack: 0, rejected: 1, needsOwner: 1 });
    expect(r7.perDay.map((x: { day: string }) => x.day)).toEqual([...r7.perDay.map((x: { day: string }) => x.day)].sort()); // oldest first
    expect(r7.perDay[6].day).toBe(new Date().toISOString().slice(0, 10)); // ends today (UTC)
    expect(r7.tests).toEqual([{ at: middayAgo(1), passed: 4878 }, { at: middayAgo(1), passed: 4880 }].map((x) => ({ ...x, at: expect.any(String) })));
    expect(r7.tests.map((x: { passed: number }) => x.passed)).toEqual([4878, 4880]);
    const r14 = (await A.admin.req('GET', '/evolve/scorecard')).body;
    expect(r14.days).toBe(14);
    expect(r14.perDay).toHaveLength(14);
    expect(r14.rollback).toEqual({ count: 2, medianS: 100, maxS: 130 });
    expect(r14.liveRate7d).toBe(0.6); // always the last 7 days
    expect(r14.changes).toHaveLength(8);
    expect(r14.changes[0].commit).toBe(sha('1')); // newest first; the 20-day-old row is still listed (the newest 20, not windowed)
    expect(r14.thumbs).toEqual({ up: 0, down: 0 });
    for (const q of ['?days=0', '?days=31', '?days=x', '?days=1.5']) expect((await A.admin.req('GET', '/evolve/scorecard' + q)).status, q).toBe(400);
    // nothing in the last 7 days: no rate (not 0)
    await t.pool.query('delete from evolve_changes');
    const empty = (await A.admin.req('GET', '/evolve/scorecard')).body;
    expect(empty).toMatchObject({ liveRate7d: null, rollback: { count: 0, medianS: null, maxS: null }, tests: [], changes: [], runner: null });
  });

  it('upsertChanges keeps a known mission and origin when a later sync of the same row has none', async () => {
    const { A } = await setup();
    const id = await improveMission(A.admin, { state: 'rolled_back', commit: sha('e') });
    const at = middayAgo(1);
    await seed([{ commit: sha('e'), at, outcome: 'rolled_back', mission: id, origin: 'owner', rollbackSeconds: 90 }]);
    await seed([{ commit: sha('e'), at, outcome: 'rolled_back', rollbackSeconds: 95 }]);
    const rows = (await t.pool.query('select mission_id, origin, rollback_seconds from evolve_changes')).rows;
    expect(rows).toEqual([{ mission_id: id, origin: 'owner', rollback_seconds: 95 }]);
  });
});

describe('/evolve/changes/:id/thumb', () => {
  it('thumb: only on a live improve mission that is not a revert', async () => {
    const { A, mina, minaId } = await setup();
    const member = (await mina.req('POST', '/missions', { text: 'Research our three main competitors.', files: [], shared: true }, key())).body.mission.id as string;
    const failed = await improveMission(A.admin, { state: 'failed', commit: sha('f') });
    const revert = await improveMission(A.admin, { state: 'live', commit: sha('9') }, { origin: 'revert', revertOf: { mission: 'M-1', commit: sha('0') } });
    const live = await improveMission(A.admin, { state: 'live', commit: sha('a') });
    const vote = (id: string, v: unknown) => A.admin.req('PUT', `/evolve/changes/${id}/thumb`, { vote: v });
    expect((await vote(member, 'down')).status).toBe(404);
    expect((await vote('M-999999', 'down')).status).toBe(404);
    const f = await vote(failed, 'down');
    expect(f.status).toBe(409);
    expect(f.body.code).toBe('NOT_LIVE');
    expect((await vote(revert, 'down')).status).toBe(409);
    expect((await vote(live, 'sideways')).status).toBe(400);
    expect((await A.admin.req('PUT', `/evolve/changes/${live}/thumb`, { vote: 'up', extra: 1 })).status).toBe(400);
    expect((await t.pool.query('select count(*)::int as n from evolve_thumbs')).rows[0].n).toBe(0);

    // a down vote: a revert request; the response is the change (the sync has not run yet: built from the mission)
    const d = await vote(live, 'down');
    expect(d.status).toBe(200);
    expect(d.body.change).toMatchObject({ commit: sha('a'), mission: live, outcome: 'live', thumb: 'down', canVote: true, revert: null, owner: 'Luca', origin: 'owner' });
    expect(await revertRequests(t.pool, TENANT)).toEqual([{ mission: live, commit: sha('a'), by: A.adminId }]);
    const audit = (await t.pool.query(`select subject, detail from audit_events where action = 'evolve.thumb'`)).rows;
    expect(audit).toEqual([{ subject: live, detail: { vote: 'down', commit: sha('a') } }]);
    // changed back to up: no longer listed
    expect((await vote(live, 'up')).body.change.thumb).toBe('up');
    expect(await revertRequests(t.pool, TENANT)).toEqual([]);
    // null deletes the row
    expect((await vote(live, null)).body.change.thumb).toBeNull();
    expect((await t.pool.query('select count(*)::int as n from evolve_thumbs')).rows[0].n).toBe(0);

    // down again, then the revert is recorded: not listed any more, and the change shows the revert mission
    await vote(live, 'down');
    expect(await revertRequests(t.pool, TENANT)).toHaveLength(1);
    expect(await tx(t.pool, (c) => recordRevert(c, TENANT, { commit: sha('a'), ofMission: live, missionId: revert, by: A.adminId }))).toBe('ok');
    expect(await tx(t.pool, (c) => recordRevert(c, TENANT, { commit: sha('a'), ofMission: live, missionId: 'M-2', by: minaId }))).toBe('exists');
    expect(await revertRequests(t.pool, TENANT)).toEqual([]);
    await seed([{ commit: sha('a'), at: middayAgo(0), outcome: 'live', mission: live }]);
    const sc = (await A.admin.req('GET', '/evolve/scorecard')).body;
    expect(sc.changes[0]).toMatchObject({ commit: sha('a'), thumb: 'down', revert: { mission: revert }, canVote: true });
    expect(sc.thumbs).toEqual({ up: 0, down: 1 });
  });

  it('revertRequests: oldest vote first, one entry per commit, at most max, only missions still live', async () => {
    const { A } = await setup();
    const bea = await A.member('Bea');
    await A.admin.req('PATCH', `/users/${bea.id}`, { role: 'admin' });
    const m1 = await improveMission(A.admin, { state: 'live', commit: sha('1') });
    const m2 = await improveMission(A.admin, { state: 'live', commit: sha('2') });
    const m3 = await improveMission(A.admin, { state: 'live', commit: sha('3') });
    for (const [b, m] of [[A.admin, m2], [A.admin, m1], [bea.b, m2], [A.admin, m3]] as const) expect((await b.req('PUT', `/evolve/changes/${m}/thumb`, { vote: 'down' })).status).toBe(200);
    expect(await revertRequests(t.pool, TENANT)).toEqual([{ mission: m2, commit: sha('2'), by: A.adminId }, { mission: m1, commit: sha('1'), by: A.adminId }, { mission: m3, commit: sha('3'), by: A.adminId }]);
    expect(await revertRequests(t.pool, TENANT, 2)).toHaveLength(2);
    await t.pool.query(`update missions set presentation = jsonb_set(presentation, '{evolve,state}', '"failed"') where id = $1`, [m1]);
    expect((await revertRequests(t.pool, TENANT)).map((x) => x.mission)).toEqual([m2, m3]);
  });
});

describe('Task 1 review fixes (carried into Task 2)', () => {
  it('M1: a live change whose commit is not a full 40-hex sha gets no thumb (409), is not votable on the scorecard and asks for no revert', async () => {
    const { A } = await setup();
    const short = await improveMission(A.admin, { state: 'live', commit: 'abc1234' });
    const upper = await improveMission(A.admin, { state: 'live', commit: 'A'.repeat(40) });
    for (const id of [short, upper]) {
      const r = await A.admin.req('PUT', `/evolve/changes/${id}/thumb`, { vote: 'down' });
      expect(r.status, id).toBe(409);
      expect(r.body.code).toBe('NOT_LIVE');
    }
    // a vote that reached the table anyway (written behind the API's back) asks for nothing
    await t.pool.query(`insert into evolve_thumbs (tenant_id, mission_id, user_id, vote, commit) values ($1, $2, $3, 'down', 'abc1234')`, [TENANT, short, A.adminId]);
    expect(await revertRequests(t.pool, TENANT)).toEqual([]);
    const full = await improveMission(A.admin, { state: 'live', commit: sha('a') });
    expect((await A.admin.req('PUT', `/evolve/changes/${full}/thumb`, { vote: 'down' })).status).toBe(200);
    expect(await revertRequests(t.pool, TENANT)).toEqual([{ mission: full, commit: sha('a'), by: A.adminId }]);
  });

  it('M2: the scorecard tests series keeps the NEWEST 500 points, oldest first', async () => {
    const { A } = await setup();
    const base = Date.now() - 6 * 3600_000; // all within today's window (days=2 covers yesterday too)
    const rows: ChangeRow[] = Array.from({ length: 503 }, (_, i) => ({ commit: (i.toString(16).padStart(3, '0')).repeat(14).slice(0, 40), at: new Date(base + i * 1000).toISOString(), outcome: 'rejected', testsPassed: i }));
    await seed(rows);
    const sc = (await A.admin.req('GET', '/evolve/scorecard?days=2')).body;
    expect(sc.tests).toHaveLength(500);
    expect(sc.tests[0].passed).toBe(3);
    expect(sc.tests.at(-1).passed).toBe(502);
    expect(sc.tests.map((x: { passed: number }) => x.passed)).toEqual(Array.from({ length: 500 }, (_, i) => i + 3));
  });
});

describe('host ceilings', () => {
  it('limits mirror the host ceilings', () => {
    expect(Object.keys(EVOLVE_LIMITS).sort()).toEqual(Object.keys(CEILINGS).sort());
    for (const k of Object.keys(CEILINGS) as (keyof typeof CEILINGS)[]) {
      expect(EVOLVE_LIMITS[k].max, k).toBe(CEILINGS[k]);
      expect(EVOLVE_LIMITS[k].default, k).toBe(CEILINGS[k]); // defaults when no settings row exists: the ceilings
    }
    expect(CEILINGS).toEqual({ changesPerDay: 48, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2 });
  });
});
