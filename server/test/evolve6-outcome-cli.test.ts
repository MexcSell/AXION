import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, TEST_DB, type TestApp } from './helpers.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { readRunnerStatus, revertMission } from '../src/evolve-loop/store.ts';
import { MEASURE_BOUNDS } from '../../evolve/guard/measure-types.ts';

// Evolution step 6, task 5: the mission CLI's step 6 commands and fields: `settings-set` / `config` outcomeEnabled and chatCheckEnabled,
// `outcome <M-id>` (S6-P3), `file --origin revert --by-system evolve-outcome` (S6-R14), `chat-alert` (S6-P10), and the status fields of `sync`.
// Every new field is optional on input, so an older runner keeps working against this image (C6).
let t: TestApp;
let A: Awaited<ReturnType<typeof withAdmin>>;
const TENANT = 't-1';
const NOTE = 'set from the host by Claude Code';
const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha = (c: string) => c.repeat(40);

beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  A = await withAdmin(t.app);
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const pres = async (id: string) => (await t.pool.query('select presentation from missions where id=$1', [id])).rows[0].presentation as Record<string, any>;
const row = async (id: string) => (await t.pool.query('select * from missions where id=$1', [id])).rows[0];
const count = async (sql: string, args: unknown[] = []) => (await t.pool.query(sql, args)).rows[0].n as number;
const fileOne = async (text = 'Make the missions list denser.') => ok<{ id: string }>(await cli(['file', '--owner', 'Luca', '--text', text])).id;
/** an owner mission whose change is live (as `finish completed` leaves it) */
const liveOne = async (commit: string, text = 'Make the missions list denser.') => {
  const id = await fileOne(text);
  await t.pool.query(`update missions set status='completed', presentation = presentation || jsonb_build_object('evolve', jsonb_build_object('state','live','attempt',1,'updatedAt',$2::text,'commit',$3::text,'attack',jsonb_build_object('outcome','survived','files',1,'found',0,'invalid',0))) where id=$1`,
    [id, new Date().toISOString(), commit]);
  return id;
};
const REC = { verdict: 'kept', reason: 'no difference found', numbers: { maxRatio: 1.02 }, personas: true, at: '2026-12-01T10:00:00.000Z' };
const outcome = (id: string, commit: string, record: Record<string, unknown> = REC) => cli(['outcome', id], { commit, outcome: record });
const runner = (o: Record<string, unknown> = {}) => ({
  at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 2,
  limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null, ...o,
});

describe('settings-set and config: the outcome switches', () => {
  it('settings-set turns each on and off, config reports them, and it is audited with the host note; bad values are exit 2', async () => {
    expect(ok(await cli(['config'])).settings).toBeNull(); // no row yet: the defaults (the runner reads both as off)
    expect(ok(await cli(['settings-set'], { outcomeEnabled: true })).settings).toMatchObject({ outcomeEnabled: true, chatCheckEnabled: false, attackerEnabled: false });
    expect(ok(await cli(['settings-set'], { chatCheckEnabled: true })).settings).toMatchObject({ outcomeEnabled: true, chatCheckEnabled: true });
    expect(ok(await cli(['config'])).settings).toMatchObject({ outcomeEnabled: true, chatCheckEnabled: true });
    // the brake's write (S6-R6): off again; another field alone leaves both as they are
    expect(ok(await cli(['settings-set'], { outcomeEnabled: false })).settings).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: true });
    expect(ok(await cli(['settings-set'], { ideasEnabled: true })).settings).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: true, ideasEnabled: true });
    const audits = (await t.pool.query(`select detail from audit_events where action = 'evolve.settings' order by id`)).rows.map((r) => r.detail);
    expect(audits).toEqual([{ outcomeEnabled: true, note: NOTE }, { chatCheckEnabled: true, note: NOTE }, { outcomeEnabled: false, note: NOTE }, { ideasEnabled: true, note: NOTE }]);
    for (const bad of [{ outcomeEnabled: 'on' }, { outcomeEnabled: null }, { chatCheckEnabled: 1 }, { outcomeEnabled: true, outcome: true }]) {
      expect((await cli(['settings-set'], bad)).code, JSON.stringify(bad)).toBe(2);
    }
  });
});

