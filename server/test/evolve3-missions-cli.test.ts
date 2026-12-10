import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { makeTestApp, withAdmin, TEST_DB, type TestApp, type Browser } from './helpers.ts';
import { tx } from '../src/db.ts';
import { recordHalt } from '../src/jobs/run-halts.ts';
import { checkEvent } from './contracts/events.ts';
import { eventDto } from '../src/events/log.ts';
import { readSettings, hasSettingsRow } from '../src/evolve-loop/store.ts';
import { createMission } from '../src/missions/service.ts';
import { runCli, IDEA_LIMITS, isCanonicalArea } from '../src/cli/evolve-missions.ts';
import { isCanonicalPath } from '../../evolve/guard/classify.ts';
import { EVOLVE_PAUSE_REASON_MAX } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 3, task 2: the mission CLI's new commands (config, signals, sync, settings-pause/resume/set, ideas and reverts,
// finish requeue/noop, next ordering and the Settings pause). Same harness as evolve2-missions-cli.test.ts.
let t: TestApp;
let A: Awaited<ReturnType<typeof withAdmin>>;
let mina: { b: Browser; id: string };
let n = 0;
const key = () => ({ 'idempotency-key': 'evo3t2-' + Date.now() + '-' + n++ });
const TENANT = 't-1';
const NOTE = 'set from the host by Claude Code';
const sha = (c: string) => c.repeat(40);

beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  A = await withAdmin(t.app);
  mina = await A.member('Mina');
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)) });
const row = async (id: string) => (await t.pool.query('select * from missions where id=$1', [id])).rows[0];
const pres = async (id: string) => (await row(id)).presentation as Record<string, any>;
const rev = async (id: string) => (await t.pool.query('select r.* from mission_revisions r join missions m on m.id = r.mission_id and r.revision = m.current_revision where m.id=$1', [id])).rows[0];
const events = async (id: string) => (await t.pool.query('select * from events where mission_id=$1 order by id', [id])).rows;
const count = async (sql: string, args: unknown[] = []) => (await t.pool.query(sql, args)).rows[0].n as number;
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const fileOne = async (text = 'Make the missions list denser.') => ok<{ id: string }>(await cli(['file', '--owner', 'Luca', '--text', text])).id;
const IDEA = {
  title: 'Show the error count on the dashboard',
  goal: 'Owners see at a glance how many server errors happened today on the dashboard.',
  check: 'A test renders the dashboard with three errors and finds "3 errors".',
  area: ['web/src/features/dashboard', 'server/src/ops/health.ts'],
  why: 'The slot log shows 14 unhandled errors on /api/v1/ops/health this week.',
};
const fileIdea = async (idea: Record<string, unknown> = IDEA) => ok<{ id: string }>(await cli(['file', '--origin', 'idea'], idea)).id;
const fileRevert = (of: string, commit: string, by = A.adminId) => cli(['file', '--origin', 'revert', '--of', of, '--commit', commit, '--by', by]);
const ideas = async (on: boolean) => ok(await cli(['settings-set'], { ideasEnabled: on }));
const next = async () => ok<{ mission: Record<string, any> | null; halted?: boolean; reason?: string }>(await cli(['next']));
/** an owner mission whose change is live (as `finish completed` leaves it) */
const liveOne = async (text: string, commit: string) => {
  const id = await fileOne(text);
  await t.pool.query(`update missions set status='completed', presentation = presentation || jsonb_build_object('evolve', jsonb_build_object('state','live','attempt',1,'updatedAt',$2::text,'commit',$3::text)) where id=$1`,
    [id, new Date().toISOString(), commit]);
  return id;
};
const otto = async () => { const o = await A.member('Otto'); await t.pool.query(`update users set role='admin' where id=$1`, [o.id]); return o.id; };

describe('halted and the Settings pause', () => {
  it('halted includes the Settings pause; lifting it clears it', async () => {
    expect(await cli(['halted'])).toEqual({ code: 0, out: { halted: false } });
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true, reason: 'checking the scorecard' })).status).toBe(200);
    expect(await cli(['halted'])).toEqual({ code: 0, out: { halted: true, reason: 'paused in Settings › Evolution by Luca: checking the scorecard' } });
    // a run halt is reported first, as in step 2
    await recordHalt(t.pool, TENANT, { scope: 'class', target: 'evolution', halted: true, reason: 'owner stop', createdBy: 'test' });
    expect(await cli(['halted'])).toEqual({ code: 0, out: { halted: true, reason: 'class: owner stop' } });
    await recordHalt(t.pool, TENANT, { scope: 'class', target: 'evolution', halted: false, reason: 'lifted', createdBy: 'test' });
    expect((await A.admin.req('POST', '/evolve/pause', { paused: false })).status).toBe(200);
    expect(await cli(['halted'])).toEqual({ code: 0, out: { halted: false } });
  });

  it('next with the Settings pause → {mission:null, halted:true} and nothing is claimed', async () => {
    const id = await fileOne();
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true, reason: 'stop' })).status).toBe(200);
    const v = (await row(id)).row_version;
    expect(await cli(['next'])).toEqual({ code: 0, out: { mission: null, halted: true, reason: 'paused in Settings › Evolution by Luca: stop' } });
    expect((await pres(id)).evolve).toBeUndefined();
    expect((await row(id)).row_version).toBe(v);
    expect((await A.admin.req('POST', '/evolve/pause', { paused: false })).status).toBe(200);
    expect((await next()).mission?.id).toBe(id);
  });
});

