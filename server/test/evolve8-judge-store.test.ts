import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { lintMigration } from './migration-lint.ts';
import {
  seedStrategy, insertCandidate, decideStrategy, startBenchRun, endBenchRun, cachedBenchRun, benchUsage, listPopulation, setPopulationMember,
  activateStrategy, rejudgeStrategy, readSettings,
} from '../src/evolve-loop/store.ts';
import { BENCH_PURPOSES, FULL_SET_PURPOSES, EVOLVE_REJUDGE_REASON_MAX } from '../../shared/contracts/src/evolve-loop.ts';
import type { BenchPurpose, StrategyBench } from '../../shared/contracts/src/evolve-loop.ts';
import { populationBody } from './contracts/validators.ts';

// Evolution step 8, task 3: migration 0071, the bench purposes repeat and rejudge, the population's runs and means, and the re-judge write (S8-R10).
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0071_evolve_sequential.up.sql', DOWN = '0071_evolve_sequential.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const TENANT = 't-1';
const BASE = 'a'.repeat(40), BASE2 = 'b'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const HOUR = 3_600_000, DAY = 24 * HOUR;
const BENCH: StrategyBench = { benchBase: BASE, trainSolved: 7, trainTotal: 14, holdoutSolved: 4, holdoutTotal: 6, engineerSeconds: 1200, runIds: ['rj-1', 'rj-2'], againstVersion: 2, runs: 3, meanSolved: 7, againstMean: 5 };

let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
async function setup() { t = await makeTestApp({ staffingStepMs: 100_000 }); return withAdmin(t.app); }
const states = async () => (await t.pool.query('select version, state from evolve_strategies order by version')).rows.map((r) => `v${r.version}:${r.state}`);
const cand = (parentVersion: number, engineerGuidance = 'Run the typecheck before you finish.', ideaGuidance = G.ideaGuidance) =>
  tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion, engineerGuidance, ideaGuidance, rationale: 'fewer gate failures', proposedBy: 'gm' })).then((v) => v!);
/** one finished run, started `ageMs` ago */
async function run(id: string, o: { v?: number; split?: 'train' | 'holdout'; base?: string; purpose?: string; state?: string; secs?: number; ageMs?: number; task?: boolean } = {}) {
  const { v = 1, split = 'train', base = BASE, purpose = 'cycle', state = 'done', secs = 100, ageMs = 0, task = false } = o;
  await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose)
    values ($1, $2, $3, $4, $5, $6, 1, 2, $7, now() - make_interval(secs => $8), now() - make_interval(secs => $8), $9)`,
  [TENANT, id, v, split, base, state, secs, ageMs / 1000, purpose]);
  if (task) await t.pool.query(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step) values ($1, $2, 'T-1', true, null)`, [TENANT, id]);
}
const rejudge = (version: number, o: { outcome?: 'active' | 'refused'; againstVersion?: number; base?: string; reason?: string; now?: number } = {}) =>
  tx(t.pool, (c) => rejudgeStrategy(c, TENANT, { version, benchBase: o.base ?? BASE, againstVersion: o.againstVersion ?? 2, outcome: o.outcome ?? 'active', reason: o.reason ?? 'mean 7 over 3 runs; +2 over the active', bench: BENCH, now: o.now ?? Date.now() }));
const member = (version: number, inPool = true, base = BASE) => tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: base, version, inPool, reason: inPool ? 'joined' : 'evicted', fitness: 0.5, trainSolved: 7, trainTotal: 14 }));
/** everything a refusal must leave untouched */
const snapshot = async () => ({
  strategies: (await t.pool.query('select version, state, decided_at, decision_reason, bench from evolve_strategies order by version')).rows,
  population: (await t.pool.query('select * from evolve_population order by bench_base, version')).rows,
  settings: (await t.pool.query('select * from evolve_settings')).rows,
});
/** v1 seed (retired), v2 active, v3 refused; all three in the pool on BASE */
async function pool3() {
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
  const v2 = await cand(1, 'Guidance v2.'), v3 = await cand(1, 'Guidance v3.');
  await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'train +3', bench: null, againstVersion: 1, now: Date.now() }));
  await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v3, state: 'refused', reason: 'train +1 (one run)', bench: null, now: Date.now() }));
  for (const v of [1, v2, v3]) await member(v);
  return { v2, v3 };
}

