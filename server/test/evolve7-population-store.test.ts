import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { lintMigration } from './migration-lint.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import {
  seedStrategy, insertCandidate, decideStrategy, startBenchRun, recordBenchResult, endBenchRun, cachedBenchRun, benchResultRuns, benchUsage, listPopulation, setPopulationMember,
  readMargin, raiseMargin, recordSelection, listSelections, liveByVersion, activateStrategy,
} from '../src/evolve-loop/store.ts';
import { EVOLVE_MARGIN } from '../../shared/contracts/src/evolve-loop.ts';
import type { BenchPurpose } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 7, task 2: migration 0070 and the population store.
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0070_evolve_population.up.sql', DOWN = '0070_evolve_population.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const TENANT = 't-1';
const BASE = 'a'.repeat(40), BASE2 = 'b'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const HOUR = 3_600_000, DAY = 24 * HOUR;

let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
async function setup() { t = await makeTestApp({ staffingStepMs: 100_000 }); return withAdmin(t.app); }
const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const states = async () => (await t.pool.query('select version, state from evolve_strategies order by version')).rows.map((r) => `v${r.version}:${r.state}`);
const cand = (parentVersion: number, engineerGuidance = 'Run the typecheck before you finish.', ideaGuidance = G.ideaGuidance) =>
  tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion, engineerGuidance, ideaGuidance, rationale: 'fewer gate failures', proposedBy: 'gm' })).then((v) => v!);
/** one finished run (with per-task results when given), started `ageMs` ago */
async function run(id: string, o: { v?: number; split?: 'train' | 'holdout'; base?: string; purpose?: string; state?: string; secs?: number; tasks?: [string, boolean][]; ageMs?: number } = {}) {
  const { v = 1, split = 'train', base = BASE, purpose = 'cycle', state = 'done', secs = 100, tasks = [], ageMs = 0 } = o;
  await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() - make_interval(secs => $10), now() - make_interval(secs => $10), $11)`,
  [TENANT, id, v, split, base, state, tasks.filter((x) => x[1]).length, tasks.length, secs, ageMs / 1000, purpose]);
  for (const [task, solved] of tasks) await t.pool.query(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step) values ($1, $2, $3, $4, $5)`, [TENANT, id, task, solved, solved ? null : 'gates']);
}