describe('file --origin revert --by-system evolve-outcome (S6-R14)', () => {
  const sys = (of: string, commit: string, ...more: string[]) => cli(['file', '--origin', 'revert', '--of', of, '--commit', commit, '--by-system', 'evolve-outcome', ...more]);

  it('files a revert owned by the first administrator, requested_by evolve-outcome, naming the outcome check and never a person; audited as the runner', async () => {
    const L = await liveOne(sha('a'), 'Calm the colours.');
    const R = ok<{ id: string }>(await sys(L, sha('a'), '--why', 'slower')).id;
    const m = await row(R);
    expect(m.owner_id).toBe(A.adminId);
    expect(m.status).toBe('running');
    const p = m.presentation as Record<string, any>;
    expect(p).toMatchObject({ origin: 'revert', revertOf: { mission: L, commit: sha('a') }, filedBy: 'evolve-outcome', staffing: { stage: 'working' } });
    expect((await t.pool.query('select of_mission, mission_id, requested_by from evolve_reverts where commit = $1', [sha('a')])).rows).toEqual([{ of_mission: L, mission_id: R, requested_by: 'evolve-outcome' }]);
    const text = (await t.pool.query('select text, title from mission_revisions where mission_id = $1', [R])).rows[0];
    expect(text.text).toContain('outcome check');
    expect(text.text).toMatch(/slower/i);
    expect(text.text).not.toContain('Luca');
    expect(text.text).not.toMatch(/thumbs/i);
    expect(text.title).toBe('Revert: Calm the colours');
    const a = (await t.pool.query(`select actor, subject, result, detail from audit_events where action = 'evolve.revert.outcome'`)).rows;
    expect(a).toEqual([{ actor: 'axion-evolve', subject: R, result: 'ok', detail: { of: L, commit: sha('a'), why: 'slower' } }]);
    // `next` claims it as a revert (reverts first), with the first administrator as owner
    const claimed = ok<{ mission: Record<string, any> }>(await cli(['next'])).mission;
    expect(claimed).toMatchObject({ id: R, origin: 'revert', revertOf: { mission: L, commit: sha('a') }, owner: 'Luca' });
    expect(claimed.text).not.toContain('Luca');
  });

  it('every why is accepted, none is accepted; an unknown why, --why without --by-system, another system name and --by together are exit 2 and write nothing', async () => {
    const before = await count('select count(*)::int as n from missions');
    let i = 0;
    for (const why of ['broken', 'slower', 'console', 'chat', 'demo']) {
      const L = await liveOne(sha(String(i++)));
      const R = ok<{ id: string }>(await sys(L, sha(String(i - 1)), '--why', why)).id;
      expect((await t.pool.query(`select detail from audit_events where action = 'evolve.revert.outcome' and subject = $1`, [R])).rows[0].detail.why).toBe(why);
    }
    const L = await liveOne(sha('b'));
    const n0 = await count('select count(*)::int as n from missions');
    expect(before).toBe(0);
    const bad: string[][] = [
      ['--of', L, '--commit', sha('b'), '--by-system', 'evolve-outcome', '--why', 'because'],
      ['--of', L, '--commit', sha('b'), '--by-system', 'evolve-outcome', '--why'],
      ['--of', L, '--commit', sha('b'), '--by', A.adminId, '--why', 'slower'],
      ['--of', L, '--commit', sha('b'), '--by-system', 'someone-else'],
      ['--of', L, '--commit', sha('b'), '--by-system'],
      ['--of', L, '--commit', sha('b'), '--by-system', 'evolve-outcome', '--by', A.adminId],
      ['--of', L, '--commit', sha('b'), '--by', A.adminId, '--by-system', 'evolve-outcome'],
      ['--of', L, '--commit', 'b'.repeat(39), '--by-system', 'evolve-outcome'],
      ['--of', 'X-1', '--commit', sha('b'), '--by-system', 'evolve-outcome'],
    ];
    for (const argv of bad) expect((await cli(['file', '--origin', 'revert', ...argv])).code, argv.join(' ')).toBe(2);
    expect(await count('select count(*)::int as n from missions')).toBe(n0);
    expect(await count('select count(*)::int as n from evolve_reverts where commit = $1', [sha('b')])).toBe(0);
  });

  it('revert_exists on a second filing (by the system or by a voter); not_live for a mission that is not live, another commit, or a revert itself', async () => {
    const L = await liveOne(sha('a'));
    const R = ok<{ id: string }>(await sys(L, sha('a'))).id;
    const missions = await count('select count(*)::int as n from missions');
    expect(await sys(L, sha('a'))).toEqual({ code: 1, out: { error: 'revert_exists', id: R } });
    expect(await cli(['file', '--origin', 'revert', '--of', L, '--commit', sha('a'), '--by', A.adminId])).toEqual({ code: 1, out: { error: 'revert_exists', id: R } });
    expect(await count('select count(*)::int as n from missions')).toBe(missions);
    // a voter's revert exists first: the outcome check's second filing is refused the same way
    const L2 = await liveOne(sha('c'));
    const V = ok<{ id: string }>(await cli(['file', '--origin', 'revert', '--of', L2, '--commit', sha('c'), '--by', A.adminId])).id;
    expect(await sys(L2, sha('c'))).toEqual({ code: 1, out: { error: 'revert_exists', id: V } });
    // not live: a claimed mission, another commit, a revert mission, a missing mission
    const running = await fileOne('A change in flight.');
    ok(await cli(['next'])); // claims the oldest claimable (the revert R); the revert is a mission that is not live
    expect(await sys(running, sha('d'))).toEqual({ code: 1, out: { error: 'not_live' } });
    const L3 = await liveOne(sha('e'));
    expect(await sys(L3, sha('f'))).toEqual({ code: 1, out: { error: 'not_live' } });
    await t.pool.query(`update missions set status='completed', presentation = presentation || jsonb_build_object('evolve', jsonb_build_object('state','live','attempt',1,'updatedAt',now()::text,'commit',$2::text)) where id=$1`, [R, sha('9')]);
    expect(await sys(R, sha('9'))).toEqual({ code: 1, out: { error: 'not_live' } });
    expect(await sys('M-999999', sha('9'))).toEqual({ code: 1, out: { error: 'not_live' } });
    expect(await revertMission(t.pool, TENANT, sha('e'))).toBeNull();
  });

  it('an old runner\'s revert (--by <user id>) is unchanged: requested_by is the voter, the text names them', async () => {
    const L = await liveOne(sha('a'));
    const R = ok<{ id: string }>(await cli(['file', '--origin', 'revert', '--of', L, '--commit', sha('a'), '--by', A.adminId])).id;
    expect((await t.pool.query('select requested_by from evolve_reverts where commit = $1', [sha('a')])).rows[0].requested_by).toBe(A.adminId);
    expect((await pres(R)).filedBy).toBe('thumbs-down');
    expect((await t.pool.query('select text from mission_revisions where mission_id = $1', [R])).rows[0].text).toContain('thumbs-down');
    expect(await count(`select count(*)::int as n from audit_events where action = 'evolve.revert.outcome'`)).toBe(0);
  });
});