describe('config', () => {
  it('config: null settings without a row; revertRequests from a down vote; queuedIdeas counts only unclaimed idea missions', async () => {
    expect(await cli(['config'])).toEqual({ code: 0, out: { settings: null, revertRequests: [], queuedIdeas: 0, population: true, sequential: true, screening: true, steps: true } });
    // a resume also writes a row (with the defaults): from then on the settings are reported
    expect((await A.admin.req('POST', '/evolve/pause', { paused: false })).status).toBe(200);
    const c1 = ok(await cli(['config']));
    expect(c1.settings).toMatchObject({ changesPerDay: 48, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false, paused: false, pauseReason: null, updatedBy: A.adminId, benchWeeklyMinutes: 240 }); // step 9: the column default is 48 (S9-R4c), and the weekly budget is carried
    expect(c1.settings).toEqual(await readSettings(t.pool, TENANT));

    const live = await liveOne('Make the list denser.', sha('a'));
    expect((await A.admin.req('PUT', `/evolve/changes/${live}/thumb`, { vote: 'down' })).status).toBe(200);
    expect(ok(await cli(['config'])).revertRequests).toEqual([{ mission: live, commit: sha('a'), by: A.adminId }]);

    await fileOne('An owner request.');
    const i1 = await fileIdea();
    await fileIdea({ ...IDEA, title: 'Show the warning count on the dashboard' });
    expect(ok(await cli(['config'])).queuedIdeas).toBe(2);
    await ideas(true);
    expect((await next()).mission?.id).not.toBe(i1); // the owner request goes first
    expect((await next()).mission?.id).toBe(i1);
    expect(ok(await cli(['config'])).queuedIdeas).toBe(1);
    // a requeued idea is queued again
    expect(ok(await cli(['finish', i1], { outcome: 'requeue', text: 'Claude 1 hit its usage limit; the mission waits.', evolve: {} }))).toMatchObject({ state: 'queued' });
    expect(ok(await cli(['config'])).queuedIdeas).toBe(2);
  });

  it('S3-R12 (m2): an idea mission whose staffing did not finish (next cannot claim it) is not counted, so it never stops later idea rounds', async () => {
    const i1 = await fileIdea();
    expect(ok(await cli(['config'])).queuedIdeas).toBe(1);
    // a filing that failed in staffToEnd after planning → running: running, no evolve, staffing not at 'working'
    await t.pool.query(`update missions set presentation = jsonb_set(presentation, '{staffing,stage}', '"assembling"') where id=$1`, [i1]);
    expect(ok(await cli(['config'])).queuedIdeas).toBe(0);
    await ideas(true);
    expect((await next()).mission).toBeNull();
  });
});

describe('next: order and ideas on/off', () => {
  it('next: an owner mission filed after an idea mission is claimed first; a revert before both; ideas off → the idea mission is skipped, the revert is not', async () => {
    const L = await liveOne('Make the list denser.', sha('a'));
    await ideas(true);
    const I = await fileIdea();
    const O = await fileOne('An owner request.');
    const R = ok<{ id: string }>(await fileRevert(L, sha('a'))).id;
    const r1 = (await next()).mission!;
    expect(r1).toMatchObject({ id: R, origin: 'revert', revertOf: { mission: L, commit: sha('a') } });
    expect(r1.idea).toBeUndefined();
    const r2 = (await next()).mission!;
    expect(r2).toEqual({ id: O, title: 'An owner request', text: 'An owner request.', criteria: [], owner: 'Luca', origin: 'owner' });
    const r3 = (await next()).mission!;
    expect(r3).toMatchObject({ id: I, origin: 'idea', idea: IDEA });
    expect((await next()).mission).toBeNull();

    // ideas off: an idea mission waits, a revert still runs
    await ideas(false);
    const I2 = await fileIdea({ ...IDEA, title: 'Show the warning count on the dashboard' });
    const L2 = await liveOne('Calm the colours.', sha('b'));
    const R2 = ok<{ id: string }>(await fileRevert(L2, sha('b'))).id;
    expect((await next()).mission?.id).toBe(R2);
    expect(await cli(['next'])).toEqual({ code: 0, out: { mission: null } });
    expect((await pres(I2)).evolve).toBeUndefined();
    await ideas(true);
    expect((await next()).mission?.id).toBe(I2);
  });
});