describe('migration 0070', () => {
  it('is expand-only: create table/index, and only the drop and re-add of the two CHECKs of evolve_bench_runs; the down file reverses it', () => {
    const up = statements(read(UP));
    for (const s of up) expect(s, s.slice(0, 80)).toMatch(/^(create table|create index|alter table evolve_bench_runs (drop constraint evolve_bench_runs_(state|purpose)_check|add constraint evolve_bench_runs_(state|purpose)_check check))\b/i);
    for (const tb of ['evolve_population', 'evolve_selections', 'evolve_bench_margins']) expect(up.some((s) => new RegExp(`^create table ${tb}\\s*\\(`, 'i').test(s)), tb).toBe(true);
    expect(up.join('\n').replace(/on delete cascade/gi, '')).not.toMatch(/\b(rename|drop (table|column)|alter column|delete|update)\b/i);
    const down = statements(read(DOWN));
    expect(down.filter((s) => /^drop table/i.test(s)).map((s) => s.split(/\s+/).pop()).sort()).toEqual(['evolve_bench_margins', 'evolve_population', 'evolve_selections']);
  });

  it('0070 passes the c80 lint', () => {
    expect(lintMigration({ name: '0070_evolve_population', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
  });

  it('the widened CHECKs take the new values and still refuse others; the down file narrows them back (and runs again after the up file)', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await run('w-1', { state: 'raced-out', purpose: 'seed' });
    await run('w-2', { state: 'running', purpose: 'aa' });
    await expect(run('w-3', { state: 'paused' })).rejects.toThrow(/evolve_bench_runs_state_check/);
    await expect(run('w-4', { purpose: 'other' })).rejects.toThrow(/evolve_bench_runs_purpose_check/);
    await t.pool.query(read(DOWN)); // removes the rows that use the new values, narrows the CHECKs, drops the tables
    expect((await t.pool.query('select count(*)::int as n from evolve_bench_runs')).rows[0].n).toBe(0);
    await expect(run('w-5', { state: 'raced-out' })).rejects.toThrow(/evolve_bench_runs_state_check/);
    await expect(run('w-6', { purpose: 'aa' })).rejects.toThrow(/evolve_bench_runs_purpose_check/);
    await expect(t.pool.query('select 1 from evolve_population')).rejects.toThrow(/does not exist/);
    await t.pool.query(read(UP));
    await run('w-7', { state: 'raced-out', purpose: 'seed' });
    await t.pool.query(read(DOWN)); // re-runnable
  });

  it('an older reader of bench-cached ignores raced-out, aa and seed rows', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await run('o-raced', { state: 'raced-out', tasks: [['T-1', true]] });
    await run('o-aa', { purpose: 'aa', state: 'running' });
    await run('o-seed', { purpose: 'seed', state: 'stopped' });
    const q = { strategyVersion: 1, split: 'train' as const, benchBase: BASE, maxAgeDays: 7, now: Date.now() };
    expect(await cachedBenchRun(t.pool, TENANT, q)).toBeNull();
    // the step 6 reader's own query (state = 'done'), and the cap on manual runs, see only what they saw before
    expect((await t.pool.query(`select count(*)::int as n from evolve_bench_runs where state = 'done'`)).rows[0].n).toBe(0);
    await run('o-done', { purpose: 'cycle', tasks: [['T-1', true], ['T-2', false]], ageMs: HOUR });
    expect((await cachedBenchRun(t.pool, TENANT, q))?.id).toBe('o-done');
    // an aa run that is done is a `done` run like any other (the cache is per version, split and base)
    await run('o-aa-done', { purpose: 'aa', tasks: [['T-1', true]] });
    expect((await cachedBenchRun(t.pool, TENANT, q))?.id).toBe('o-aa-done');
  });
});

describe('bench-results', () => {
  it('bench-results returns done and raced-out of any age, only that base, version and the train split', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    await run('a-old', { tasks: [['T-1', true]], ageMs: 40 * DAY });
    await run('a-raced', { state: 'raced-out', tasks: [['T-1', false]], ageMs: HOUR });
    await run('a-stopped', { state: 'stopped', ageMs: 2 * HOUR });
    await run('a-error', { state: 'error', ageMs: 2 * HOUR });
    await run('a-running', { state: 'running', ageMs: 2 * HOUR });
    await run('a-holdout', { split: 'holdout', tasks: [['T-9', true]] });
    await run('a-base2', { base: BASE2, tasks: [['T-1', true]] });
    await run('a-v2', { v: v2, tasks: [['T-1', true]] });
    const runs = await benchResultRuns(t.pool, TENANT, { strategyVersion: 1, benchBase: BASE });
    expect(runs.map((r) => [r.id, r.state])).toEqual([['a-raced', 'raced-out'], ['a-old', 'done']]);
    expect(runs[0].results).toEqual([{ taskId: 'T-1', solved: false, failedStep: 'gates', engineerSeconds: 0, filesChanged: 0 }]);
    // through the CLI too
    const r = await cli(['bench-results'], { strategyVersion: 1, benchBase: BASE, split: 'train' });
    expect(r.code).toBe(0);
    expect((r.out.runs as { id: string }[]).map((x) => x.id)).toEqual(['a-raced', 'a-old']);
  });

  it('at most 20, newest first', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    for (let i = 0; i < 23; i++) await run(`n-${i}`, { ageMs: (30 - i) * HOUR, tasks: [['T-1', true]] });
    const runs = await benchResultRuns(t.pool, TENANT, { strategyVersion: 1, benchBase: BASE });
    expect(runs).toHaveLength(20);
    expect(runs[0].id).toBe('n-22');
    expect(runs[19].id).toBe('n-3');
  });
});