describe('outcome <M-id> (S6-P3)', () => {
  it('writes evolve.outcome only on a live mission and its commit, changes nothing else, and may be written again', async () => {
    const L = await liveOne(sha('a'));
    const before = await pres(L);
    const v0 = (await row(L)).row_version;
    expect(ok(await outcome(L, sha('a')))).toEqual({ ok: true, id: L });
    const after = await pres(L);
    expect(after.evolve.outcome).toEqual(REC);
    expect(after.evolve).toMatchObject({ state: 'live', commit: sha('a'), attempt: 1, attack: before.evolve.attack });
    expect((await row(L)).status).toBe('completed');
    expect((await row(L)).row_version).toBeGreaterThan(v0);
    // the mission API passes it through (the Evolution page reads it)
    expect((await A.admin.req('GET', `/missions/${L}`)).body.mission.evolve.outcome).toEqual(REC);
    // the second write (the revert filed after the verdict) replaces it
    const again = { verdict: 'reverted', reason: 'the missions page is 2x slower', rule: 'slower', journey: 'missions', numbers: { ratio: 2 }, revert: { mission: 'M-99' }, demo: 'slowdown', at: '2026-12-01T11:00:00.000Z' };
    ok(await outcome(L, sha('a'), again));
    expect((await pres(L)).evolve.outcome).toEqual(again);
    // every verdict is accepted, with only the two required fields besides `at`
    for (const verdict of ['kept', 'reverted', 'skipped', 'error']) {
      ok(await outcome(L, sha('a'), { verdict, reason: verdict, at: '2026-12-01T12:00:00.000Z' }));
      expect((await pres(L)).evolve.outcome).toEqual({ verdict, reason: verdict, at: '2026-12-01T12:00:00.000Z' });
    }
    ok(await outcome(L, sha('a'), { verdict: 'skipped', reason: 'cap', personasSkipped: 'cap', at: '2026-12-01T12:00:00.000Z' }));
  });

  it('refuses a running or failed change, another commit, a revert of nothing: exit 1 not_live, nothing written', async () => {
    const id = await fileOne('A change in flight.');
    ok(await cli(['next']));
    await t.pool.query(`update missions set presentation = jsonb_set(presentation, '{evolve,commit}', to_jsonb($2::text)) where id = $1`, [id, sha('a')]);
    for (const state of ['claimed', 'working', 'checking', 'deploying', 'failed', 'rejected', 'rolled_back', 'needs_owner', 'queued', 'noop']) {
      await t.pool.query(`update missions set presentation = jsonb_set(presentation, '{evolve,state}', to_jsonb($2::text)) where id = $1`, [id, state]);
      expect(await outcome(id, sha('a')), state).toEqual({ code: 1, out: { error: 'not_live' } });
    }
    expect((await pres(id)).evolve).not.toHaveProperty('outcome');
    const L = await liveOne(sha('b'));
    expect(await outcome(L, sha('c'))).toEqual({ code: 1, out: { error: 'not_live' } });
    expect((await pres(L)).evolve).not.toHaveProperty('outcome');
    expect(await outcome('M-999999', sha('a'))).toEqual({ code: 1, out: { error: 'no_such_mission' } });
    // a mission that is not an improve change
    const plain = (await A.admin.req('POST', '/missions', { text: 'Write the weekly summary.', files: [], shared: false }, { 'idempotency-key': 'evo6-plain' })).body.mission.id as string;
    expect(await outcome(plain, sha('a'))).toEqual({ code: 1, out: { error: 'not_improve' } });
  });

  it('bad input is exit 2 and writes nothing; progress and finish do not take an outcome', async () => {
    const L = await liveOne(sha('a'));
    const v = (await row(L)).row_version;
    const good = { ...REC };
    const bads: unknown[] = [
      { commit: sha('a') }, { outcome: good }, { commit: 'abc', outcome: good }, { commit: sha('A'), outcome: good }, { commit: sha('a'), outcome: good, extra: 1 },
      { commit: sha('a'), outcome: { ...good, verdict: 'boom' } }, { commit: sha('a'), outcome: { ...good, verdict: undefined } }, { commit: sha('a'), outcome: { ...good, reason: undefined } },
      { commit: sha('a'), outcome: { ...good, rule: 'bad' } }, { commit: sha('a'), outcome: { ...good, extra: 1 } }, { commit: sha('a'), outcome: { ...good, at: 'yesterday' } },
      { commit: sha('a'), outcome: { ...good, at: undefined } }, { commit: sha('a'), outcome: { ...good, numbers: { a: 'one' } } }, 
      { commit: sha('a'), outcome: { ...good, numbers: Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, i])) } },
      { commit: sha('a'), outcome: { ...good, personas: 'yes' } }, { commit: sha('a'), outcome: { ...good, personasSkipped: 'budget' } }, { commit: sha('a'), outcome: { ...good, demo: 'other' } },
      { commit: sha('a'), outcome: { ...good, revert: { mission: 'nope' } } }, { commit: sha('a'), outcome: { ...good, revert: {} } }, { commit: sha('a'), outcome: { ...good, journey: 'x'.repeat(61) } },
      { commit: sha('a'), outcome: { ...good, reason: 'bad \u0000 reason' } }, 'not json', [], null,
    ];
    for (const b of bads) expect((await cli(['outcome', L], b)).code, JSON.stringify(b)).toBe(2);
    expect((await cli(['outcome'], { commit: sha('a'), outcome: good })).code).toBe(2);
    expect((await cli(['outcome', 'X-1'], { commit: sha('a'), outcome: good })).code).toBe(2);
    expect((await row(L)).row_version).toBe(v);
    expect((await pres(L)).evolve).not.toHaveProperty('outcome');
    // a number that is not finite arrives as null (JSON): it is dropped, the rest of the record is written
    ok(await outcome(L, sha('a'), { ...good, numbers: { ratio: null, deltaMs: 3 } }));
    expect((await pres(L)).evolve.outcome.numbers).toEqual({ deltaMs: 3 });
    // a long reason is cut, not refused
    ok(await outcome(L, sha('a'), { ...good, reason: 'r'.repeat(900) }));
    expect((await pres(L)).evolve.outcome.reason.length).toBe(300);
    // the running change's own writes never carry an outcome
    const id = await fileOne('Another change.');
    ok(await cli(['next']));
    expect((await cli(['progress', id], { by: 'engineer', text: 'working', evolve: { state: 'working', outcome: good } })).code).toBe(2);
    expect((await cli(['finish', id], { outcome: 'failed', text: 'ended', evolve: { state: 'failed', outcome: good } })).code).toBe(2);
    expect((await pres(id)).evolve).not.toHaveProperty('outcome');
  });
});