describe('file --origin idea', () => {
  it('file --origin idea: owner = first admin, timeline line by gm, lastEvent "Proposed by GM (idea)", audit actor gm, title and criteria from the idea, origin top-level, claimable by next with origin and idea', async () => {
    await otto(); // a second, newer administrator: the first one is the owner
    const id = await fileIdea();
    const m = await row(id);
    expect(m.owner_id).toBe(A.adminId);
    expect(m.status).toBe('running');
    const p = m.presentation;
    expect(p).toMatchObject({ origin: 'idea', idea: IDEA, filedBy: 'gm' });
    expect(p.evolve).toBeUndefined();
    expect(p.staffing.stage).toBe('working');
    expect(p.staffing.log[0]).toEqual({ at: expect.any(Number), by: 'gm', text: 'GM proposed this improvement from AXION\'s own signals (an idea, not an owner request).' });
    const r = await rev(id);
    expect(r).toMatchObject({ kind: 'improve', title: IDEA.title, criteria: [{ text: IDEA.check, done: false }], created_by: A.adminId });
    expect(r.text).toBe(`${IDEA.goal}\n\nHow success is checked: ${IDEA.check}\nArea: ${IDEA.area.join(', ')}\nWhy (from AXION's own signals): ${IDEA.why}`);
    const audits = (await t.pool.query(`select actor from audit_events where action='mission.create' and subject=$1`, [id])).rows;
    expect(audits).toEqual([{ actor: 'gm' }]);
    const ev = await events(id);
    expect(ev[0]).toMatchObject({ type: 'mission.created', actor_id: 'gm', actor_kind: 'system' });
    for (const e of ev) expect(checkEvent(eventDto(e)), e.type).toEqual([]);
    // the API shows the origin
    expect((await A.admin.req('GET', `/missions/${id}`)).body.mission).toMatchObject({ origin: 'idea', idea: IDEA, filedBy: 'gm', kind: 'improve' });
    // the staffing steps write their own lastEvent; the byline sets the first one (seen right after the create)
    const probe = await tx(t.pool, (c) => createMission(c, { tenantId: TENANT, owner: { id: A.adminId, name: 'Luca' }, text: 'x', files: [], shared: false, improve: true,
      actor: 'gm', actorKind: 'system', correlationId: 'probe', title: 'Probe title', criteria: [{ text: 'c', done: false }],
      byline: { actor: 'gm', log: 'GM proposed it.', lastEvent: 'Proposed by GM (idea)' } }));
    const pp = await pres(probe);
    expect(pp.lastEvent).toBe('Proposed by GM (idea)');
    expect(pp.staffing.log).toEqual([{ at: expect.any(Number), by: 'gm', text: 'GM proposed it.' }]);
    expect(await rev(probe)).toMatchObject({ title: 'Probe title', criteria: [{ text: 'c', done: false }] });

    // ideas are off by default: claimable once they are on
    expect(await cli(['next'])).toEqual({ code: 0, out: { mission: null } });
    await ideas(true);
    expect((await next()).mission).toEqual({ id, title: IDEA.title, text: r.text, criteria: [IDEA.check], owner: 'Luca', origin: 'idea', idea: IDEA });
  });

  it('file --origin idea refuses a non-canonical area entry ("../x", "a b", 9 entries) with exit 2', async () => {
    const bad = [
      { ...IDEA, area: ['../x'] }, { ...IDEA, area: ['a b'] }, { ...IDEA, area: Array.from({ length: 9 }, (_, i) => `web/src/a${i}`) },
      { ...IDEA, area: [] }, { ...IDEA, area: ['/etc'] }, { ...IDEA, area: ['web//src'] }, { ...IDEA, area: ['web/./src'] }, { ...IDEA, area: ['web/src/'] },
      { ...IDEA, area: ['web/src/**'] }, { ...IDEA, area: ['x'.repeat(121)] }, { ...IDEA, area: ['./web'] },
      { ...IDEA, title: 'Too sho' }, { ...IDEA, title: 'x'.repeat(121) }, { ...IDEA, goal: 'too short' }, { ...IDEA, check: 'short' },
      { ...IDEA, why: 'w'.repeat(401) }, { ...IDEA, extra: 1 }, { ...IDEA, title: 'Nul \u0000 in the title' }, 'not json',
    ];
    for (const b of bad) expect((await cli(['file', '--origin', 'idea'], b)).code, JSON.stringify(b).slice(0, 120)).toBe(2);
    expect((await cli(['file', '--origin', 'what'])).code).toBe(2);
    expect(await count('select count(*)::int as n from missions')).toBe(0);
    // the limits as exported (Task 6 pins its host copy against them); the area check agrees with the Guard's isCanonicalPath
    expect(IDEA_LIMITS).toEqual({ title: { min: 8, max: 120 }, goal: { min: 20, max: 600 }, check: { min: 10, max: 400 }, why: { max: 400 },
      area: { min: 1, max: 8, entryMax: 120, pattern: '^[A-Za-z0-9_.\\/@+-]+$' } });
    for (const p of ['web/src', 'a', 'a/b.c', '.hidden/x', 'a..b', '..', '.', 'a/../b', 'a/./b', '/a', './a', 'a/', 'a//b', '', 'web/src/@x+y-z_1']) {
      expect(isCanonicalArea(p), p).toBe(isCanonicalPath(p) && new RegExp(IDEA_LIMITS.area.pattern).test(p));
    }
  });
});

