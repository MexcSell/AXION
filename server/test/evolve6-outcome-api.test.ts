import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, makeSchema, withAdmin, type TestApp, type Browser } from './helpers.ts';
import { tx } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { lintMigration } from './migration-lint.ts';
import { upsertChanges, hasSettingsRow, readSettings, strategyEvidence, OUTCOME_VERDICTS, OUTCOME_RULES, OUTCOME_DEMOS } from '../src/evolve-loop/store.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { EVOLVE_VERDICTS, EVOLVE_OUTCOME_RULES, EVOLVE_OUTCOME_DEMOS, EVOLVE_CHAT_BOUNDS, type EvolveOutcomeRecord, type EvolveRunnerStatus } from '../../shared/contracts/src/evolve-loop.ts';
import { MEASURE_BOUNDS } from '../../evolve/guard/measure-types.ts';
import type { EvolveInfo } from '../../web/src/data/types.ts';
import { check } from './contracts/validate.ts';
import { evolveScorecard, evolveSettingsBody } from './contracts/validators.ts';

// Evolution step 6, task 5: migration 0069 (the two outcome switches), Settings › Evolution through the admin API, and the outcome record and the
// revert details on the scorecard's changes (S6-P3, S6-P15: taken from the mission record, only on the row of the mission's current live commit).
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0069_evolve_outcome.up.sql', DOWN = '0069_evolve_outcome.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const AO = new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']);
const TENANT = 't-1';
const sha = (c: string) => c.repeat(40);
let n = 0;
const key = () => ({ 'idempotency-key': 'evo6-' + Date.now() + '-' + n++ });

// the web copy of the outcome record is the contract's (tsc fails here when one side drifts)
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _pins: [Same<NonNullable<EvolveInfo['outcome']>, EvolveOutcomeRecord>] = [true];
void _pins;

let t: TestApp | undefined;
let schemaDrop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await t?.close(); t = undefined;
  await schemaDrop?.(); schemaDrop = undefined;
});
async function setup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  return withAdmin(t.app);
}
const app = () => t!;
const cli = (argv: string[], stdin?: unknown) => runCli(argv, { pool: app().pool, stdin: async () => (stdin === undefined ? '' : JSON.stringify(stdin)) });
const colExists = async (pool: { query: (q: string) => Promise<{ rowCount: number | null }> }, col: string) =>
  (await pool.query(`select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'evolve_settings' and column_name = '${col}'`)).rowCount === 1;

describe('migration 0069', () => {
  it('is expand-only: exactly the one alter with two add columns with defaults; the down file drops only those columns', () => {
    expect(statements(read(UP))).toEqual(['alter table evolve_settings add column outcome_enabled boolean not null default false, add column chat_check_enabled boolean not null default false']);
    expect(read(UP)).not.toMatch(/\b(drop|rename|alter column)\b/i);
    expect(statements(read(DOWN))).toEqual(['alter table evolve_settings drop column if exists outcome_enabled, drop column if exists chat_check_enabled']);
  });

  it('passes the c80 lint', () => {
    expect(lintMigration({ name: '0069_evolve_outcome', up: read(UP), down: read(DOWN) }, AO)).toEqual([]);
  });

  it('the down file works (and re-runs), and up again restores the columns; an old-image insert gets the defaults (both off)', async () => {
    const s = await makeSchema();
    schemaDrop = s.drop;
    expect(await colExists(s.pool, 'outcome_enabled')).toBe(true);
    expect(await colExists(s.pool, 'chat_check_enabled')).toBe(true);
    // the step 5 image writes evolve_settings without the new columns: both switches are off (S6-R7)
    await s.pool.query(`insert into evolve_settings (tenant_id, attacker_enabled) values ($1, true)`, [TENANT]);
    expect(await readSettings(s.pool, TENANT)).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: false, attackerEnabled: true });
    expect(await migrate(s.pool, 'down', 68)).toBe(68);
    expect(await colExists(s.pool, 'outcome_enabled')).toBe(false);
    expect(await colExists(s.pool, 'chat_check_enabled')).toBe(false);
    // the step 5 columns and the row are kept
    expect((await s.pool.query(`select attacker_enabled, self_improve_enabled from evolve_settings where tenant_id = $1`, [TENANT])).rows).toEqual([{ attacker_enabled: true, self_improve_enabled: false }]);
    await s.pool.query(read(DOWN)); // re-runnable
    await migrate(s.pool, 'up');
    expect(await colExists(s.pool, 'outcome_enabled')).toBe(true);
    expect(await colExists(s.pool, 'chat_check_enabled')).toBe(true);
    expect(await readSettings(s.pool, TENANT)).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: false, attackerEnabled: true });
  });
});

