import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { seedStrategy, insertCandidate, decideStrategy, startBenchRun, recordBenchResult, endBenchRun, hasSettingsRow } from '../src/evolve-loop/store.ts';

// Evolution step 4, task 1: the admin API of the strategy (GET /evolve/strategies, GET /evolve/bench-runs, the rollback) and the settings fields.
let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const HOUR = 3_600_000;

async function setup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  const A = await withAdmin(t.app);
  const mina = await A.member('Mina');
  return { A, mina: mina.b };
}
const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const states = async () => (await t.pool.query('select version, state from evolve_strategies order by version')).rows.map((r) => `v${r.version}:${r.state}`);
const lastRollback = async () => (await t.pool.query('select last_rollback_at from evolve_settings where tenant_id = $1', [TENANT])).rows[0]?.last_rollback_at ?? null;
const cand = (parentVersion: number) =>
  tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion, engineerGuidance: `From v${parentVersion}.`, ideaGuidance: G.ideaGuidance, rationale: 'r', proposedBy: 'gm' })).then((v) => v!);
/** a promotion is benched against the active at that time (S7-R8) */
const decide = async (version: number, state: 'active' | 'refused') => {
  const against = (await t.pool.query(`select version from evolve_strategies where state = 'active'`)).rows[0]?.version as number | undefined;
  return tx(t.pool, (c) => decideStrategy(c, TENANT, { version, state, reason: state === 'active' ? 'train +1' : 'train -1', bench: null, againstVersion: against, now: Date.now() }));
};
const BENCH = { benchBase: BASE, trainSolved: 1, trainTotal: 2, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 0, runIds: [] };
/** v1 seed → retired, v2 refused, v3 promoted (active) → retired by v4 (active) */
async function history() {
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
  const v2 = await cand(1); await decide(v2, 'refused');
  const v3 = await cand(1); await decide(v3, 'active');
  const v4 = await cand(3); await decide(v4, 'active');
  expect(await states()).toEqual(['v1:retired', 'v2:refused', 'v3:retired', 'v4:active']);
}

describe('GET /evolve/strategies', () => {
  it('newest first, with which versions a rollback may pick', async () => {
    const { A } = await setup();
    expect((await A.admin.req('GET', '/evolve/strategies')).body).toEqual([]);
    await history();
    const r = await A.admin.req('GET', '/evolve/strategies');
    expect(r.status).toBe(200);
    expect(r.body.map((s: { version: number; state: string; canActivate: boolean }) => [s.version, s.state, s.canActivate]))
      .toEqual([[4, 'active', false], [3, 'retired', true], [2, 'refused', false], [1, 'retired', true]]);
    expect(r.body[3]).toMatchObject({ proposedBy: 'seed', parentVersion: null, ...G });
  });
});

describe('POST /evolve/strategies/:version/activate (the rollback)', () => {
  it('rollback only to previously active: refused → 400 and nothing changes; retired → 200 and last_rollback_at set; unknown → 404; active → 400', async () => {
    const { A } = await setup();
    await history();
    const refused = await A.admin.req('POST', '/evolve/strategies/2/activate');
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('NEVER_ACTIVE');
    expect(await states()).toEqual(['v1:retired', 'v2:refused', 'v3:retired', 'v4:active']);
    expect(await hasSettingsRow(t.pool, TENANT)).toBe(false);
    expect((await A.admin.req('POST', '/evolve/strategies/4/activate')).body.code).toBe('ALREADY_ACTIVE');
    expect((await A.admin.req('POST', '/evolve/strategies/9/activate')).status).toBe(404);
    expect((await A.admin.req('POST', '/evolve/strategies/x/activate')).status).toBe(404);
    expect(await lastRollback()).toBeNull();

    const before = Date.now();
    const ok = await A.admin.req('POST', '/evolve/strategies/3/activate');
    expect(ok.status).toBe(200);
    expect(ok.body.strategy).toMatchObject({ version: 3, state: 'active', canActivate: false, decisionReason: 'rolled back to this version by Luca' });
    expect(await states()).toEqual(['v1:retired', 'v2:refused', 'v3:active', 'v4:retired']);
    expect(new Date(await lastRollback()).getTime()).toBeGreaterThanOrEqual(before - 5000);
    const s = (await A.admin.req('GET', '/evolve/settings')).body.settings;
    expect(s.lastRollbackAt).not.toBeNull();
    expect(s.updatedBy).toBeNull(); // a rollback is not a settings change: the pause reason keeps naming who changed the settings
    expect((await t.pool.query(`select actor, subject, detail from audit_events where action = 'evolve.strategy.activate'`)).rows)
      .toEqual([{ actor: A.adminId, subject: 'strategy-v3', detail: { version: 3, retired: 4 } }]);
    // the seed can be picked too
    expect((await A.admin.req('POST', '/evolve/strategies/1/activate')).status).toBe(200);
    expect(await states()).toEqual(['v1:active', 'v2:refused', 'v3:retired', 'v4:retired']);
  });

  it('409 while a self-improvement cycle\'s bench run is running (not a manual one, nor one a crash left behind 12 h ago)', async () => {
    const { A } = await setup();
    await history();
    await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: 'r-manual', strategyVersion: 4, split: 'train', benchBase: BASE, purpose: 'manual' }));
    await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: 'r-old', strategyVersion: 4, split: 'train', benchBase: BASE, purpose: 'cycle' }));
    await t.pool.query(`update evolve_bench_runs set started_at = now() - interval '13 hours' where id = 'r-old'`);
    await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: 'r-cycle', strategyVersion: 4, split: 'train', benchBase: BASE, purpose: 'cycle' }));
    const busy = await A.admin.req('POST', '/evolve/strategies/3/activate');
    expect(busy.status).toBe(409);
    expect(busy.body.code).toBe('BENCH_RUNNING');
    expect(await states()).toEqual(['v1:retired', 'v2:refused', 'v3:retired', 'v4:active']);
    expect(await lastRollback()).toBeNull();
    await tx(t.pool, (c) => endBenchRun(c, TENANT, { runId: 'r-cycle', state: 'stopped', solved: 0, total: 0, engineerSeconds: 0 }));
    expect((await A.admin.req('POST', '/evolve/strategies/3/activate')).status).toBe(200);
  });

  it('no promotion within 24 h of a rollback: strategy-decide 1 h after is refused with "cooling-off" and writes nothing; a refusal still goes through', async () => {
    const { A } = await setup();
    await history();
    expect((await A.admin.req('POST', '/evolve/strategies/3/activate')).status).toBe(200);
    const at = new Date(await lastRollback()).getTime();
    const v5 = await cand(3), v6 = await cand(3);
    const r = await cli(['strategy-decide'], { version: v5, state: 'active', reason: 'train +2', bench: { ...BENCH, againstVersion: 3 } }, at + HOUR);
    expect(r.code).toBe(1);
    expect(r.out.error).toBe('cooling_off');
    expect(String(r.out.reason)).toContain('cooling-off');
    expect(await states()).toEqual(['v1:retired', 'v2:refused', 'v3:active', 'v4:retired', 'v5:candidate', 'v6:candidate']);
    expect((await cli(['strategy-decide'], { version: v6, state: 'refused', reason: 'train -1', bench: null }, at + HOUR)).code).toBe(0);
    // 25 h after the rollback the promotion goes through
    expect(await cli(['strategy-decide'], { version: v5, state: 'active', reason: 'train +2', bench: { ...BENCH, againstVersion: 3 } }, at + 25 * HOUR))
      .toEqual({ code: 0, out: { ok: true, version: v5, state: 'active', retired: 3 } });
  });
});