describe('chat-alert (S6-P10)', () => {
  const AT = '2026-12-01T03:00:00.000Z';
  const notes = async () => (await t.pool.query(`select audience, severity, category, title, body, route, actionable from notifications where category = 'evolution' order by created_at, id`)).rows;

  it('creates one admins-only warning notification per `at` (route /evolve); the same `at` again creates none', async () => {
    const r = ok<{ created: boolean; id: string }>(await cli(['chat-alert'], { at: AT, score: 2.5, failed: 1 }));
    expect(r.created).toBe(true);
    expect(r.id).toMatch(/^n-\d+$/);
    const rows = await notes();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ audience: 'admins', severity: 'warning', category: 'evolution', route: '/evolve', actionable: false });
    expect(rows[0].title).toMatch(/chat/i);
    expect(rows[0].body).toContain('2.5');
    expect(rows[0].body).toMatch(/never reverts|no change was reverted/i);
    expect(ok(await cli(['chat-alert'], { at: AT, score: 2.5, failed: 1 }))).toEqual({ ok: true, created: false, id: r.id });
    expect(ok(await cli(['chat-alert'], { at: AT, score: 1.0, failed: 9 })).created).toBe(false); // the first one stands
    expect(await notes()).toHaveLength(1);
    ok(await cli(['chat-alert'], { at: '2026-12-02T03:00:00.000Z', score: null, failed: 4 }));
    expect(await notes()).toHaveLength(2);
    expect((await notes())[1].body).toContain('4');
    // audited as the runner
    expect((await t.pool.query(`select actor, subject, result from audit_events where action = 'evolve.chat.alert' order by id`)).rows)
      .toEqual([{ actor: 'axion-evolve', subject: AT, result: 'ok' }, { actor: 'axion-evolve', subject: '2026-12-02T03:00:00.000Z', result: 'ok' }]);
  });

  it('administrators see it, members do not; bad input is exit 2 and creates nothing', async () => {
    const mina = (await A.member('Mina')).b;
    ok(await cli(['chat-alert'], { at: AT, score: 2.9, failed: 0 }));
    const adminList = (await A.admin.req('GET', '/notifications')).body.notifications as { title: string; route?: string }[];
    expect(adminList.filter((x) => x.route === '/evolve')).toHaveLength(1);
    expect(((await mina.req('GET', '/notifications')).body.notifications as { route?: string }[]).filter((x) => x.route === '/evolve')).toHaveLength(0);
    for (const bad of [{ score: 2, failed: 0 }, { at: 'now', score: 2, failed: 0 }, { at: AT, score: 'low', failed: 0 }, { at: AT, score: 2 }, { at: AT, score: 2, failed: -1 }, { at: AT, score: 2, failed: 1.5 },
      { at: AT, score: -1, failed: 0 }, { at: AT, score: 11, failed: 0 }, { at: '2026-12-03T03:00:00.000Z', score: 2, failed: 0, extra: 1 }, 'not json', []]) {
      expect((await cli(['chat-alert'], bad)).code, JSON.stringify(bad)).toBe(2);
    }
    expect(await notes()).toHaveLength(1);
  });
});