describe('migration 0071', () => {
  it('0071 is expand-only and passes the c80 lint', async () => {
    const up = statements(read(UP));
    expect(up).toHaveLength(6);
    for (const s of up) expect(s, s.slice(0, 80)).toMatch(/^alter table (evolve_bench_runs (drop|add) constraint evolve_bench_runs_purpose_check|evolve_population add column (runs|mean_solved|rejudged_at|rejudge_reason)\b)/);
    expect(up.join('\n')).not.toMatch(/\b(rename|drop (table|column)|alter column|delete|update)\b/i);
    expect(lintMigration({ name: '0071_evolve_sequential', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
    // the down file removes the repeat/rejudge rows (with their results), narrows the CHECK, drops the columns, and runs again after the up file
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await run('m-repeat', { purpose: 'repeat', task: true });
    await run('m-rejudge', { purpose: 'rejudge', state: 'running', task: true });
    await run('m-cycle', { purpose: 'cycle', task: true });
    await expect(run('m-other', { purpose: 'other' })).rejects.toThrow(/evolve_bench_runs_purpose_check/);
    await t.pool.query(`insert into evolve_population (tenant_id, bench_base, version, in_pool, runs, mean_solved, rejudged_at, rejudge_reason) values ($1, $2, 1, true, 2, 6.5, now(), 'r')`, [TENANT, BASE]);
    await expect(t.pool.query(`update evolve_population set runs = 0`)).rejects.toThrow(/check/);
    await expect(t.pool.query(`update evolve_population set mean_solved = -1`)).rejects.toThrow(/check/);
    await expect(t.pool.query(`update evolve_population set rejudge_reason = $1`, ['x'.repeat(601)])).rejects.toThrow(/check/);
    await t.pool.query(read(DOWN));
    expect((await t.pool.query('select id from evolve_bench_runs order by id')).rows.map((r) => r.id)).toEqual(['m-cycle']);
    expect((await t.pool.query('select run_id from evolve_bench_results')).rows.map((r) => r.run_id)).toEqual(['m-cycle']);
    await expect(run('m-repeat-2', { purpose: 'repeat' })).rejects.toThrow(/evolve_bench_runs_purpose_check/);
    await run('m-seed', { purpose: 'seed' }); // 0070's four still hold
    await expect(t.pool.query('select runs from evolve_population')).rejects.toThrow(/does not exist/);
    expect((await t.pool.query('select count(*)::int as n from evolve_population')).rows[0].n).toBe(1);
    await t.pool.query(read(UP));
    await run('m-rejudge-2', { purpose: 'rejudge' });
    await t.pool.query(read(DOWN));
    await t.pool.query(read(DOWN)); // re-runnable
  });
});

describe('the bench purposes repeat and rejudge', () => {
  it('repeat and rejudge are bench purposes; bench-cached never returns them', async () => {
    await setup();
    expect([...BENCH_PURPOSES]).toEqual(['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge', 'screen']);
    expect([...FULL_SET_PURPOSES]).toEqual(['cycle', 'manual', 'aa', 'seed']);
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const q = { strategyVersion: 1, split: 'train' as const, benchBase: BASE, maxAgeDays: 7, now: Date.now() };
    await run('c-cycle', { purpose: 'cycle', ageMs: 2 * HOUR, task: true });
    await run('c-repeat', { purpose: 'repeat', ageMs: HOUR, task: true });
    await run('c-rejudge', { purpose: 'rejudge', ageMs: 0, task: true });
    expect((await cachedBenchRun(t.pool, TENANT, q))?.id).toBe('c-cycle');
    // only repeat/rejudge runs: nothing cached
    await t.pool.query(`delete from evolve_bench_runs where id = 'c-cycle'`);
    expect(await cachedBenchRun(t.pool, TENANT, q)).toBeNull();
    // every full-set purpose is cached (the store's literal list equals FULL_SET_PURPOSES)
    for (const [i, p] of FULL_SET_PURPOSES.entries()) {
      await run(`c-full-${p}`, { purpose: p, ageMs: (30 - i) * 60_000 });
      expect((await cachedBenchRun(t.pool, TENANT, q))?.id, p).toBe(`c-full-${p}`);
    }
  });

  it('bench-usage counts repeat and rejudge in the week and rejudge per base', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const now = Date.now();
    await run('u-repeat', { purpose: 'repeat', secs: 100, ageMs: DAY });
    await run('u-rejudge-stopped', { purpose: 'rejudge', state: 'stopped', secs: 50, ageMs: DAY });
    await run('u-rejudge-b2', { purpose: 'rejudge', secs: 70, ageMs: DAY, base: BASE2 });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE, now })).toEqual({ weekSeconds: 220, oneOffSeconds: 0, rejudgeSeconds: 50 });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE2, now })).toEqual({ weekSeconds: 220, oneOffSeconds: 0, rejudgeSeconds: 70 });
    // a rejudge run of any age and state counts toward its base's cap; outside the 7 days it leaves the week
    await run('u-rejudge-old', { purpose: 'rejudge', state: 'error', secs: 1000, ageMs: 9 * DAY });
    await run('u-repeat-old', { purpose: 'repeat', secs: 2000, ageMs: 8 * DAY });
    await run('u-rejudge-running', { purpose: 'rejudge', state: 'running', secs: 5, ageMs: HOUR });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE, now })).toEqual({ weekSeconds: 225, oneOffSeconds: 0, rejudgeSeconds: 1055 });
    expect(await benchUsage(t.pool, TENANT, { benchBase: 'c'.repeat(40), now })).toEqual({ weekSeconds: 225, oneOffSeconds: 0, rejudgeSeconds: 0 });
  });

  it('a running repeat or rejudge run blocks a rollback', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'better', bench: null, againstVersion: 1, now: Date.now() }));
    const activate = () => tx(t.pool, (c) => activateStrategy(c, TENANT, 1, { name: 'Luca' }));
    for (const purpose of ['repeat', 'rejudge'] as BenchPurpose[]) {
      await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: `busy-${purpose}`, strategyVersion: v2, split: 'train', benchBase: BASE, purpose }));
      expect((await activate()).kind, purpose).toBe('busy');
      expect(await states()).toEqual(['v1:retired', `v${v2}:active`]);
      await tx(t.pool, (c) => endBenchRun(c, TENANT, { runId: `busy-${purpose}`, state: 'done', solved: 0, total: 0, engineerSeconds: 0 }));
    }
    expect((await activate()).kind).toBe('ok');
  });
});