describe('Settings › Evolution: the outcome switches', () => {
  it('both off by default; PUT round-trips each, leaves the rest alone and is audited; a non-boolean is 400', async () => {
    const A = await setup();
    const g = await A.admin.req('GET', '/evolve/settings');
    expect(g.status).toBe(200);
    expect(g.body.settings).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: false });
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
    const on = await A.admin.req('PUT', '/evolve/settings', { outcomeEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body.settings).toMatchObject({ outcomeEnabled: true, chatCheckEnabled: false, attackerEnabled: false, ideasEnabled: false });
    expect((await A.admin.req('PUT', '/evolve/settings', { chatCheckEnabled: true })).body.settings).toMatchObject({ outcomeEnabled: true, chatCheckEnabled: true });
    // another field alone keeps both switches
    expect((await A.admin.req('PUT', '/evolve/settings', { ideasEnabled: true })).body.settings).toMatchObject({ outcomeEnabled: true, chatCheckEnabled: true, ideasEnabled: true });
    expect((await A.admin.req('PUT', '/evolve/settings', { outcomeEnabled: false, chatCheckEnabled: false })).body.settings).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: false, ideasEnabled: true });
    const audits = (await app().pool.query(`select detail from audit_events where action = 'evolve.settings' order by id`)).rows.map((r) => r.detail);
    expect(audits).toEqual([{ outcomeEnabled: true }, { chatCheckEnabled: true }, { ideasEnabled: true }, { outcomeEnabled: false, chatCheckEnabled: false }]);
    for (const body of [{ outcomeEnabled: 'yes' }, { chatCheckEnabled: 1 }, { outcomeEnabled: null }, { chatCheckEnabled: null }]) {
      const r = await A.admin.req('PUT', '/evolve/settings', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    // the CLI reads the same columns
    expect((await cli(['config'])).out.settings).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: false });
  });

  it('admin only: a member gets 403 on GET and PUT, and nothing is written', async () => {
    const A = await setup();
    const mina = (await A.member('Mina')).b;
    expect((await mina.req('PUT', '/evolve/settings', { outcomeEnabled: true })).status).toBe(403);
    expect((await mina.req('PUT', '/evolve/settings', { chatCheckEnabled: true })).status).toBe(403);
    expect((await mina.req('GET', '/evolve/settings')).status).toBe(403);
    expect(await hasSettingsRow(app().pool, TENANT)).toBe(false);
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings).toMatchObject({ outcomeEnabled: false, chatCheckEnabled: false });
  });

  it('the runner status with and without the outcome counts and the chat series', async () => {
    const A = await setup();
    const runner = (o: Partial<EvolveRunnerStatus> = {}): EvolveRunnerStatus => ({
      at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 1,
      limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null, ...o,
    });
    expect((await cli(['sync'], { changes: [], runner: runner() })).code).toBe(0);
    let g = await A.admin.req('GET', '/evolve/settings');
    expect(g.body.runner).not.toHaveProperty('outcomes');
    expect(g.body.runner).not.toHaveProperty('chat');
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
    const outcomes = { kept: 5, reverted: 1, error: 1, skipped: 2, sinceDays: 7 as const };
    const chat = { series: [{ day: '2026-12-01', score: 4.2, failed: 0 }, { day: '2026-12-02', score: null, failed: 1 }],
      last: { at: '2026-12-02T03:00:00.000Z', score: 4.2, failed: 1, answers: [{ persona: 'owner', turn: 1 as const, question: 'What is open?', answer: 'Two missions.', score: 4, failed: false, why: 'grounded' }] } };
    expect((await cli(['sync'], { changes: [], runner: runner({ outcomes, chat }) })).code).toBe(0);
    g = await A.admin.req('GET', '/evolve/settings');
    expect(g.body.runner.outcomes).toEqual(outcomes);
    expect(g.body.runner.chat).toEqual(chat);
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
    const sc = await A.admin.req('GET', '/evolve/scorecard');
    expect(sc.body.runner.outcomes).toEqual(outcomes);
    // a chat check that has not run yet: an empty series and no last run
    expect((await cli(['sync'], { changes: [], runner: runner({ chat: { series: [], last: null } }) })).code).toBe(0);
    g = await A.admin.req('GET', '/evolve/settings');
    expect(g.body.runner.chat).toEqual({ series: [], last: null });
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
  });
});