describe('file --origin revert', () => {
  it('files a revert for the voter: title, text, origin, the evolve_reverts row; staffed to the end', async () => {
    const L = await liveOne('Make the list denser.', sha('a'));
    const r = ok<{ id: string }>(await fileRevert(L, sha('a')));
    const m = await row(r.id);
    expect(m).toMatchObject({ status: 'running', owner_id: A.adminId });
    expect(m.presentation).toMatchObject({ origin: 'revert', revertOf: { mission: L, commit: sha('a') }, filedBy: 'thumbs-down' });
    expect(m.presentation.staffing.stage).toBe('working');
    const rv = await rev(r.id);
    expect(rv).toMatchObject({ kind: 'improve', title: 'Revert: Make the list denser', created_by: A.adminId });
    expect(rv.text).toBe(`Undo change ${'a'.repeat(12)} of ${L} ("Make the list denser"): Luca gave it a thumbs-down. The runner reverts that commit on top of the live code; the revert goes through the same checks.`);
    expect((await t.pool.query('select of_mission, mission_id, requested_by from evolve_reverts where commit=$1', [sha('a')])).rows).toEqual([{ of_mission: L, mission_id: r.id, requested_by: A.adminId }]);
    // the scorecard answer and revertRequests know it now
    expect(ok(await cli(['config'])).revertRequests).toEqual([]);
    // a long title is cut to 160
    const long = await liveOne('W'.repeat(60) + ' ' + 'z'.repeat(60) + '.', sha('c'));
    await t.pool.query(`update mission_revisions set title=$2 where mission_id=$1`, [long, 'T'.repeat(170)]);
    const rl = ok<{ id: string }>(await fileRevert(long, sha('c')));
    expect((await rev(rl.id)).title).toBe(('Revert: ' + 'T'.repeat(170)).slice(0, 160));
  });

  it('file --origin revert: refuses a not-live mission, a wrong commit, a second request for the same commit (revert_exists), a revert of a revert', async () => {
    const running = await fileOne('Still running.');
    expect(await fileRevert(running, sha('a'))).toEqual({ code: 1, out: { error: 'not_live' } });
    const L = await liveOne('Make the list denser.', sha('a'));
    expect(await fileRevert(L, sha('b'))).toEqual({ code: 1, out: { error: 'not_live' } });
    expect(await fileRevert('M-99999', sha('a'))).toEqual({ code: 1, out: { error: 'not_live' } });
    const R = ok<{ id: string }>(await fileRevert(L, sha('a'))).id;
    const before = await count('select count(*)::int as n from missions');
    expect(await fileRevert(L, sha('a'))).toEqual({ code: 1, out: { error: 'revert_exists', id: R } });
    expect(await count('select count(*)::int as n from missions')).toBe(before);
    // the revert itself went live: it cannot be reverted by a thumb
    await t.pool.query(`update missions set status='completed', presentation = presentation || jsonb_build_object('evolve', jsonb_build_object('state','live','attempt',1,'updatedAt',now()::text,'commit',$2::text)) where id=$1`, [R, sha('d')]);
    expect(await fileRevert(R, sha('d'))).toEqual({ code: 1, out: { error: 'not_live' } });
    // the voter must be an approved administrator; the arguments must be well formed
    const L2 = await liveOne('Calm the colours.', sha('e'));
    expect(await fileRevert(L2, sha('e'), mina.id)).toMatchObject({ code: 1, out: { error: 'owner_not_admin' } });
    expect(await fileRevert(L2, sha('e'), 'u-nobody')).toMatchObject({ code: 1, out: { error: 'no_such_owner' } });
    for (const argv of [['--of', L2, '--commit', 'e'.repeat(39), '--by', A.adminId], ['--of', 'X-1', '--commit', sha('e'), '--by', A.adminId], ['--of', L2, '--commit', sha('e')], ['--of', L2, '--commit', sha('e'), '--by']]) {
      expect((await cli(['file', '--origin', 'revert', ...argv])).code, argv.join(' ')).toBe(2);
    }
    expect(await count('select count(*)::int as n from missions')).toBe(before + 1); // L2 only
    expect(await count('select count(*)::int as n from evolve_reverts')).toBe(1);
  });
});

