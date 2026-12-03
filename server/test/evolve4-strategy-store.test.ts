import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { lintMigration } from './migration-lint.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import {
  readSettings, writeSettings, upsertChanges, seedStrategy, insertCandidate, decideStrategy, listStrategies, startBenchRun, recordBenchResult, endBenchRun,
  listBenchRuns, cachedBenchRun,
} from '../src/evolve-loop/store.ts';
import { EVOLVE_BENCH_CYCLES, EVOLVE_LIMITS, STRATEGY_SLOT_MAX } from '../../shared/contracts/src/evolve-loop.ts';
import { BENCH_CYCLES_CEILING } from '../../evolve/runner/limits.ts';
import { CEILINGS } from '../../evolve/runner/config.ts';

// Evolution step 4, task 1: migration 0067 and the store of strategies and bench runs.
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0067_evolve_strategy.up.sql', DOWN = '0067_evolve_strategy.down.sql';
/** An added column is nullable, or not null WITH a default (a bare not null fails on existing rows and the old image's inserts). */
const addColumnOk = (s: string) => /^alter table (evolve_settings|evolve_changes) add column \w+ \w+(\(\d+\))?\b/i.test(s) && (!/\bnot\s+null\b/i.test(s) || /\bnot\s+null\s+default\s+\S+/i.test(s));
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };

let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
async function setup() { t = await makeTestApp({ staffingStepMs: 100_000 }); return withAdmin(t.app); }
const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const states = async () => (await t.pool.query('select version, state from evolve_strategies order by version')).rows.map((r) => `v${r.version}:${r.state}`);
const candidate = (parentVersion: number, engineerGuidance = 'Run the typecheck before you finish.') =>
  tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion, engineerGuidance, ideaGuidance: G.ideaGuidance, rationale: 'fewer gate failures', proposedBy: 'gm' }));