describe('sync: the outcome counts and the chat series in the runner status', () => {
  const answer = (o: Record<string, unknown> = {}) => ({ persona: 'owner', turn: 1, question: 'What is open?', answer: 'Two missions.', score: 4, failed: false, why: 'grounded', ...o });
  const chat = (o: Record<string, unknown> = {}, answers: unknown[] = [answer()]) => ({
    series: [{ day: '2026-12-01', score: 4.2, failed: 0 }], last: { at: '2026-12-01T03:00:00.000Z', score: 4.2, failed: 0, answers, ...o },
  });
  const outcomes = { kept: 5, reverted: 1, error: 0, skipped: 2, sinceDays: 7 };

  it('a status without the new fields (an older runner) and with them are both stored as sent; the next one replaces the whole status', async () => {
    expect(ok(await cli(['sync'], { changes: [], runner: runner() }))).toEqual({ ok: true, upserted: 0, skipped: 0 });
    expect(await readRunnerStatus(t.pool, TENANT)).not.toHaveProperty('outcomes');
    expect(await readRunnerStatus(t.pool, TENANT)).not.toHaveProperty('chat');
    ok(await cli(['sync'], { changes: [], runner: runner({ outcomes, chat: chat() }) }));
    const st = await readRunnerStatus(t.pool, TENANT);
    expect(st?.outcomes).toEqual(outcomes);
    expect(st?.chat).toEqual(chat());
    // outcomes alone, chat alone, both fine
    ok(await cli(['sync'], { changes: [], runner: runner({ outcomes }) }));
    expect(await readRunnerStatus(t.pool, TENANT)).not.toHaveProperty('chat');
    ok(await cli(['sync'], { changes: [], runner: runner({ chat: { series: [], last: null } }) }));
    expect((await readRunnerStatus(t.pool, TENANT))?.chat).toEqual({ series: [], last: null });
    ok(await cli(['sync'], { changes: [], runner: runner() }));
    expect(await readRunnerStatus(t.pool, TENANT)).not.toHaveProperty('outcomes');
    // a score may be null (a failed judge); an old attack-counts payload is still accepted next to the new fields
    ok(await cli(['sync'], { changes: [], runner: runner({ attacks: { survived: 1, defect: 0, invalid: 0, error: 0, sinceDays: 7 }, outcomes,
      chat: { series: [{ day: '2026-12-01', score: null, failed: 2 }], last: { at: '2026-12-01T03:00:00.000Z', score: 3, failed: 1, answers: [answer({ score: null, failed: true })] } } }) }));
    // nothing scored at all (every judge failed): last.score is null too, the sync still goes through
    ok(await cli(['sync'], { changes: [], runner: runner({ chat: chat({ score: null, failed: 3 }, [answer({ score: null, failed: true })]) }) }));
  });

  it('the bounds: 9 answers, 30 series points, texts within MEASURE_BOUNDS are accepted, one over is exit 2 and nothing is written', async () => {
    const B = MEASURE_BOUNDS;
    ok(await cli(['sync'], { changes: [], runner: runner({ streak: 1 }) }));
    const nine = Array.from({ length: 9 }, (_, i) => answer({ turn: (i % 3) + 1, persona: `p${Math.floor(i / 3)}` }));
    const series30 = Array.from({ length: 30 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, score: 4, failed: 0 }));
    ok(await cli(['sync'], { changes: [], runner: runner({ streak: 2, outcomes, chat: { series: series30, last: { at: '2026-12-01T03:00:00.000Z', score: 4, failed: 0, answers: nine } } }) }));
    ok(await cli(['sync'], { changes: [], runner: runner({ streak: 3, outcomes, chat: chat({}, [answer({ question: 'q'.repeat(B.question), answer: 'a'.repeat(B.answer), why: 'w'.repeat(B.why) })]) }) }));
    const over: [string, unknown][] = [
      ['10 answers', chat({}, [...nine, answer()])], ['31 series points', { ...chat(), series: [...series30, { day: '2026-12-01', score: 4, failed: 0 }] }],
      ['long question', chat({}, [answer({ question: 'q'.repeat(B.question + 1) })])], ['long answer', chat({}, [answer({ answer: 'a'.repeat(B.answer + 1) })])],
      ['long why', chat({}, [answer({ why: 'w'.repeat(B.why + 1) })])], ['long persona', chat({}, [answer({ persona: 'p'.repeat(41) })])],
      ['turn 4', chat({}, [answer({ turn: 4 })])], ['turn 0', chat({}, [answer({ turn: 0 })])], ['score 6', chat({}, [answer({ score: 6 })])], ['score 0', chat({}, [answer({ score: 0 })])],
      ['failed not boolean', chat({}, [answer({ failed: 1 })])], ['extra answer key', chat({}, [answer({ ms: 5 })])], ['missing why', chat({}, [{ persona: 'owner', turn: 1, question: 'q', answer: 'a', score: 4, failed: false }])],
      ['extra last key', chat({ extra: 1 })], ['bad last.at', chat({ at: 'soon' })], ['last.score 6', chat({ score: 6 })], ['negative failed', chat({ failed: -1 })],
      ['bad series day', { ...chat(), series: [{ day: '12-01', score: 4, failed: 0 }] }], ['bad series key', { ...chat(), series: [{ day: '2026-12-01', score: 4, failed: 0, at: 'x' }] }],
      ['series score 5.5', { ...chat(), series: [{ day: '2026-12-01', score: 5.5, failed: 0 }] }], ['no last', { series: [] }], ['no series', { last: null }], ['null chat', null],
      ['lone surrogate', chat({}, [answer({ answer: 'bad \uD83D' })])], ['NUL', chat({}, [answer({ why: 'bad \u0000' })])],
    ];
    for (const [name, c] of over) expect((await cli(['sync'], { changes: [], runner: runner({ streak: 9, chat: c }) })).code, name).toBe(2);
    for (const o of [{ ...outcomes, sinceDays: 14 }, { ...outcomes, kept: -1 }, { ...outcomes, reverted: 0.5 }, { ...outcomes, extra: 1 }, { kept: 1, reverted: 0, error: 0, sinceDays: 7 }, null]) {
      expect((await cli(['sync'], { changes: [], runner: runner({ streak: 9, outcomes: o }) })).code, JSON.stringify(o)).toBe(2);
    }
    expect((await readRunnerStatus(t.pool, TENANT))?.streak).toBe(3);
  });
});