describe('bench-usage', () => {
  it('bench-usage splits week and one-off (S7-R17)', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const now = Date.now();
    // the week: cycle and manual in any state, started in the last 7 days, all bases
    await run('u-cycle', { purpose: 'cycle', secs: 100, ageMs: DAY });
    await run('u-cycle-stopped', { purpose: 'cycle', state: 'stopped', secs: 10, ageMs: DAY, base: BASE2 });
    await run('u-manual-error', { purpose: 'manual', state: 'error', secs: 1, ageMs: 2 * DAY });
    await run('u-cycle-raced', { purpose: 'cycle', state: 'raced-out', secs: 1000, ageMs: 3 * DAY });
    // aa and seed that did not finish count toward the week, finished ones are one-off
    await run('u-aa-stopped', { purpose: 'aa', state: 'stopped', secs: 20, ageMs: DAY });
    await run('u-seed-error', { purpose: 'seed', state: 'error', secs: 30, ageMs: DAY });
    await run('u-seed-running', { purpose: 'seed', state: 'running', secs: 0, ageMs: HOUR });
    await run('u-aa-done', { purpose: 'aa', secs: 200, ageMs: DAY });
    await run('u-seed-done', { purpose: 'seed', secs: 300, ageMs: 20 * DAY }); // done: one-off, any age, only on this base
    await run('u-seed-done-b2', { purpose: 'seed', secs: 5000, base: BASE2 });
    // older than 7 days: outside the week
    await run('u-old-cycle', { purpose: 'cycle', secs: 7777, ageMs: 8 * DAY });
    await run('u-old-aa-stopped', { purpose: 'aa', state: 'stopped', secs: 8888, ageMs: 9 * DAY });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE, now })).toEqual({ weekSeconds: 100 + 10 + 1 + 1000 + 20 + 30, oneOffSeconds: 200 + 300, rejudgeSeconds: 0 });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE2, now })).toEqual({ weekSeconds: 100 + 10 + 1 + 1000 + 20 + 30, oneOffSeconds: 5000, rejudgeSeconds: 0 });
    expect(await benchUsage(t.pool, TENANT, { benchBase: 'c'.repeat(40), now })).toEqual({ weekSeconds: 100 + 10 + 1 + 1000 + 20 + 30, oneOffSeconds: 0, rejudgeSeconds: 0 });
    const r = await cli(['bench-usage'], { benchBase: BASE }, now);
    expect(r).toEqual({ code: 0, out: { weekSeconds: 1161, oneOffSeconds: 500, rejudgeSeconds: 0 } });
    // a tenant with no runs
    await t.pool.query('delete from evolve_bench_results'); await t.pool.query('delete from evolve_bench_runs');
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE, now })).toEqual({ weekSeconds: 0, oneOffSeconds: 0, rejudgeSeconds: 0 });
  });
});