describe('migration 0067', () => {
  it('is expand-only: create table/index and add column only; the down file drops exactly what it created', () => {
    const up = statements(read(UP));
    for (const s of up) expect(s, s.slice(0, 80)).toMatch(/^(create table|create index|create unique index|alter table \w+ add column)\b/i);
    for (const s of up.filter((x) => /^alter table/i.test(x))) expect(addColumnOk(s), s).toBe(true);
    // the check is not vacuous: a bare not null, or a column on another table, is refused
    expect(addColumnOk('alter table evolve_settings add column x int not null')).toBe(false);
    expect(addColumnOk('alter table evolve_settings add column x int not null check (x > 0)')).toBe(false);
    expect(addColumnOk('alter table missions add column x int')).toBe(false);
    expect(addColumnOk('alter table evolve_settings add column x int not null default 1')).toBe(true);
    for (const tb of ['evolve_strategies', 'evolve_bench_runs', 'evolve_bench_results']) expect(up.some((s) => new RegExp(`^create table ${tb}\\s*\\(`, 'i').test(s)), tb).toBe(true);
    expect(up.join('\n')).not.toMatch(/\b(drop|rename|alter column)\b/i);
    const down = statements(read(DOWN));
    expect(down.filter((s) => /^drop table/i.test(s)).map((s) => s.split(/\s+/).pop()).sort()).toEqual(['evolve_bench_results', 'evolve_bench_runs', 'evolve_strategies']);
    expect(down.filter((s) => /drop column/i.test(s)).map((s) => s.split(/\s+/).pop()).sort()).toEqual(['bench_cycles_per_day', 'last_rollback_at', 'self_improve_enabled', 'strategy_version']);
  });

  it('passes the c80 lint', () => {
    expect(lintMigration({ name: '0067_evolve_strategy', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
  });

  it('bench cycles: their own constant, its ceiling equal on both sides; EVOLVE_LIMITS keeps its four keys', () => {
    expect(EVOLVE_BENCH_CYCLES).toEqual({ min: 0, max: 20, default: 1 }); // step 9: up to 20 (S9-R1)
    expect(EVOLVE_BENCH_CYCLES.max).toBe(BENCH_CYCLES_CEILING);
    expect(Object.keys(EVOLVE_LIMITS).sort()).toEqual(Object.keys(CEILINGS).sort());
    expect(STRATEGY_SLOT_MAX).toBe(4000);
  });
});

describe('strategies', () => {
  it('only one active strategy: a second active row fails on the partial unique index', async () => {
    await setup();
    expect(await tx(t.pool, (c) => seedStrategy(c, TENANT, G))).toBe(true);
    await expect(t.pool.query(`insert into evolve_strategies (tenant_id, version, engineer_guidance, idea_guidance, proposed_by, state) values ($1, 2, 'x', 'y', 'gm', 'active')`, [TENANT]))
      .rejects.toThrow(/evolve_strategies_one_active/);
    // a slot over 4,000 characters fails the table check too
    await expect(t.pool.query(`insert into evolve_strategies (tenant_id, version, engineer_guidance, idea_guidance, proposed_by, state) values ($1, 3, $2, 'y', 'gm', 'candidate')`,
      [TENANT, 'x'.repeat(4001)])).rejects.toThrow(/check/);
    expect(await states()).toEqual(['v1:active']);
  });

  it('the seed is written once, only while no row exists', async () => {
    await setup();
    expect(await tx(t.pool, (c) => seedStrategy(c, TENANT, G))).toBe(true);
    expect(await tx(t.pool, (c) => seedStrategy(c, TENANT, { engineerGuidance: 'other', ideaGuidance: 'other' }))).toBe(false);
    const [v1] = await listStrategies(t.pool, TENANT);
    expect(v1).toMatchObject({ version: 1, parentVersion: null, proposedBy: 'seed', state: 'active', ...G, bench: null, canActivate: false });
    expect(v1.decidedAt).not.toBeNull();
  });

  it('decide promotes atomically: the old active is retired and the candidate active, in one transaction', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await candidate(1);
    expect(v2).toBe(2);
    expect(await states()).toEqual(['v1:active', 'v2:candidate']);
    const bench = { benchBase: BASE, trainSolved: 5, trainTotal: 8, holdoutSolved: 2, holdoutTotal: 3, engineerSeconds: 4200, runIds: ['r-1', 'r-2'], againstVersion: 1 };
    const r = await cli(['strategy-decide'], { version: 2, state: 'active', reason: 'train 5/8 vs 4/8, no regression', bench });
    expect(r).toEqual({ code: 0, out: { ok: true, version: 2, state: 'active', retired: 1 } });
    expect(await states()).toEqual(['v1:retired', 'v2:active']);
    const [s2, s1] = await listStrategies(t.pool, TENANT);
    expect(s2).toMatchObject({ version: 2, parentVersion: 1, state: 'active', decisionReason: 'train 5/8 vs 4/8, no regression', bench, canActivate: false, proposedBy: 'gm' });
    expect(s1).toMatchObject({ state: 'retired', canActivate: true });
    expect((await t.pool.query(`select actor, subject, detail from audit_events where action = 'evolve.strategy.decide'`)).rows)
      .toEqual([{ actor: 'axion-evolve', subject: 'strategy-v2', detail: expect.objectContaining({ state: 'active', retired: 1 }) }]);
    // one transaction: when the activation fails after the retirement (here: a second active row appears in between, under a trigger), nothing is kept
    const v3 = (await candidate(2))!;
    await t.pool.query(`create function t4_boom() returns trigger language plpgsql as $$ begin if new.state = 'active' then raise exception 'boom'; end if; return new; end $$`);
    await t.pool.query(`create trigger t4_boom before update on evolve_strategies for each row execute function t4_boom()`);
    const f = await cli(['strategy-decide'], { version: v3, state: 'active', reason: 'better', bench: { ...bench, againstVersion: 2 } });
    expect(f.code).toBe(1);
    expect(await states()).toEqual(['v1:retired', 'v2:active', 'v3:candidate']);
    expect((await t.pool.query(`select count(*)::int as n from audit_events where action = 'evolve.strategy.decide'`)).rows[0].n).toBe(1);
  });

  it('decide refuses a version that is not a candidate, a moved active (step 7: not a stale parent), and changed idea guidance; refused records the reason', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = (await candidate(1))!, v3 = (await candidate(1))!;
    const v4 = (await tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion: 1, engineerGuidance: 'x', ideaGuidance: 'a new idea guidance', rationale: '', proposedBy: 'gm' })))!;
    const against = (n: number) => ({ benchBase: BASE, trainSolved: 5, trainTotal: 8, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 0, runIds: [], againstVersion: n });
    expect(await cli(['strategy-decide'], { version: 1, state: 'active', reason: 'x', bench: against(1) })).toMatchObject({ code: 1, out: { error: 'not_candidate' } });
    expect(await cli(['strategy-decide'], { version: 99, state: 'refused', reason: 'x', bench: null })).toMatchObject({ code: 1, out: { error: 'no_such_strategy' } });
    expect(await cli(['strategy-decide'], { version: v4, state: 'active', reason: 'x', bench: against(1) })).toMatchObject({ code: 1, out: { error: 'idea_changed' } });
    expect((await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'better', bench: against(1) })).code).toBe(0);
    // v3 was benched against v1, which is no longer active (S7-R8: the parent does not matter, the version it was compared with does)
    expect(await cli(['strategy-decide'], { version: v3, state: 'active', reason: 'better', bench: against(1) })).toMatchObject({ code: 1, out: { error: 'active_changed' } });
    expect(await cli(['strategy-decide'], { version: v3, state: 'refused', reason: 'train 3/8 vs 5/8', bench: null })).toEqual({ code: 0, out: { ok: true, version: v3, state: 'refused', retired: null } });
    expect(await states()).toEqual(['v1:retired', 'v2:active', 'v3:refused', 'v4:candidate']);
    expect((await listStrategies(t.pool, TENANT)).find((s) => s.version === v3)).toMatchObject({ decisionReason: 'train 3/8 vs 5/8', canActivate: false });
  });
});

