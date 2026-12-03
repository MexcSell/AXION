import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, makeSchema, withAdmin, type TestApp, type Browser } from './helpers.ts';
import { tx } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { lintMigration } from './migration-lint.ts';
import { upsertChanges, hasSettingsRow, readSettings, ATTACK_OUTCOMES } from '../src/evolve-loop/store.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { EVOLVE_ATTACK_OUTCOMES, type EvolveAttack, type EvolveRunnerStatus } from '../../shared/contracts/src/evolve-loop.ts';
import type { EvolveInfo } from '../../web/src/data/types.ts';
import { check } from './contracts/validate.ts';
import { evolveScorecard, evolveSettingsBody } from './contracts/validators.ts';

// Evolution step 5, task 2: migration 0068 (the Attacker switch), Settings › Evolution through the admin API, and the attack record on the
// scorecard's changes (P4: taken from the mission record, only on the row of the mission's current change).
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0068_evolve_attacker.up.sql', DOWN = '0068_evolve_attacker.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const AO = new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']);
const TENANT = 't-1';
const sha = (c: string) => c.repeat(40);
let n = 0;
const key = () => ({ 'idempotency-key': 'evo5-' + Date.now() + '-' + n++ });

// the web copy of the attack record is the contract's (tsc fails here when one side drifts)
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _pins: [Same<NonNullable<EvolveInfo['attack']>, EvolveAttack>] = [true];
void _pins;

let t: TestApp | undefined;
let schemaDrop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await t?.close(); t = undefined;
  await schemaDrop?.(); schemaDrop = undefined;
});
async function setup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  const A = await withAdmin(t.app);
  return A;
}
const app = () => t!;
const cli = (argv: string[], stdin?: unknown) => runCli(argv, { pool: app().pool, stdin: async () => (stdin === undefined ? '' : JSON.stringify(stdin)) });
const colExists = async (pool: { query: (q: string) => Promise<{ rowCount: number | null }> }) =>
  (await pool.query(`select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'evolve_settings' and column_name = 'attacker_enabled'`)).rowCount === 1;

describe('migration 0068', () => {
  it('is expand-only: exactly the one add column with a default; the down file drops only that column', () => {
    expect(statements(read(UP))).toEqual(['alter table evolve_settings add column attacker_enabled boolean not null default false']);
    expect(read(UP)).not.toMatch(/\b(drop|rename|alter column)\b/i);
    expect(statements(read(DOWN))).toEqual(['alter table evolve_settings drop column if exists attacker_enabled']);
  });

  it('passes the c80 lint', () => {
    expect(lintMigration({ name: '0068_evolve_attacker', up: read(UP), down: read(DOWN) }, AO)).toEqual([]);
  });

  it('the down file works (and re-runs), and up again restores the column; an old-image insert gets the default (off)', async () => {
    const s = await makeSchema();
    schemaDrop = s.drop;
    expect(await colExists(s.pool)).toBe(true);
    // the step 4 image writes evolve_settings without the new column: the default is the Attacker off (S5-R7)
    await s.pool.query(`insert into evolve_settings (tenant_id, ideas_enabled) values ($1, true)`, [TENANT]);
    expect((await readSettings(s.pool, TENANT)).attackerEnabled).toBe(false);
    expect(await migrate(s.pool, 'down', 67)).toBe(67);
    expect(await colExists(s.pool)).toBe(false);
    // the step 4 columns and the row are kept
    expect((await s.pool.query(`select ideas_enabled, self_improve_enabled from evolve_settings where tenant_id = $1`, [TENANT])).rows).toEqual([{ ideas_enabled: true, self_improve_enabled: false }]);
    await s.pool.query(read(DOWN)); // re-runnable
    await migrate(s.pool, 'up');
    expect(await colExists(s.pool)).toBe(true);
    expect((await readSettings(s.pool, TENANT)).attackerEnabled).toBe(false);
  });
});