describe('population', () => {
  const set = (o: Record<string, unknown>) => cli(['population-set'], { benchBase: BASE, version: 1, inPool: true, reason: 'seeded', ...o });

  it('population-set upserts and the active cannot leave', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    expect(await set({ version: 1, fitness: 0.5, novelty: 1, trainSolved: 3, trainTotal: 6, engineerSeconds: 600 })).toEqual({ code: 0, out: { ok: true } });
    expect(await set({ version: v2, fitness: 0.25, trainSolved: 1, trainTotal: 4 })).toEqual({ code: 0, out: { ok: true } });
    let members = await listPopulation(t.pool, TENANT, BASE);
    expect(members.map((m) => [m.version, m.inPool, m.fitness, m.novelty, m.trainSolved, m.trainTotal, m.engineerSeconds, m.leftAt, m.leftReason]))
      .toEqual([[1, true, 0.5, 1, 3, 6, 600, null, null], [v2, true, 0.25, null, 1, 4, 0, null, null]]);
    const joined = members[1].joinedAt;
    // an update keeps the joined time and the fields it does not name
    expect(await set({ version: v2, novelty: 0.4 })).toEqual({ code: 0, out: { ok: true } });
    members = await listPopulation(t.pool, TENANT, BASE);
    expect(members[1]).toMatchObject({ version: v2, inPool: true, fitness: 0.25, novelty: 0.4, trainSolved: 1, joinedAt: joined });
    // the active can never leave: refused, nothing written
    expect(await set({ version: 1, inPool: false, reason: 'evicted' })).toEqual({ code: 1, out: { error: 'active_stays' } });
    expect((await listPopulation(t.pool, TENANT, BASE))[0]).toMatchObject({ version: 1, inPool: true, leftAt: null, leftReason: null });
    // a member that is not the active leaves with a time and a reason, and keeps its scores
    expect(await set({ version: v2, inPool: false, reason: 'lowest score (0.25)' })).toEqual({ code: 0, out: { ok: true } });
    members = await listPopulation(t.pool, TENANT, BASE);
    expect(members[1]).toMatchObject({ version: v2, inPool: false, leftReason: 'lowest score (0.25)', fitness: 0.25 });
    expect(members[1].leftAt).not.toBeNull();
    // and may come back: the leave marks clear
    expect(await set({ version: v2 })).toEqual({ code: 0, out: { ok: true } });
    expect((await listPopulation(t.pool, TENANT, BASE))[1]).toMatchObject({ inPool: true, leftAt: null, leftReason: null });
    // another base is another population; an unknown version is refused
    expect(await listPopulation(t.pool, TENANT, BASE2)).toEqual([]);
    expect(await set({ version: 9 })).toEqual({ code: 1, out: { error: 'no_such_strategy' } });
    // once v2 is the active it cannot leave either
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'better', bench: null, againstVersion: 1, now: Date.now() }));
    expect(await set({ version: v2, inPool: false, reason: 'x' })).toEqual({ code: 1, out: { error: 'active_stays' } });
    expect(await set({ version: 1, inPool: false, reason: 'the old active may leave' })).toEqual({ code: 0, out: { ok: true } });
  });

  it('population-list answers the members of a base', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: 1, inPool: true, reason: 'seed', fitness: 1 }));
    const r = await cli(['population-list'], { benchBase: BASE });
    expect(r).toEqual({ code: 0, out: { members: [{ version: 1, inPool: true, joinedAt: expect.any(String), leftAt: null, leftReason: null, fitness: 1, novelty: null, trainSolved: null, trainTotal: null, engineerSeconds: 0, runs: null, meanSolved: null, rejudgedAt: null, rejudgeReason: null }] } });
    expect(await cli(['population-list'], { benchBase: BASE2 })).toEqual({ code: 0, out: { members: [] } });
  });

  it('margin is raise-only and 2..4', async () => {
    await setup();
    expect(await readMargin(t.pool, TENANT, BASE)).toEqual({ margin: null, flips: 0 });
    expect(await tx(t.pool, (c) => raiseMargin(c, TENANT, BASE, { raiseTo: 3, flips: 1 }))).toEqual({ margin: 3, flips: 1 });
    // a lower value is ignored, a higher one raises
    expect(await tx(t.pool, (c) => raiseMargin(c, TENANT, BASE, { raiseTo: 2, flips: 0 }))).toEqual({ margin: 3, flips: 1 });
    expect(await tx(t.pool, (c) => raiseMargin(c, TENANT, BASE, { raiseTo: 4 }))).toEqual({ margin: 4, flips: 1 });
    expect(await tx(t.pool, (c) => raiseMargin(c, TENANT, BASE, { flips: 5 }))).toEqual({ margin: 4, flips: 5 });
    expect(await tx(t.pool, (c) => raiseMargin(c, TENANT, BASE, {}))).toEqual({ margin: 4, flips: 5 }); // a read
    expect(await readMargin(t.pool, TENANT, BASE2)).toEqual({ margin: null, flips: 0 });
    // the table's own CHECK holds the range
    await expect(t.pool.query(`insert into evolve_bench_margins (tenant_id, bench_base, margin) values ($1, $2, 5)`, [TENANT, BASE2])).rejects.toThrow(/check/);
    await expect(t.pool.query(`insert into evolve_bench_margins (tenant_id, bench_base, margin) values ($1, $2, 1)`, [TENANT, BASE2])).rejects.toThrow(/check/);
    expect(EVOLVE_MARGIN).toEqual({ min: 2, max: 4 });
    // through the CLI: the same, and out-of-range input is exit 2
    expect(await cli(['bench-margin'], { benchBase: BASE2 })).toEqual({ code: 0, out: { margin: null, flips: 0 } });
    expect(await cli(['bench-margin'], { benchBase: BASE2, raiseTo: 2, flips: 0 })).toEqual({ code: 0, out: { margin: 2, flips: 0 } });
    expect(await cli(['bench-margin'], { benchBase: BASE2, raiseTo: 3 })).toEqual({ code: 0, out: { margin: 3, flips: 0 } });
    expect(await cli(['bench-margin'], { benchBase: BASE2, raiseTo: 2 })).toEqual({ code: 0, out: { margin: 3, flips: 0 } });
    for (const bad of [{ raiseTo: 1 }, { raiseTo: 5 }, { raiseTo: 2.5 }, { flips: -1 }]) expect((await cli(['bench-margin'], { benchBase: BASE2, ...bad })).code, JSON.stringify(bad)).toBe(2);
  });

  it('selection-record stores a draw; the last ten come newest first', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    const weights = [{ version: 1, fitness: 0.5, novelty: 0.2, weight: 0.4 }, { version: v2, fitness: null, novelty: 1, weight: 0.6 }];
    expect(await cli(['selection-record'], { id: 'sel-0', benchBase: BASE, cycleId: 'cycle-0', seed: 'cycle-0', weights, chosenVersion: v2, neighbours: [1] })).toEqual({ code: 0, out: { ok: true } });
    // the same id again changes nothing (a retry)
    expect(await cli(['selection-record'], { id: 'sel-0', benchBase: BASE, cycleId: 'cycle-0', seed: 'other', weights: [], chosenVersion: 1, neighbours: [] })).toEqual({ code: 0, out: { ok: true } });
    for (let i = 1; i < 12; i++) await tx(t.pool, (c) => recordSelection(c, TENANT, { id: `sel-${i}`, benchBase: BASE, cycleId: `cycle-${i}`, seed: `cycle-${i}`, weights, chosenVersion: 1, neighbours: [] }));
    await t.pool.query(`update evolve_selections set at = now() - make_interval(mins => 100 - (regexp_replace(id, '\\D', '', 'g'))::int)`);
    const last = await listSelections(t.pool, TENANT, 10);
    expect(last.map((s) => s.id)).toEqual(['sel-11', 'sel-10', 'sel-9', 'sel-8', 'sel-7', 'sel-6', 'sel-5', 'sel-4', 'sel-3', 'sel-2']);
    const first = (await t.pool.query(`select * from evolve_selections where id = 'sel-0'`)).rows[0];
    expect(first).toMatchObject({ cycle_id: 'cycle-0', seed: 'cycle-0', weights, chosen_version: v2, neighbours: [1] });
    expect(last[0]).toMatchObject({ benchBase: BASE, cycleId: 'cycle-11', seed: 'cycle-11', chosenVersion: 1, neighbours: [], weights });
    expect(await cli(['selection-record'], { id: 'sel-x', benchBase: BASE, cycleId: 'c', seed: 's', weights, chosenVersion: 99, neighbours: [] })).toEqual({ code: 1, out: { error: 'no_such_strategy' } });
  });
});