describe('old runner bodies are still accepted (C6)', () => {
  it('step 2 to 5 bodies: file/next/progress/finish without any new field, settings-set of the old keys, sync without the new fields, a thumbs revert', async () => {
    const id = await fileOne();
    ok(await cli(['next']));
    ok(await cli(['progress', id], { by: 'engineer', text: 'working', evolve: { state: 'working', attempt: 1 } }));
    ok(await cli(['progress', id], { by: 'attacker', text: 'attack', evolve: { state: 'checking', commit: sha('a'), attack: { outcome: 'survived', files: 1, found: 0, invalid: 0 } } }));
    ok(await cli(['finish', id], { outcome: 'completed', text: 'live', evolve: { state: 'live', commit: sha('a') } }));
    ok(await cli(['settings-set'], { ideasEnabled: true, attackerEnabled: true, selfImproveEnabled: false, benchCyclesPerDay: 1 }));
    expect((await cli(['sync'], { changes: [{ commit: sha('a'), at: '2026-12-01T10:00:00.000Z', outcome: 'live', mission: id }], runner: runner({ attacks: { survived: 1, defect: 0, invalid: 0, error: 0, sinceDays: 7 } }) })).out)
      .toEqual({ ok: true, upserted: 1, skipped: 0 });
    ok(await cli(['file', '--origin', 'revert', '--of', id, '--commit', sha('a'), '--by', A.adminId]));
    expect((await pres(id)).evolve).not.toHaveProperty('outcome');
    expect(ok(await cli(['config'])).settings).toMatchObject({ ideasEnabled: true, attackerEnabled: true, outcomeEnabled: false, chatCheckEnabled: false });
  });
});