describe('settings-pause, settings-resume, settings-set', () => {
  it('settings-pause sets the same row the Settings route sets; without --by it acts as the first approved admin; a member --by is refused (exit 2); a 201-character reason → exit 2; settings-resume clears it', async () => {
    const ottoId = await otto();
    const r = ok(await cli(['settings-pause'], { reason: 'C7 proof' }));
    expect(r).toMatchObject({ ok: true, settings: { paused: true, pauseReason: 'C7 proof', updatedBy: A.adminId } });
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings).toMatchObject({ paused: true, pauseReason: 'C7 proof', updatedBy: A.adminId });
    expect(await cli(['halted'])).toEqual({ code: 0, out: { halted: true, reason: 'paused in Settings › Evolution by Luca: C7 proof' } });
    const a1 = (await t.pool.query(`select actor, subject, result, detail from audit_events where action='evolve.pause' order by id`)).rows;
    expect(a1).toEqual([{ actor: A.adminId, subject: 'evolve', result: 'ok', detail: { reason: 'C7 proof', note: NOTE } }]);
    // --by names another administrator
    ok(await cli(['settings-pause', '--by', 'Otto'], { reason: 'second' }));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ paused: true, pauseReason: 'second', updatedBy: ottoId });
    const v = await readSettings(t.pool, TENANT);
    for (const [argv, stdin] of [[['--by', 'Mina'], { reason: 'x' }], [['--by', 'Nobody'], { reason: 'x' }], [['--by'], { reason: 'x' }], [[], { reason: 'x'.repeat(EVOLVE_PAUSE_REASON_MAX + 1) }],
      [[], { reason: '   ' }], [[], {}], [[], { reason: 'x', paused: true }], [[], 'not json'], [[], { reason: 'lone \uD83D' }]] as [string[], unknown][]) {
      expect((await cli(['settings-pause', ...argv], stdin)).code, JSON.stringify([argv, stdin])).toBe(2);
    }
    expect((await cli(['settings-resume', '--by', 'Mina'])).code).toBe(2);
    expect(await readSettings(t.pool, TENANT)).toEqual(v);
    // the full 200 characters are accepted
    ok(await cli(['settings-pause'], { reason: 'y'.repeat(EVOLVE_PAUSE_REASON_MAX) }));
    const res = ok(await cli(['settings-resume']));
    expect(res.settings).toMatchObject({ paused: false, pauseReason: null, updatedBy: A.adminId });
    expect(await cli(['halted'])).toEqual({ code: 0, out: { halted: false } });
    const a2 = (await t.pool.query(`select actor, detail from audit_events where action='evolve.resume' order by id`)).rows;
    expect(a2).toEqual([{ actor: A.adminId, detail: { note: NOTE } }]);
  });

  it('settings-set (step 9, S9-R1): 0 = no limit for each of the six numbers, 20 cycles, benchWeeklyMinutes 0 or 120..10080 (S14-R7); config carries them', async () => {
    const z = ok(await cli(['settings-set'], { changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 }));
    expect(z.settings).toMatchObject({ changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 });
    expect(ok(await cli(['config'])).settings).toMatchObject({ changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 });
    ok(await cli(['settings-set'], { benchCyclesPerDay: 20, benchWeeklyMinutes: 10080, wallMinutes: 10 }));
    expect(ok(await cli(['config'])).settings).toMatchObject({ benchCyclesPerDay: 20, benchWeeklyMinutes: 10080, wallMinutes: 10 });
    ok(await cli(['settings-set'], { benchWeeklyMinutes: 120 }));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ benchWeeklyMinutes: 120 });
  });

  it('settings-set: ideasEnabled true is stored and audited "set from the host by Claude Code"; changesPerDay 13 or a paused key → exit 2', async () => {
    for (const b of [{ changesPerDay: 49 }, { paused: true }, { pauseReason: 'x' }, {}, { ideasEnabled: 'yes' }, { wallMinutes: 9 }, { wallMinutes: 5 }, { engineerMinutes: 31 }, { engineerMinutes: 4 }, { rollbacksToPause: 3 }, { changesPerDay: 1.5 }, { changesPerDay: -1 },
      { benchCyclesPerDay: 21 }, { benchWeeklyMinutes: 59 }, { benchWeeklyMinutes: 60 }, { benchWeeklyMinutes: 119 }, { benchWeeklyMinutes: 10081 }, { benchWeeklyMinutes: -1 }, { benchWeeklyMinutes: 120.5 }, 'not json']) {
      expect((await cli(['settings-set'], b)).code, JSON.stringify(b)).toBe(2);
    }
    expect((await cli(['settings-set', '--by', 'Mina'], { ideasEnabled: true })).code).toBe(2);
    expect(await hasSettingsRow(t.pool, TENANT)).toBe(false);
    const r = ok(await cli(['settings-set'], { ideasEnabled: true }));
    expect(r).toMatchObject({ ok: true, settings: { ideasEnabled: true, changesPerDay: 48, benchWeeklyMinutes: 240, paused: false, updatedBy: A.adminId } });
    ok(await cli(['settings-set'], { changesPerDay: 3, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1 }));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ ideasEnabled: true, changesPerDay: 3, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1, paused: false });
    const audits = (await t.pool.query(`select actor, detail from audit_events where action='evolve.settings' order by id`)).rows;
    expect(audits).toEqual([{ actor: A.adminId, detail: { ideasEnabled: true, note: NOTE } },
      { actor: A.adminId, detail: { changesPerDay: 3, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1, note: NOTE } }]);
  });
});