describe('the scorecard: the outcome check and the revert details of a change (S6-P3, S6-P15)', () => {
  /** an improve mission of the admin, given an evolve record as the runner's CLI writes it */
  async function improveMission(b: Browser, evolve: Record<string, unknown>) {
    const id = (await b.req('POST', '/missions', { text: 'Make the missions list denser.', files: [], shared: false, improve: true }, key())).body.mission.id as string;
    await app().pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb) where id = $1`,
      [id, JSON.stringify({ updatedAt: new Date().toISOString(), ...evolve })]);
    return id;
  }
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const KEPT: EvolveOutcomeRecord = { verdict: 'kept', reason: 'no difference found', numbers: { maxRatio: 1.02 }, personas: true, at: '2026-12-01T10:00:00.000Z' };
  const REVERTED: EvolveOutcomeRecord = { verdict: 'reverted', reason: 'the missions page is 2x slower', rule: 'slower', journey: 'missions', numbers: { ratio: 2 }, revert: { mission: 'M-99' }, at: '2026-12-01T10:05:00.000Z' };

  it('only the row of the mission\'s current live commit carries the outcome; none, an older row, or a malformed record is null', async () => {
    const A = await setup();
    const a = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('a'), outcome: KEPT });
    const b = await improveMission(A.admin, { state: 'rejected', attempt: 1, commit: sha('b') });
    const c = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('c'), outcome: { verdict: 'boom', reason: 'x', at: '2026-12-01T10:00:00.000Z' } });
    const d = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('d'), outcome: REVERTED });
    const e = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('9') }); // live, no outcome yet
    const f = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('8'), outcome: { verdict: 'kept', reason: 'x', numbers: { a: 'one' }, at: '2026-12-01T10:00:00.000Z' } });
    await tx(app().pool, (q) => upsertChanges(q, TENANT, [
      { commit: sha('7'), at: at(9), outcome: 'rolled_back', mission: a }, // an earlier change of mission a (another commit)
      { commit: sha('a'), at: at(5), outcome: 'live', mission: a },
      { commit: sha('b'), at: at(4), outcome: 'rejected', mission: b },
      { commit: sha('c'), at: at(3), outcome: 'live', mission: c },
      { commit: sha('d'), at: at(2), outcome: 'live', mission: d },
      { commit: sha('9'), at: at(1.5), outcome: 'live', mission: e },
      { commit: sha('8'), at: at(1.2), outcome: 'live', mission: f },
      { commit: sha('f'), at: at(1), outcome: 'live' }, // no mission
    ]));
    const r = await A.admin.req('GET', '/evolve/scorecard');
    expect(r.status).toBe(200);
    expect(check('GET /evolve/scorecard', evolveScorecard, r.body)).toEqual([]);
    const byCommit = Object.fromEntries((r.body.changes as { commit: string; outcomeCheck: unknown }[]).map((x) => [x.commit, x.outcomeCheck]));
    expect(byCommit[sha('a')]).toEqual(KEPT);
    expect(byCommit[sha('d')]).toEqual(REVERTED);
    for (const k of ['7', 'b', 'c', '9', '8', 'f']) expect(byCommit[sha(k)], k).toBeNull();
    // a re-claimed mission shows the outcome of its current commit only: the older row of the same mission (another commit) has none
    await app().pool.query(`update missions set presentation = jsonb_set(presentation, '{evolve,commit}', to_jsonb($2::text)) where id = $1`, [a, sha('6')]);
    const r2 = await A.admin.req('GET', '/evolve/scorecard');
    expect((r2.body.changes as { commit: string; outcomeCheck: unknown }[]).find((x) => x.commit === sha('a'))!.outcomeCheck).toBeNull();
  });

  it('revert.by is outcome for the outcome check\'s revert and thumbs for a voter\'s; state is the revert mission\'s evolve state; no revert is null', async () => {
    const A = await setup();
    const a = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('a') });
    const b = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('b') });
    const c = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('c') });
    await tx(app().pool, (q) => upsertChanges(q, TENANT, [
      { commit: sha('a'), at: at(3), outcome: 'live', mission: a }, { commit: sha('b'), at: at(2), outcome: 'live', mission: b }, { commit: sha('c'), at: at(1), outcome: 'live', mission: c },
    ]));
    // a revert of a: filed by the outcome check, its change waits for the owner; a revert of b: filed by a thumbs-down, not claimed yet
    const ra = (await cli(['file', '--origin', 'revert', '--of', a, '--commit', sha('a'), '--by-system', 'evolve-outcome', '--why', 'slower'])).out.id as string;
    const rb = (await cli(['file', '--origin', 'revert', '--of', b, '--commit', sha('b'), '--by', A.adminId])).out.id as string;
    await app().pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', jsonb_build_object('state', 'needs_owner', 'attempt', 1, 'updatedAt', now()::text)) where id = $1`, [ra]);
    const r = await A.admin.req('GET', '/evolve/scorecard');
    expect(check('GET /evolve/scorecard', evolveScorecard, r.body)).toEqual([]);
    const by = Object.fromEntries((r.body.changes as { commit: string; revert: unknown }[]).map((x) => [x.commit, x.revert]));
    expect(by[sha('a')]).toEqual({ mission: ra, by: 'outcome', state: 'needs_owner' });
    expect(by[sha('b')]).toEqual({ mission: rb, by: 'thumbs', state: null });
    expect(by[sha('c')]).toBeNull();
    // the thumb route's change carries the same fields
    const th = await A.admin.req('PUT', `/evolve/changes/${c}/thumb`, { vote: 'up' });
    expect(th.status).toBe(200);
    expect(th.body.change).toMatchObject({ commit: sha('c'), revert: null, outcome: 'live', outcomeCheck: null });
  });

  it('the outcome list is the same on the contract and the Guard\'s bounds', () => {
    expect([...EVOLVE_VERDICTS]).toEqual(['kept', 'reverted', 'skipped', 'error']);
    expect([...EVOLVE_OUTCOME_RULES]).toEqual(['broken', 'slower', 'console', 'chat']);
    // FW-c (M24): the store's literal copies are the contract's (the store reads them to validate a mission's outcome record)
    expect([...OUTCOME_VERDICTS]).toEqual([...EVOLVE_VERDICTS]);
    expect([...OUTCOME_RULES]).toEqual([...EVOLVE_OUTCOME_RULES]);
    expect([...OUTCOME_DEMOS]).toEqual([...EVOLVE_OUTCOME_DEMOS]);
    // the sync bounds are the Guard's MEASURE_BOUNDS (the server image has no evolve/ directory, so they are copied)
    expect(EVOLVE_CHAT_BOUNDS).toMatchObject({ question: MEASURE_BOUNDS.question, answer: MEASURE_BOUNDS.answer, why: MEASURE_BOUNDS.why });
  });
});