describe('rollback busy guard (final review F5)', () => {
  it('a running aa or seed run blocks a rollback like a cycle run; a manual one or one older than 12 h does not', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'better', bench: null, againstVersion: 1, now: Date.now() }));
    const activate = () => tx(t.pool, (c) => activateStrategy(c, TENANT, 1, { name: 'Luca' }));
    for (const purpose of ['aa', 'seed', 'cycle']) {
      await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: `busy-${purpose}`, strategyVersion: v2, split: 'train', benchBase: BASE, purpose: purpose as BenchPurpose }));
      expect((await activate()).kind, purpose).toBe('busy');
      expect(await states()).toEqual(['v1:retired', `v${v2}:active`]);
      await tx(t.pool, (c) => endBenchRun(c, TENANT, { runId: `busy-${purpose}`, state: 'stopped', solved: 0, total: 0, engineerSeconds: 0 }));
    }
    await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: 'busy-old-aa', strategyVersion: v2, split: 'train', benchBase: BASE, purpose: 'aa' }));
    await t.pool.query(`update evolve_bench_runs set started_at = now() - interval '13 hours' where id = 'busy-old-aa'`);
    await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: 'busy-manual', strategyVersion: v2, split: 'train', benchBase: BASE, purpose: 'manual' }));
    expect((await activate()).kind).toBe('ok');
    expect(await states()).toEqual(['v1:active', `v${v2}:retired`]);
  });
});