describe('origin is set only by the CLI', () => {
  it('no API caller can set origin', async () => {
    const id = (await A.admin.req('POST', '/missions', { text: 'Make the list denser.', files: [], shared: false, improve: true, origin: 'idea', presentation: { origin: 'idea' } }, key())).body.mission.id as string;
    expect((await pres(id)).origin).toBeUndefined();
    const cur = (await A.admin.req('GET', `/missions/${id}`)).body.mission;
    expect(cur.origin).toBeUndefined();
    const patch = await A.admin.req('PATCH', `/missions/${id}`, { origin: 'idea' }, { 'if-match': String(cur.rowVersion) });
    expect(patch.status).toBe(400);
    expect((await pres(id)).origin).toBeUndefined();
    // pause and resume an idea mission: the origin stays
    const idea = await fileIdea();
    expect((await A.admin.req('POST', `/missions/${idea}/actions/pause`, {}, key())).status).toBe(200);
    expect((await A.admin.req('POST', `/missions/${idea}/actions/resume`, {}, key())).status).toBe(200);
    expect(await pres(idea)).toMatchObject({ origin: 'idea', idea: IDEA, filedBy: 'gm' });
  });
});

describe('finish requeue and noop', () => {
  it('finish requeue: status stays running, evolve.state queued, next claims it again; progress after requeue is refused', async () => {
    const id = await fileOne();
    expect((await next()).mission?.id).toBe(id);
    ok(await cli(['progress', id], { by: 'web-dev-01', text: 'Working.', evolve: { state: 'working' } }));
    const nEv = (await events(id)).filter((e) => e.type === 'mission.stateChanged').length;
    const r = await cli(['finish', id], { outcome: 'requeue', text: 'Claude 1 hit its usage limit; the change waits until 14:00.', evolve: {} });
    expect(r).toEqual({ code: 0, out: { ok: true, id, status: 'running', state: 'queued' } });
    const m = await row(id);
    expect(m.status).toBe('running');
    expect(m.presentation.evolve.state).toBe('queued');
    expect(m.presentation.staffing.log.at(-1).text).toBe('Claude 1 hit its usage limit; the change waits until 14:00.');
    expect((await events(id)).filter((e) => e.type === 'mission.stateChanged').length).toBe(nEv);
    expect(await cli(['progress', id], { by: 'a', text: 'b', evolve: {} })).toEqual({ code: 1, out: { error: 'change_finished', state: 'queued' } });
    expect((await cli(['finish', id], { outcome: 'requeue', text: 'again', evolve: {} })).code).toBe(1);
    expect(await cli(['recover'])).toEqual({ code: 0, out: { recovered: [] } });
    const again = (await next()).mission!;
    expect(again.id).toBe(id);
    const e = (await pres(id)).evolve;
    expect(e).toMatchObject({ state: 'claimed', attempt: 1 });
    expect(e.history).toEqual([expect.objectContaining({ state: 'queued' })]);
  });

  it('finish noop: completed, evolve.state noop', async () => {
    const id = await fileOne();
    await next();
    const r = await cli(['finish', id], { outcome: 'noop', text: 'The change is already gone from the live code.', evolve: {} });
    expect(r).toEqual({ code: 0, out: { ok: true, id, status: 'completed', state: 'noop' } });
    const m = await row(id);
    expect(m.status).toBe('completed');
    expect(m.presentation.evolve.state).toBe('noop');
    const sc = (await events(id)).filter((e) => e.type === 'mission.stateChanged').slice(-2).map((e) => e.payload);
    expect(sc).toEqual([{ from: 'running', to: 'verifying', action: 'verify', by: 'system' }, { from: 'verifying', to: 'completed', action: 'complete', by: 'system' }]);
    expect(await count(`select count(*)::int as n from mission_runs where mission_id=$1 and ended_at is null`, [id])).toBe(0);
  });
});