describe('the proposer\'s evidence carries the outcome verdict', () => {
  it('strategy-evidence: outcome is the verdict of the mission\'s record, else null (a malformed one too)', async () => {
    const A = await setup();
    const mk = async (evolve: Record<string, unknown>) => {
      const id = (await A.admin.req('POST', '/missions', { text: 'Calm the colours.', files: [], shared: false, improve: true }, key())).body.mission.id as string;
      await app().pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb) where id = $1`, [id, JSON.stringify({ updatedAt: new Date().toISOString(), attempt: 1, ...evolve })]);
      return id;
    };
    const kept = await mk({ state: 'live', commit: sha('a'), outcome: { verdict: 'kept', reason: 'fine', at: '2026-12-01T10:00:00.000Z' } });
    const rev = await mk({ state: 'live', commit: sha('b'), outcome: { verdict: 'reverted', reason: 'slow', rule: 'slower', at: '2026-12-01T10:00:00.000Z' } });
    const none = await mk({ state: 'live', commit: sha('c') });
    const odd = await mk({ state: 'live', commit: sha('d'), outcome: { verdict: 'weird' } });
    const out = await strategyEvidence(app().pool, TENANT, { since: '2020-01-01T00:00:00.000Z', exclude: [], limit: 30 });
    const by = Object.fromEntries(out.map((m) => [m.id, m.outcome]));
    expect(by).toEqual({ [kept]: 'kept', [rev]: 'reverted', [none]: null, [odd]: null });
    // through the CLI too
    const viaCli = await cli(['strategy-evidence'], { since: '2020-01-01T00:00:00.000Z', excludeMissions: [] });
    expect((viaCli.out.missions as { id: string; outcome: unknown }[]).find((m) => m.id === rev)!.outcome).toBe('reverted');
  });
});