describe('settings and scorecard rows', () => {
  it('the new settings: defaults, a patch, and the last rollback time', async () => {
    const A = await setup();
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ selfImproveEnabled: false, benchCyclesPerDay: 1, benchWeeklyMinutes: 240, lastRollbackAt: null });
    await tx(t.pool, (c) => writeSettings(c, TENANT, { selfImproveEnabled: true, benchCyclesPerDay: 2 }, A.adminId));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ selfImproveEnabled: true, benchCyclesPerDay: 2, lastRollbackAt: null, changesPerDay: 48, benchWeeklyMinutes: 240, ideasEnabled: false }); // the column default is 48 since 0072 (S9-R4c)
    await tx(t.pool, (c) => writeSettings(c, TENANT, { benchCyclesPerDay: 20 }, A.adminId));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ benchCyclesPerDay: 20 });
    await expect(t.pool.query('update evolve_settings set bench_cycles_per_day = 21')).rejects.toThrow(/check/);
  });

  it('evolve_changes.strategy_version: stored from the row, and kept when a later row of the same outcome has none', async () => {
    await setup();
    const at = new Date().toISOString();
    await tx(t.pool, (c) => upsertChanges(c, TENANT, [{ commit: 'c'.repeat(40), at, outcome: 'live', strategyVersion: 3 }]));
    await tx(t.pool, (c) => upsertChanges(c, TENANT, [{ commit: 'c'.repeat(40), at, outcome: 'live', testsPassed: 5 }]));
    expect((await t.pool.query('select strategy_version, tests_passed from evolve_changes')).rows).toEqual([{ strategy_version: 3, tests_passed: 5 }]);
  });
});

describe('bench runs', () => {
  it('train runs carry per-task results, holdout runs only aggregates, in the list and in the cache', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await tx(t.pool, async (c) => {
      for (const split of ['train', 'holdout'] as const) {
        expect(await startBenchRun(c, TENANT, { id: `r-${split}`, strategyVersion: 1, split, benchBase: BASE, purpose: 'cycle' })).toBe('ok');
        expect(await recordBenchResult(c, TENANT, { runId: `r-${split}`, taskId: 'T-1', solved: true, failedStep: null, engineerSeconds: 60, filesChanged: 2 })).toBe('ok');
        expect(await recordBenchResult(c, TENANT, { runId: `r-${split}`, taskId: 'T-2', solved: false, failedStep: 'gates', engineerSeconds: 30, filesChanged: 1 })).toBe('ok');
        expect(await endBenchRun(c, TENANT, { runId: `r-${split}`, state: 'done', solved: 1, total: 2, engineerSeconds: 90 })).toBe('ok');
      }
      expect(await startBenchRun(c, TENANT, { id: 'r-train', strategyVersion: 1, split: 'train', benchBase: BASE, purpose: 'cycle' })).toBe('exists');
      expect(await startBenchRun(c, TENANT, { id: 'r-x', strategyVersion: 9, split: 'train', benchBase: BASE, purpose: 'cycle' })).toBe('no_strategy');
      expect(await recordBenchResult(c, TENANT, { runId: 'r-train', taskId: 'T-3', solved: true, failedStep: null, engineerSeconds: 1, filesChanged: 1 })).toBe('not_running');
      expect(await endBenchRun(c, TENANT, { runId: 'nope', state: 'done', solved: 0, total: 0, engineerSeconds: 0 })).toBe('no_run');
    });
    const runs = await listBenchRuns(t.pool, TENANT);
    const train = runs.find((r) => r.split === 'train')!, holdout = runs.find((r) => r.split === 'holdout')!;
    expect(train.results).toEqual([
      { taskId: 'T-1', solved: true, failedStep: null, engineerSeconds: 60, filesChanged: 2 },
      { taskId: 'T-2', solved: false, failedStep: 'gates', engineerSeconds: 30, filesChanged: 1 },
    ]);
    expect(holdout).toMatchObject({ results: null, solved: 1, total: 2, state: 'done', purpose: 'cycle', benchBase: BASE });
    expect(holdout.endedAt).not.toBeNull();
    const cachedTrain = await cachedBenchRun(t.pool, TENANT, { strategyVersion: 1, split: 'train', benchBase: BASE, maxAgeDays: 7, now: Date.now() });
    expect(cachedTrain?.results?.map((r) => r.taskId)).toEqual(['T-1', 'T-2']);
    // the cache never hands out a holdout run's per-task results (C9, anti-gaming): aggregates only
    const cachedHoldout = await cachedBenchRun(t.pool, TENANT, { strategyVersion: 1, split: 'holdout', benchBase: BASE, maxAgeDays: 7, now: Date.now() });
    expect(cachedHoldout).toMatchObject({ id: 'r-holdout', split: 'holdout', solved: 1, total: 2, results: null });
  });
});