describe('the e2e outcome fixture', () => {
  it('refuses a database that is not an e2e one, before it connects', () => {
    for (const url of [TEST_DB(), '']) {
      const r = spawnSync('node', ['--import', 'tsx', 'src/cli/e2e-outcome-fixture.ts', 'M-1'], {
        cwd: SERVER, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', E2E_DATABASE_URL: url },
      });
      expect(r.status, r.stderr.slice(0, 300)).not.toBe(0);
      expect(r.stderr).toContain('E2E_DATABASE_URL must point at axion_e2e');
      expect(r.stdout).toBe('');
    }
  });
});

describe('next --revert-only (ruling T4b-C7: a revert is exempt from the day cap)', () => {
  it('claims a revert mission or nothing; plain next is unchanged; any other argument is exit 2', async () => {
    const owner = await fileOne('Add a filter.');
    expect(ok(await cli(['next', '--revert-only'])).mission).toBeNull();
    const L = await liveOne(sha('a'), 'Calm the colours');
    const R = ok<{ id: string }>(await cli(['file', '--origin', 'revert', '--of', L, '--commit', sha('a'), '--by-system', 'evolve-outcome', '--why', 'slower'])).id;
    expect(ok<{ mission: Record<string, any> }>(await cli(['next', '--revert-only'])).mission).toMatchObject({ id: R, origin: 'revert', revertOf: { mission: L, commit: sha('a') } });
    // only the owner mission is left: --revert-only claims nothing, plain next claims it
    expect(ok(await cli(['next', '--revert-only'])).mission).toBeNull();
    expect((await pres(owner)).evolve).toBeUndefined();
    expect(ok<{ mission: Record<string, any> }>(await cli(['next'])).mission).toMatchObject({ id: owner, origin: 'owner' });
    for (const bad of [['next', '--revert'], ['next', '--revert-only', 'x'], ['next', 'M-1']]) expect((await cli(bad)).code, bad.join(' ')).toBe(2);
  });
});