describe('GET /evolve/bench-runs', () => {
  it('the latest 30, newest first; per-task results for train runs only, holdout runs aggregates only', async () => {
    const { A } = await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    for (let i = 0; i < 32; i++) {
      const split = i === 31 ? 'holdout' : 'train';
      await tx(t.pool, async (c) => {
        await startBenchRun(c, TENANT, { id: `r-${i}`, strategyVersion: 1, split, benchBase: BASE, purpose: i % 2 ? 'manual' : 'cycle' });
        await recordBenchResult(c, TENANT, { runId: `r-${i}`, taskId: 'T-secret-holdout', solved: true, failedStep: null, engineerSeconds: 10, filesChanged: 1 });
        await endBenchRun(c, TENANT, { runId: `r-${i}`, state: 'done', solved: 1, total: 1, engineerSeconds: 10 });
      });
      await t.pool.query(`update evolve_bench_runs set started_at = now() - make_interval(mins => $2) where id = $1`, [`r-${i}`, 100 - i]);
    }
    const r = await A.admin.req('GET', '/evolve/bench-runs');
    expect(r.status).toBe(200);
    expect(r.body).toHaveLength(30);
    expect(r.body[0]).toMatchObject({ id: 'r-31', split: 'holdout', results: null, solved: 1, total: 1 });
    expect(JSON.stringify(r.body[0])).not.toContain('T-secret-holdout');
    expect(r.body[1]).toMatchObject({ id: 'r-30', split: 'train', results: [{ taskId: 'T-secret-holdout', solved: true }] });
    expect(r.body.at(-1).id).toBe('r-2');
  });
});

describe('PUT /evolve/settings: the step 4 fields', () => {
  it('selfImproveEnabled and benchCyclesPerDay 0..20 are stored; 21 or a lastRollbackAt key → 400', async () => {
    const { A } = await setup();
    const g = await A.admin.req('GET', '/evolve/settings');
    expect(g.body.settings).toMatchObject({ selfImproveEnabled: false, benchCyclesPerDay: 1, lastRollbackAt: null });
    const p = await A.admin.req('PUT', '/evolve/settings', { selfImproveEnabled: true, benchCyclesPerDay: 0 });
    expect(p.status).toBe(200);
    expect(p.body.settings).toMatchObject({ selfImproveEnabled: true, benchCyclesPerDay: 0, updatedBy: A.adminId });
    for (const b of [{ benchCyclesPerDay: 21 }, { benchCyclesPerDay: -1 }, { benchCyclesPerDay: 1.5 }, { lastRollbackAt: null }, { selfImproveEnabled: 'yes' }]) {
      expect((await A.admin.req('PUT', '/evolve/settings', b)).status, JSON.stringify(b)).toBe(400);
    }
    expect((await A.admin.req('GET', '/evolve/settings')).body.settings).toMatchObject({ selfImproveEnabled: true, benchCyclesPerDay: 0 });
  });
});

describe('administrators only', () => {
  it('a member gets 403 on all three routes and nothing changes', async () => {
    const { mina } = await setup();
    await history();
    for (const [m, u] of [['GET', '/evolve/strategies'], ['GET', '/evolve/bench-runs'], ['POST', '/evolve/strategies/3/activate']] as const) {
      const r = await mina.req(m, u);
      expect(r.status, `${m} ${u}`).toBe(403);
      expect(r.body.code).toBe('FORBIDDEN');
    }
    expect(await states()).toEqual(['v1:retired', 'v2:refused', 'v3:retired', 'v4:active']);
    expect(await lastRollback()).toBeNull();
  });
});