describe('sync', () => {
  const runner = (o: Record<string, unknown> = {}) => ({ at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 1,
    limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null, ...o });
  const at = (k: number) => new Date(Date.UTC(2026, 10, 20, 12, k)).toISOString();

  it('sync: rows upserted idempotently (twice → same count); a later sync without mission keeps the known mission; a row with a bad sha is skipped and counted (skipped: 1) while the others are written; a 900-character reason is stored cut to 300; a non-JSON stdin → exit 2, nothing written; runner status replaced', async () => {
    const rows = [
      { commit: sha('a'), at: at(1), outcome: 'live', mission: 'M-1', origin: 'owner', testsPassed: 4900 },
      { commit: sha('b'), at: at(2), outcome: 'rolled_back', failedStep: 'watch', rollbackSeconds: 90, reason: 'r'.repeat(900) },
      { commit: 'B'.repeat(40), at: at(3), outcome: 'live' },
    ];
    const body = { changes: rows, runner: runner() };
    expect(await cli(['sync'], body)).toEqual({ code: 0, out: { ok: true, upserted: 2, skipped: 1 } });
    expect(await cli(['sync'], body)).toEqual({ code: 0, out: { ok: true, upserted: 2, skipped: 1 } });
    expect(await count('select count(*)::int as n from evolve_changes')).toBe(2);
    const b = (await t.pool.query('select reason, failed_step, rollback_seconds from evolve_changes where commit=$1', [sha('b')])).rows[0];
    expect(b).toEqual({ reason: 'r'.repeat(300), failed_step: 'watch', rollback_seconds: 90 });
    // a later copy of the same row without the mission keeps it
    ok(await cli(['sync'], { changes: [{ commit: sha('a'), at: at(1), outcome: 'live', testsPassed: 4901 }], runner: runner({ streak: 1 }) }));
    expect((await t.pool.query('select mission_id, origin, tests_passed from evolve_changes where commit=$1', [sha('a')])).rows[0]).toEqual({ mission_id: 'M-1', origin: 'owner', tests_passed: 4901 });
    expect((await t.pool.query('select status from evolve_runner_status')).rows[0].status).toMatchObject({ streak: 1 });
    // every kind of bad row is skipped and counted
    const bad = [{ commit: sha('c'), at: 'yesterday', outcome: 'live' }, { commit: sha('c'), at: at(5), outcome: 'deployed' }, { commit: sha('c'), at: at(5), outcome: 'live', mission: 'X-1' },
      { commit: sha('c'), at: at(5), outcome: 'live', origin: 'boss' }, { commit: sha('c'), at: at(5), outcome: 'live', testsPassed: -1 }, { commit: sha('c'), at: at(5), outcome: 'live', testsPassed: 2 ** 31 },
      { commit: sha('c'), at: at(5), outcome: 'live', reason: 'nul \u0000' }, { commit: sha('c'), at: '0000-01-01T00:00:00.000Z', outcome: 'live' }, { commit: sha('c'), at: '1969-12-31T23:59:59.999Z', outcome: 'live' }, { commit: sha('c'), at: at(5), outcome: 'live', colour: 'red' }, 'a string', null];
    expect(await cli(['sync'], { changes: [...bad, { commit: sha('d'), at: at(6), outcome: 'rejected', failedStep: 'checks', reason: 'ok' }], runner: runner({ streak: 2 }) }))
      .toEqual({ code: 0, out: { ok: true, upserted: 1, skipped: bad.length } });
    expect(await count('select count(*)::int as n from evolve_changes')).toBe(3);
    // a malformed envelope writes nothing
    for (const env of ['not json', {}, { changes: 'x', runner: runner() }, { changes: [] }, { changes: [], runner: { ...runner(), streak: 'x' } }, { changes: [], runner: { ...runner(), extra: 1 } },
      { changes: [], runner: runner({ at: 'now' }) }, { changes: [], runner: runner({ at: '0000-01-01T00:00:00.000Z' }) }, { changes: [], runner: runner({ quotaUntil: '0000-01-01T00:00:00.000Z' }) }, { changes: Array.from({ length: 501 }, (_, i) => ({ commit: sha('e'), at: at(i % 60), outcome: 'live' })), runner: runner() },
      { changes: [{ commit: sha('f'), at: at(7), outcome: 'live' }], runner: runner(), extra: 1 }]) {
      expect((await cli(['sync'], env)).code, JSON.stringify(env).slice(0, 100)).toBe(2);
    }
    expect(await count('select count(*)::int as n from evolve_changes')).toBe(3);
    expect((await t.pool.query('select status from evolve_runner_status')).rows[0].status).toMatchObject({ streak: 2 });
    // the runner status is replaced as a whole; its pause reason is cut to 200
    ok(await cli(['sync'], { changes: [], runner: runner({ paused: 'p'.repeat(300), blockedAreas: ['web/src/a'], lastIdeaAt: at(9), quotaUntil: at(10) }) }));
    const st = (await t.pool.query('select status from evolve_runner_status')).rows;
    expect(st).toHaveLength(1);
    expect(st[0].status).toMatchObject({ paused: 'p'.repeat(200), blockedAreas: ['web/src/a'], lastIdeaAt: at(9), quotaUntil: at(10), streak: 0 });
  });
});

