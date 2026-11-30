import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, TEST_DB, type TestApp } from './helpers.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { readRunnerStatus } from '../src/evolve-loop/store.ts';

// Evolution step 5, task 2: the mission CLI's step 5 fields: `settings-set` / `config` attackerEnabled, the evolve patch field `attack`
// (progress, finish) and the 7-day counts in `sync`'s runner status. Every one is optional on input, so an older runner keeps working.
let t: TestApp;
let A: Awaited<ReturnType<typeof withAdmin>>;
const TENANT = 't-1';
const NOTE = 'set from the host by Claude Code';
const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..');

beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  A = await withAdmin(t.app);
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const evolveOf = async (id: string) => (await t.pool.query('select presentation from missions where id=$1', [id])).rows[0].presentation.evolve as Record<string, any>;
/** an improve mission filed and claimed (evolve.state claimed, attempt 1) */
async function claimed() {
  const id = ok<{ id: string }>(await cli(['file', '--owner', 'Luca', '--text', 'Make the missions list denser.'])).id;
  expect(ok<{ mission: { id: string } }>(await cli(['next'])).mission.id).toBe(id);
  return id;
}
const ATTACK = { outcome: 'survived', files: 2, found: 0, invalid: 0 };
const runner = (o: Record<string, unknown> = {}) => ({
  at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 2,
  limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null, ...o,
});

describe('settings-set and config: attackerEnabled', () => {
  it('settings-set turns the Attacker on and off, config reports it, and it is audited with the host note', async () => {
    expect(ok(await cli(['config'])).settings).toBeNull(); // no row yet: the defaults (the runner reads the Attacker as off)
    expect(ok(await cli(['settings-set'], { attackerEnabled: true })).settings).toMatchObject({ attackerEnabled: true, ideasEnabled: false });
    expect(ok(await cli(['config'])).settings).toMatchObject({ attackerEnabled: true });
    // the brake's write (S5-R5): off again; another field alone leaves it as it is
    expect(ok(await cli(['settings-set'], { attackerEnabled: false })).settings).toMatchObject({ attackerEnabled: false });
    expect(ok(await cli(['settings-set'], { ideasEnabled: true })).settings).toMatchObject({ attackerEnabled: false, ideasEnabled: true });
    expect(ok(await cli(['config'])).settings).toMatchObject({ attackerEnabled: false, ideasEnabled: true });
    const audits = (await t.pool.query(`select detail from audit_events where action = 'evolve.settings' order by id`)).rows.map((r) => r.detail);
    expect(audits).toEqual([{ attackerEnabled: true, note: NOTE }, { attackerEnabled: false, note: NOTE }, { ideasEnabled: true, note: NOTE }]);
    for (const bad of [{ attackerEnabled: 'on' }, { attackerEnabled: null }, { attackerEnabled: true, attacker: true }]) {
      expect((await cli(['settings-set'], bad)).code, JSON.stringify(bad)).toBe(2);
    }
  });
});