describe('strategy-decide with a non-active parent (S7-R8)', () => {
  const bench = (against: number | undefined, extra: Record<string, unknown> = {}) => ({ benchBase: BASE, trainSolved: 6, trainTotal: 8, holdoutSolved: 2, holdoutTotal: 3, engineerSeconds: 900, runIds: ['r-1'], ...(against === undefined ? {} : { againstVersion: against }), ...extra });
  const decide = (version: number, b: unknown, state = 'active', now?: number) => cli(['strategy-decide'], { version, state, reason: 'train +3', bench: b }, now);

  it('decide: a child of a non-active parent promotes when againstVersion is the active', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1, 'Guidance v2.'), v3 = await cand(1, 'Guidance v3.');
    expect(await decide(v2, bench(1))).toEqual({ code: 0, out: { ok: true, version: v2, state: 'active', retired: 1 } });
    // v4 is a child of the retired v1 and was benched against the active v2
    const v4 = await cand(1, 'Guidance v4.');
    expect(await decide(v4, bench(v2))).toEqual({ code: 0, out: { ok: true, version: v4, state: 'active', retired: v2 } });
    expect(await states()).toEqual(['v1:retired', 'v2:retired', 'v3:candidate', 'v4:active']);
    // the bench with its againstVersion is kept with the decision
    expect((await t.pool.query('select bench from evolve_strategies where version = $1', [v4])).rows[0].bench).toMatchObject({ againstVersion: v2 });
    expect(v3).toBe(3);
  });

  it('decide: active_changed when the active moved', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1, 'Guidance v2.'), v3 = await cand(1, 'Guidance v3.');
    expect((await decide(v2, bench(1))).code).toBe(0);
    // v3 was benched against v1, but the active is v2 now
    const r = await decide(v3, bench(1));
    expect(r).toMatchObject({ code: 1, out: { error: 'active_changed' } });
    expect(String(r.out.reason)).toContain('v2');
    expect(await states()).toEqual(['v1:retired', 'v2:active', 'v3:candidate']);
    // a refusal is never blocked, and parent_not_active is gone
    expect(await decide(v3, bench(1), 'refused')).toEqual({ code: 0, out: { ok: true, version: v3, state: 'refused', retired: null } });
    const v4 = await cand(1, 'Guidance v4.');
    expect(await decide(v4, bench(v2))).toMatchObject({ code: 0 });
    // no active at all (nothing seeded): active_changed too
    await t.pool.query(`update evolve_strategies set state = 'retired' where state = 'active'`);
    const v5 = await cand(1, 'Guidance v5.');
    expect(await decide(v5, bench(v4))).toMatchObject({ code: 1, out: { error: 'active_changed' } });
  });

  it('decide: idea_changed against the active\'s idea guidance', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1, 'Guidance v2.');
    expect((await decide(v2, bench(1))).code).toBe(0);
    // v2 kept v1's idea text; a child with a changed idea text is refused, one with the same text promotes
    const same = await cand(1, 'Guidance v3.', G.ideaGuidance);
    const changed = await cand(1, 'Guidance v4.', 'A different idea guidance');
    expect(await decide(changed, bench(v2))).toMatchObject({ code: 1, out: { error: 'idea_changed' } });
    expect(await decide(same, bench(v2))).toMatchObject({ code: 0 });
    // the active (v3) now has another idea text; a child that matches its parent v1's text but not the active's is refused
    await t.pool.query(`update evolve_strategies set idea_guidance = 'active idea' where version = $1`, [same]);
    const v5 = await cand(1, 'Guidance v5.', G.ideaGuidance);
    expect(await decide(v5, bench(same))).toMatchObject({ code: 1, out: { error: 'idea_changed' } });
  });

  it('the store itself refuses an active promotion without againstVersion', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    const r = await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'x', bench: null, now: Date.now() }));
    expect(r).toMatchObject({ kind: 'refused', error: 'active_changed' });
    expect(await states()).toEqual(['v1:active', 'v2:candidate']);
  });

  it('strategy-candidate: any existing version may be the parent', async () => {
    await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    const v2 = await cand(1);
    await decide(v2, bench(1));
    const v3 = await cand(1, 'from a retired parent');
    const v4 = await cand(v2, 'from the active');
    expect((await t.pool.query('select version, parent_version from evolve_strategies where version > 2 order by version')).rows).toEqual([{ version: v3, parent_version: 1 }, { version: v4, parent_version: v2 }]);
  });
});