describe('Settings › Evolution: the Attacker switch', () => {
  it('off by default; PUT round-trips it, leaves the rest alone and is audited; a non-boolean is 400', async () => {
    const A = await setup();
    const g = await A.admin.req('GET', '/evolve/settings');
    expect(g.status).toBe(200);
    expect(g.body.settings.attackerEnabled).toBe(false);
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
    const on = await A.admin.req('PUT', '/evolve/settings', { attackerEnabled: true });
    expect(on.status).toBe(200);
    expect(on.body.settings).toMatchObject({ attackerEnabled: true, ideasEnabled: false, selfImproveEnabled: false, changesPerDay: 48 });
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings.attackerEnabled).toBe(true);
    // another field alone keeps the switch
    expect((await A.admin.req('PUT', '/evolve/settings', { ideasEnabled: true })).body.settings).toMatchObject({ attackerEnabled: true, ideasEnabled: true });
    expect((await A.admin.req('PUT', '/evolve/settings', { attackerEnabled: false })).body.settings).toMatchObject({ attackerEnabled: false, ideasEnabled: true });
    const audits = (await app().pool.query(`select detail from audit_events where action = 'evolve.settings' order by id`)).rows.map((r) => r.detail);
    expect(audits).toEqual([{ attackerEnabled: true }, { ideasEnabled: true }, { attackerEnabled: false }]);
    for (const body of [{ attackerEnabled: 'yes' }, { attackerEnabled: 1 }, { attackerEnabled: null }]) {
      const r = await A.admin.req('PUT', '/evolve/settings', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    // the CLI reads the same column
    expect((await cli(['config'])).out.settings).toMatchObject({ attackerEnabled: false });
  });

  it('admin only: a member gets 403 on GET and PUT, and nothing is written', async () => {
    const A = await setup();
    const mina = (await A.member('Mina')).b;
    expect((await mina.req('PUT', '/evolve/settings', { attackerEnabled: true })).status).toBe(403);
    expect((await mina.req('GET', '/evolve/settings')).status).toBe(403);
    expect(await hasSettingsRow(app().pool, TENANT)).toBe(false);
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings.attackerEnabled).toBe(false);
  });

  it('the runner status with and without the 7-day attack counts', async () => {
    const A = await setup();
    const runner = (o: Partial<EvolveRunnerStatus> = {}): EvolveRunnerStatus => ({
      at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 1,
      limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null, ...o,
    });
    expect((await cli(['sync'], { changes: [], runner: runner() })).code).toBe(0);
    let g = await A.admin.req('GET', '/evolve/settings');
    expect(g.body.runner).not.toHaveProperty('attacks');
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
    const attacks = { survived: 3, defect: 1, invalid: 2, error: 0, sinceDays: 7 as const };
    expect((await cli(['sync'], { changes: [], runner: runner({ attacks }) })).code).toBe(0);
    g = await A.admin.req('GET', '/evolve/settings');
    expect(g.body.runner.attacks).toEqual(attacks);
    expect(check('GET /evolve/settings', evolveSettingsBody, g.body)).toEqual([]);
    const sc = await A.admin.req('GET', '/evolve/scorecard');
    expect(sc.body.runner.attacks).toEqual(attacks);
  });
});

describe('the scorecard: the attack chip of a change (P4)', () => {
  /** an improve mission of the admin, given an evolve record as the runner's CLI writes it */
  async function improveMission(b: Browser, evolve: Record<string, unknown>) {
    const id = (await b.req('POST', '/missions', { text: 'Make the missions list denser.', files: [], shared: false, improve: true }, key())).body.mission.id as string;
    await app().pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb) where id = $1`,
      [id, JSON.stringify({ updatedAt: new Date().toISOString(), ...evolve })]);
    return id;
  }
  const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

  it('only the row of the mission\'s current commit carries the attack; none, or a malformed record, is null; attempt: the record\'s, else the mission\'s, never 0', async () => {
    const A = await setup();
    const survived = { outcome: 'survived', files: 2, found: 0, invalid: 0 };
    const a = await improveMission(A.admin, { state: 'live', attempt: 2, commit: sha('a'), attack: survived });
    const b = await improveMission(A.admin, { state: 'rejected', attempt: 1, commit: sha('b') });
    const c = await improveMission(A.admin, { state: 'live', attempt: 1, commit: sha('c'), attack: { outcome: 'boom', files: 1, found: 0, invalid: 0 } });
    // S5-R13: the record's own attempt wins over the mission's
    const d = await improveMission(A.admin, { state: 'live', attempt: 2, commit: sha('d'), attack: { outcome: 'invalid', files: 1, found: 0, invalid: 1, attempt: 1 } });
    // no attempt on the record and none valid on the mission: null, never 0
    const g = await improveMission(A.admin, { state: 'live', attempt: 0, commit: sha('9'), attack: { outcome: 'error', files: 1, found: 0, invalid: 0 } });
    await tx(app().pool, (q) => upsertChanges(q, TENANT, [
      { commit: sha('e'), at: at(9), outcome: 'rolled_back', mission: a }, // an earlier change of mission a (another commit)
      { commit: sha('a'), at: at(5), outcome: 'live', mission: a },
      { commit: sha('b'), at: at(4), outcome: 'rejected', mission: b },
      { commit: sha('c'), at: at(3), outcome: 'live', mission: c },
      { commit: sha('d'), at: at(2), outcome: 'live', mission: d },
      { commit: sha('9'), at: at(1.5), outcome: 'live', mission: g },
      { commit: sha('f'), at: at(1), outcome: 'live' }, // no mission
    ]));
    const r = await A.admin.req('GET', '/evolve/scorecard');
    expect(r.status).toBe(200);
    expect(check('GET /evolve/scorecard', evolveScorecard, r.body)).toEqual([]);
    const byCommit = Object.fromEntries((r.body.changes as { commit: string; attack: unknown }[]).map((x) => [x.commit, x.attack]));
    expect(byCommit[sha('a')]).toEqual({ ...survived, attempt: 2 }); // a record without attempt (before S5-R13): the mission's
    expect(byCommit[sha('e')]).toBeNull();
    expect(byCommit[sha('b')]).toBeNull();
    expect(byCommit[sha('c')]).toBeNull();
    expect(byCommit[sha('d')]).toEqual({ outcome: 'invalid', files: 1, found: 0, invalid: 1, attempt: 1 });
    expect(byCommit[sha('9')]).toEqual({ outcome: 'error', files: 1, found: 0, invalid: 0, attempt: null });
    expect(byCommit[sha('f')]).toBeNull();
  });

  it('the outcome list is the same on the store and the contract', () => {
    expect([...ATTACK_OUTCOMES]).toEqual([...EVOLVE_ATTACK_OUTCOMES]);
  });
});