describe('the evolve patch field attack', () => {
  it('progress and finish store it; each attempt overwrites it; an old-shape body (no attack) is still accepted and keeps it', async () => {
    const id = await claimed();
    // an older runner: no attack field at all
    ok(await cli(['progress', id], { by: 'engineer', text: 'working', evolve: { state: 'working' } }));
    expect(await evolveOf(id)).not.toHaveProperty('attack');
    ok(await cli(['progress', id], { by: 'attacker', text: 'attack: survived', evolve: { state: 'checking', commit: 'c'.repeat(40), attack: ATTACK } }));
    expect((await evolveOf(id)).attack).toEqual(ATTACK);
    // the mission API passes it through (the mission page reads it, P4)
    expect((await A.admin.req('GET', `/missions/${id}`)).body.mission.evolve.attack).toEqual(ATTACK);
    // attempt 2 starts: `clear` removes the attempt fields, never the attack (D3); the next attack overwrites it
    ok(await cli(['progress', id], { by: 'engineer', text: 'attempt 2', evolve: { state: 'working', attempt: 2 }, clear: ['commit', 'filesChanged', 'diffStat', 'report', 'checks', 'guard', 'hits'] }));
    expect(await evolveOf(id)).toMatchObject({ attempt: 2, attack: ATTACK });
    expect(await evolveOf(id)).not.toHaveProperty('commit');
    // S5-R13: the record may carry its own attempt
    const defect = { outcome: 'defect', files: 1, found: 1, invalid: 0, attempt: 2 };
    ok(await cli(['progress', id], { by: 'attacker', text: 'attack: defect', evolve: { state: 'checking', attack: defect } }));
    expect((await evolveOf(id)).attack).toEqual(defect);
    const last = { outcome: 'missed', files: 3, found: 0, invalid: 1 };
    ok(await cli(['finish', id], { outcome: 'failed', text: 'ended after the attack', evolve: { state: 'failed', attack: last } }));
    expect(await evolveOf(id)).toMatchObject({ state: 'failed', attack: last });
  });

  it('a bad attack, or attack in `clear`, is exit 2 and writes nothing', async () => {
    const id = await claimed();
    ok(await cli(['progress', id], { by: 'attacker', text: 'attack', evolve: { state: 'checking', attack: ATTACK } }));
    const before = await evolveOf(id);
    for (const attack of [{ ...ATTACK, outcome: 'won' }, { ...ATTACK, files: -1 }, { ...ATTACK, found: 1.5 }, { ...ATTACK, invalid: 1000 }, { ...ATTACK, extra: 1 }, { ...ATTACK, attempt: 0 }, { ...ATTACK, attempt: 4 }, { ...ATTACK, attempt: 1.5 }, { ...ATTACK, attempt: '1' },
      { outcome: 'survived', files: 1, found: 0 }, 'survived', null]) {
      expect((await cli(['progress', id], { by: 'attacker', text: 'attack', evolve: { attack } })).code, JSON.stringify(attack)).toBe(2);
    }
    expect((await cli(['progress', id], { by: 'engineer', text: 'attempt 2', evolve: { attempt: 2 }, clear: ['attack'] })).code).toBe(2);
    expect(await evolveOf(id)).toEqual(before);
    // every outcome is accepted, including 4 files on a void attack (more than the 3 allowed: never a refused write)
    for (const outcome of ['survived', 'defect', 'invalid', 'error', 'skipped', 'missed']) {
      ok(await cli(['progress', id], { by: 'attacker', text: outcome, evolve: { attack: { outcome, files: 4, found: 0, invalid: 4 } } }));
      expect((await evolveOf(id)).attack.outcome).toBe(outcome);
    }
  });
});

describe('sync: the 7-day attack counts in the runner status', () => {
  it('a status without attacks (an older runner) and with them are both stored as sent', async () => {
    expect(ok(await cli(['sync'], { changes: [], runner: runner() }))).toEqual({ ok: true, upserted: 0, skipped: 0 });
    expect(await readRunnerStatus(t.pool, TENANT)).not.toHaveProperty('attacks');
    const attacks = { survived: 5, defect: 1, invalid: 2, error: 1, sinceDays: 7 };
    ok(await cli(['sync'], { changes: [], runner: runner({ attacks }) }));
    expect((await readRunnerStatus(t.pool, TENANT))?.attacks).toEqual(attacks);
    // the next status without them replaces the whole status
    ok(await cli(['sync'], { changes: [], runner: runner() }));
    expect(await readRunnerStatus(t.pool, TENANT)).not.toHaveProperty('attacks');
  });

  it('bad counts are exit 2 and write nothing', async () => {
    ok(await cli(['sync'], { changes: [], runner: runner({ streak: 1 }) }));
    const a = { survived: 1, defect: 0, invalid: 0, error: 0, sinceDays: 7 };
    for (const attacks of [{ ...a, sinceDays: 14 }, { ...a, survived: -1 }, { ...a, defect: 0.5 }, { ...a, skipped: 1 }, { survived: 1, defect: 0, invalid: 0, sinceDays: 7 }, null]) {
      expect((await cli(['sync'], { changes: [], runner: runner({ streak: 2, attacks }) })).code, JSON.stringify(attacks)).toBe(2);
    }
    expect((await readRunnerStatus(t.pool, TENANT))?.streak).toBe(1);
  });
});

describe('the e2e attacker fixture (C4)', () => {
  it('refuses a database that is not an e2e one, before it connects', () => {
    for (const url of [TEST_DB(), '']) {
      const r = spawnSync('node', ['--import', 'tsx', 'src/cli/e2e-attacker-fixture.ts', 'M-1'], {
        cwd: SERVER, encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH ?? '', E2E_DATABASE_URL: url },
      });
      expect(r.status, r.stderr.slice(0, 300)).not.toBe(0);
      expect(r.stderr).toContain('E2E_DATABASE_URL must point at axion_e2e');
      expect(r.stdout).toBe('');
    }
  });
});