describe('signals', () => {
  it('signals: newest 5 halts and 30 improve missions with title, origin and state; no text field', async () => {
    for (let i = 0; i < 7; i++) await recordHalt(t.pool, TENANT, { scope: 'class', target: 'evolution', halted: i % 2 === 0, reason: `reason ${i} ` + 'x'.repeat(300), createdBy: 'test' });
    const L = await liveOne('Make the list denser.', sha('a'));
    const R = ok<{ id: string }>(await fileRevert(L, sha('a'))).id;
    const I = await fileIdea();
    const research = (await A.admin.req('POST', '/missions', { text: 'Research our competitors.', files: [], shared: false }, key())).body.mission.id as string;
    for (let i = 0; i < 30; i++) await fileOne(`Owner change ${i}.`);
    const s = ok(await cli(['signals']));
    expect(Object.keys(s).sort()).toEqual(['halts', 'missions']);
    expect(s.halts).toHaveLength(5);
    expect(s.halts[0]).toEqual({ scope: 'class', target: 'evolution', halted: true, reason: ('reason 6 ' + 'x'.repeat(300)).slice(0, 200), at: expect.any(String) });
    expect(s.halts.map((h: { reason: string }) => h.reason.slice(0, 8))).toEqual(['reason 6', 'reason 5', 'reason 4', 'reason 3', 'reason 2']);
    expect(s.missions).toHaveLength(30);
    expect(s.missions.every((m: Record<string, unknown>) => !('text' in m) && !('owner' in m))).toBe(true);
    expect(s.missions.some((m: { id: string }) => m.id === research)).toBe(false);
    // make the three special ones the newest
    await t.pool.query(`update missions set updated_at = now() + interval '1 minute' where id = any($1::text[])`, [[L, R, I]]);
    const s2 = ok(await cli(['signals']));
    const by = Object.fromEntries((s2.missions as Record<string, string>[]).map((m) => [m.id, m]));
    expect(by[L]).toEqual({ id: L, title: 'Make the list denser', origin: 'owner', state: 'live', status: 'completed', updatedAt: expect.any(String) });
    expect(by[R]).toEqual({ id: R, title: 'Revert: Make the list denser', origin: 'revert', state: null, status: 'running', updatedAt: expect.any(String), revertOf: { mission: L, commit: sha('a') } });
    expect(by[I]).toEqual({ id: I, title: IDEA.title, origin: 'idea', state: null, status: 'running', updatedAt: expect.any(String) });
    expect(new Date(by[I].updatedAt as string).toISOString()).toBe(by[I].updatedAt);
  });
});

describe('the real script: the new stdin commands', () => {
  const SERVER = join(import.meta.dirname, '..');
  const url = () => `${TEST_DB()}${TEST_DB().includes('?') ? '&' : '?'}options=${encodeURIComponent('-c search_path=' + t.schema)}`;
  const run = (args: string[], input = '') =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/cli/evolve-missions.ts', ...args], { cwd: SERVER, env: { DATABASE_URL: url() }, input, encoding: 'utf8', timeout: 60_000 });

  it('settings-pause, settings-set, sync and file --origin idea read stdin; config and settings-resume do not', async () => {
    const p = run(['settings-pause'], JSON.stringify({ reason: 'C7 proof' }));
    expect(p.status, p.stderr + p.stdout).toBe(0);
    expect(p.stdout.trim().split('\n')).toHaveLength(1);
    expect((await readSettings(t.pool, TENANT)).pauseReason).toBe('C7 proof');
    const r = run(['settings-resume']);
    expect(r.status, r.stdout).toBe(0);
    const s = run(['settings-set'], JSON.stringify({ ideasEnabled: true }));
    expect(s.status, s.stdout).toBe(0);
    const y = run(['sync'], JSON.stringify({ changes: [{ commit: sha('a'), at: new Date().toISOString(), outcome: 'live' }], runner: { at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0,
      changesToday: 0, limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true }, blockedAreas: [], lastIdeaAt: null } }));
    expect([y.status, y.stdout]).toEqual([0, '{"ok":true,"upserted":1,"skipped":0}\n']);
    const f = run(['file', '--origin', 'idea'], JSON.stringify(IDEA));
    expect(f.status, f.stdout).toBe(0);
    const id = JSON.parse(f.stdout).id as string;
    expect((await pres(id)).origin).toBe('idea');
    const c = run(['config']);
    expect(JSON.parse(c.stdout)).toMatchObject({ settings: { ideasEnabled: true, paused: false }, revertRequests: [], queuedIdeas: 1 });
  });
});