describe('the population: runs and means', () => {
  it('population-set stores runs and meanSolved; population-list reads the four new fields (null on an older row)', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    // an older row: written as step 7 did, without runs or meanSolved
    await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: 1, inPool: true, reason: 'seed', fitness: 0.5, trainSolved: 7, trainTotal: 14 }));
    await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: v2, inPool: true, reason: 'joined', trainSolved: 8, trainTotal: 14, runs: 3, meanSolved: 25 / 3 }));
    let members = await listPopulation(t.pool, TENANT, BASE);
    expect(members[0]).toMatchObject({ version: 1, runs: null, meanSolved: null, rejudgedAt: null, rejudgeReason: null });
    expect(members[1]).toMatchObject({ version: v2, trainSolved: 8, runs: 3, meanSolved: 25 / 3, rejudgedAt: null, rejudgeReason: null });
    // an update that names neither keeps them; one that names them replaces them
    await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: v2, inPool: true, reason: 'x', novelty: 0.4 }));
    expect((await listPopulation(t.pool, TENANT, BASE))[1]).toMatchObject({ runs: 3, meanSolved: 25 / 3, novelty: 0.4 });
    await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: 1, inPool: true, reason: 'x', runs: 2, meanSolved: 6.5 }));
    members = await listPopulation(t.pool, TENANT, BASE);
    expect(members[0]).toMatchObject({ version: 1, runs: 2, meanSolved: 6.5, trainSolved: 7 });
    expect(Object.keys(members[0]).sort()).toEqual(['engineerSeconds', 'fitness', 'inPool', 'joinedAt', 'leftAt', 'leftReason', 'meanSolved', 'novelty', 'rejudgeReason', 'rejudgedAt', 'runs', 'trainSolved', 'trainTotal', 'version']);
  });
});