describe('live counts per strategy version', () => {
  it('counts the live improve missions by their recorded version and the outcome check\'s verdict (built, kept, reverted)', async () => {
    const A = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(((await cli(['file', '--owner', 'Luca', '--text', `Change number ${i}.`])).out as { id: string }).id);
    const sha = (c: string) => c.repeat(40);
    const at = new Date().toISOString();
    const evolve = (id: string, commit: string, outcome: Record<string, unknown> | null, extra: Record<string, unknown> = {}) =>
      t.pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb) where id = $1`, [id, JSON.stringify({ state: 'live', attempt: 1, updatedAt: at, commit, ...(outcome ? { outcome } : {}), ...extra })]);
    const kept = { verdict: 'kept', reason: 'fine', at }, reverted = { verdict: 'reverted', reason: 'broke', at }, skipped = { verdict: 'skipped', reason: 'x', at };
    await evolve(ids[0], sha('1'), kept); await evolve(ids[1], sha('2'), reverted); await evolve(ids[2], sha('3'), skipped); await evolve(ids[3], sha('4'), null);
    await evolve(ids[4], sha('5'), kept, { injected: true });
    await tx(t.pool, async (c) => {
      await c.query(`insert into evolve_strategies (tenant_id, version, engineer_guidance, idea_guidance, proposed_by, state) values ($1, 1, 'a', 'b', 'seed', 'retired'), ($1, 2, 'a', 'b', 'gm', 'active')`, [TENANT]);
      const row = (commit: string, mission: string, version: number | null, outcome = 'live') =>
        c.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, mission_id, strategy_version) values ($1, $2, now(), $3, $4, $5)`, [TENANT, commit, outcome, mission, version]);
      await row(sha('1'), ids[0], 1); await row(sha('2'), ids[1], 1); await row(sha('3'), ids[2], 2); await row(sha('4'), ids[3], 2); await row(sha('5'), ids[4], 2);
      // a rejected change of ids[0] under v2 (a re-claim) is not a live change: it counts nowhere
      await c.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, mission_id, strategy_version) values ($1, $2, now() - interval '1 hour', 'rejected', $3, 2)`, [TENANT, sha('9'), ids[0]]);
      // a change with no recorded version, and one whose mission does not exist, are not counted
      await row(sha('6'), ids[0], null); await row(sha('7'), 'M-9999', 2);
    });
    expect(await liveByVersion(t.pool, TENANT)).toEqual([{ version: 1, built: 2, kept: 1, reverted: 1 }, { version: 2, built: 2, kept: 0, reverted: 0 }]);
    void A;
  });
});