describe('strategy-rejudge (S8-R10)', () => {
  it('rejudge active: the member becomes active, the old active retires, decided_at/decision_reason/bench set, rejudged_at and rejudge_reason on the row; no cooling-off starts', async () => {
    await setup();
    const { v2, v3 } = await pool3();
    await t.pool.query(`update evolve_strategies set decided_at = now() - interval '2 days' where version = $1`, [v3]);
    const r = await rejudge(v3, { reason: 'mean 7 over 3 runs; +2 over the active' });
    expect(r).toEqual({ kind: 'ok', outcome: 'active', retired: v2, previous: { state: 'refused', decisionReason: 'train +1 (one run)' } });
    expect(await states()).toEqual(['v1:retired', `v${v2}:retired`, `v${v3}:active`]);
    const row = (await t.pool.query('select decided_at, decision_reason, bench from evolve_strategies where version = $1', [v3])).rows[0];
    expect(row.decision_reason).toBe('mean 7 over 3 runs; +2 over the active');
    expect(row.bench).toEqual(BENCH);
    expect(Date.now() - new Date(row.decided_at).getTime()).toBeLessThan(HOUR);
    const m = (await listPopulation(t.pool, TENANT, BASE)).find((x) => x.version === v3)!;
    expect(m.rejudgeReason).toBe('mean 7 over 3 runs; +2 over the active');
    expect(m.rejudgedAt).not.toBeNull();
    expect(m.inPool).toBe(true);
    // the other members' rows are untouched
    expect((await listPopulation(t.pool, TENANT, BASE)).filter((x) => x.version !== v3).map((x) => x.rejudgedAt)).toEqual([null, null]);
    // a judged promotion, not a rollback: no cooling-off
    expect((await readSettings(t.pool, TENANT)).lastRollbackAt).toBeNull();
    expect((await t.pool.query('select count(*)::int as n from evolve_settings')).rows[0].n).toBe(0);
  });

  it('rejudge refused: no state change, rejudged_at and the reason recorded', async () => {
    await setup();
    const { v2, v3 } = await pool3();
    const strategies = (await snapshot()).strategies;
    const long = 'y'.repeat(EVOLVE_REJUDGE_REASON_MAX + 50);
    const r = await rejudge(v3, { outcome: 'refused', reason: long });
    expect(r).toEqual({ kind: 'ok', outcome: 'refused', retired: null, previous: { state: 'refused', decisionReason: 'train +1 (one run)' } });
    expect((await snapshot()).strategies).toEqual(strategies);
    const m = (await listPopulation(t.pool, TENANT, BASE)).find((x) => x.version === v3)!;
    expect(m.rejudgedAt).not.toBeNull();
    expect(m.rejudgeReason).toBe('y'.repeat(EVOLVE_REJUDGE_REASON_MAX)); // cut to 600
    expect(EVOLVE_REJUDGE_REASON_MAX).toBe(600);
    void v2;
  });

  it('rejudge once per member per base: already_rejudged', async () => {
    await setup();
    const { v2, v3 } = await pool3();
    expect((await rejudge(v3, { outcome: 'refused' })).kind).toBe('ok');
    const snap = await snapshot();
    expect(await rejudge(v3, { outcome: 'active' })).toMatchObject({ kind: 'refused', error: 'already_rejudged' });
    expect(await rejudge(v3, { outcome: 'refused' })).toMatchObject({ kind: 'refused', error: 'already_rejudged' });
    expect(await snapshot()).toEqual(snap);
    // after an active re-judge the member is active: still already_rejudged (checked first), not not_rejudgeable
    expect((await rejudge(1, { outcome: 'active', againstVersion: v2 })).kind).toBe('ok');
    expect(await rejudge(1, { outcome: 'refused' })).toMatchObject({ kind: 'refused', error: 'already_rejudged' });
    // another base is another population: the member may be re-judged there once
    await member(v3, true, BASE2);
    expect(await rejudge(v3, { outcome: 'refused', base: BASE2 })).toMatchObject({ kind: 'ok', outcome: 'refused' });
  });

  it('rejudge refusals write nothing: not_in_pool (no row, or out of the pool), not_rejudgeable (active, candidate), cooling_off, active_changed, idea_changed', async () => {
    await setup();
    const { v2, v3 } = await pool3();
    const v4 = await cand(1, 'Guidance v4.'); // a candidate in the pool
    await member(v4);
    const v5 = await cand(1, 'Guidance v5.'); // refused, no population row
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v5, state: 'refused', reason: 'worse', bench: null, now: Date.now() }));
    const v6 = await cand(1, 'Guidance v6.'); // refused, out of the pool
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v6, state: 'refused', reason: 'worse', bench: null, now: Date.now() }));
    await member(v6); await member(v6, false);
    const v7 = await cand(1, 'Guidance v7.', 'A different idea guidance'); // refused, in the pool, another idea text
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v7, state: 'refused', reason: 'worse', bench: null, now: Date.now() }));
    await member(v7);
    const snap = await snapshot();
    const expectRefused = async (r: Awaited<ReturnType<typeof rejudge>>, error: string) => {
      expect(r, error).toMatchObject({ kind: 'refused', error });
      expect(typeof (r as { reason: string }).reason).toBe('string');
      expect(await snapshot(), error).toEqual(snap);
    };
    await expectRefused(await rejudge(99), 'no_such_strategy');
    await expectRefused(await rejudge(v5), 'not_in_pool');
    await expectRefused(await rejudge(v5, { outcome: 'refused' }), 'not_in_pool');
    await expectRefused(await rejudge(v6), 'not_in_pool');
    await expectRefused(await rejudge(v3, { base: BASE2 }), 'not_in_pool');
    await expectRefused(await rejudge(v2), 'not_rejudgeable');
    await expectRefused(await rejudge(v2, { outcome: 'refused' }), 'not_rejudgeable');
    await expectRefused(await rejudge(v4), 'not_rejudgeable');
    await expectRefused(await rejudge(v3, { againstVersion: 1 }), 'active_changed');
    await expectRefused(await rejudge(v7), 'idea_changed');
    // cooling-off: within 24 h of a rollback a promotion is refused; a refusal still records
    await t.pool.query(`insert into evolve_settings (tenant_id, last_rollback_at) values ($1, now() - interval '1 hour')`, [TENANT]);
    const cool = await snapshot();
    const r = await rejudge(v3);
    expect(r).toMatchObject({ kind: 'refused', error: 'cooling_off' });
    expect((r as { reason: string }).reason).toMatch(/^cooling-off:/);
    expect(await snapshot()).toEqual(cool);
    expect(await rejudge(v3, { outcome: 'refused' })).toMatchObject({ kind: 'ok', outcome: 'refused' });
    // 25 hours later the cooling-off is over (the next member promotes)
    expect(await rejudge(1, { now: Date.now() + 25 * HOUR })).toMatchObject({ kind: 'ok', outcome: 'active', retired: v2 });
  });

  it('a retired seed member is rejudgeable', async () => {
    await setup();
    const { v2 } = await pool3();
    expect(await rejudge(1, { againstVersion: v2 })).toEqual({ kind: 'ok', outcome: 'active', retired: v2, previous: { state: 'retired', decisionReason: 'seed' } });
    expect((await states())[0]).toBe('v1:active');
    expect((await readSettings(t.pool, TENANT)).lastRollbackAt).toBeNull();
  });

  it('GET /evolve/population carries runs, meanSolved, rejudgedAt and rejudgeReason', async () => {
    const A = await setup();
    const { v2, v3 } = await pool3();
    await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose) values ($1, 'r-1', 1, 'train', $2, 'done', 'rejudge')`, [TENANT, BASE]);
    await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: v2, inPool: true, reason: 'x', runs: 2, meanSolved: 6.5 }));
    await rejudge(v3, { outcome: 'refused', reason: 'mean 6 over 3 runs: not above the active' });
    const r = await A.admin.req('GET', '/evolve/population');
    expect(r.status).toBe(200);
    const errors: string[] = []; populationBody(r.body, '$', errors);
    expect(errors).toEqual([]);
    const byV = new Map((r.body.members as Record<string, unknown>[]).map((m) => [m.version, m]));
    expect(byV.get(1)).toMatchObject({ runs: null, meanSolved: null, rejudgedAt: null, rejudgeReason: null });
    expect(byV.get(v2)).toMatchObject({ runs: 2, meanSolved: 6.5, rejudgedAt: null, rejudgeReason: null });
    expect(byV.get(v3)).toMatchObject({ runs: null, meanSolved: null, rejudgeReason: 'mean 6 over 3 runs: not above the active' });
    expect(Number.isFinite(Date.parse(String(byV.get(v3)!.rejudgedAt)))).toBe(true);
  });
});
