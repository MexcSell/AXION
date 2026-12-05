import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { lintMigration } from './migration-lint.ts';
import { runCli, readsStdin } from '../src/cli/evolve-missions.ts';
import { seedStrategy, insertCandidate, decideStrategy, startBenchRun, endBenchRun, benchUsage, currentBenchBase, activateStrategy, benchTaskCounts, listBenchRuns } from '../src/evolve-loop/store.ts';
import { BENCH_PURPOSES, FULL_SET_PURPOSES } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 13, task 1 (S13-R2): migration 0073 and the bench purpose `screen`: the CHECK, no manual cap, the budgets and the population's base
// leave it out, it blocks a rollback while running, and bench-task-counts. Task ids here are synthetic (S-1 ...): nothing real is named.
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0073_evolve_screen.up.sql', DOWN = '0073_evolve_screen.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const TENANT = 't-1';
const BASE = 'a'.repeat(40), BASE2 = 'b'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const HOUR = 3_600_000, DAY = 24 * HOUR;

let t: TestApp;
beforeEach(async () => { t = await makeTestApp({ staffingStepMs: 100_000 }); await withAdmin(t.app); await tx(t.pool, (c) => seedStrategy(c, TENANT, G)); });
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
/** one run (any purpose, state, base, split), started `ageMs` ago, with per-task results `tasks` ([task id, solved]) */
async function run(id: string, o: { v?: number; split?: 'train' | 'holdout'; base?: string; purpose?: string; state?: string; secs?: number; ageMs?: number; tasks?: [string, boolean][] } = {}) {
  const { v = 1, split = 'train', base = BASE, purpose = 'screen', state = 'done', secs = 100, ageMs = 0, tasks = [] } = o;
  await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose)
    values ($1, $2, $3, $4, $5, $6, 1, 2, $7, now() - make_interval(secs => $8), now() - make_interval(secs => $8), $9)`,
  [TENANT, id, v, split, base, state, secs, ageMs / 1000, purpose]);
  for (const [task, solved] of tasks) await t.pool.query(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step) values ($1, $2, $3, $4, null)`, [TENANT, id, task, solved]);
}

describe('migration 0073', () => {
  it('0073 is expand-only and passes the c80 lint', () => {
    const up = statements(read(UP));
    expect(up).toHaveLength(2);
    for (const s of up) expect(s, s.slice(0, 80)).toMatch(/^alter table evolve_bench_runs (drop|add) constraint evolve_bench_runs_purpose_check/);
    expect(up.join('\n')).not.toMatch(/\b(rename|drop (table|column)|alter column|delete|update)\b/i);
    expect(up[1]).toContain(`('cycle','manual','aa','seed','repeat','rejudge','screen')`);
    expect(lintMigration({ name: '0073_evolve_screen', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
  });

  it('the CHECK accepts screen and still refuses an unknown purpose', async () => {
    await run('m-screen');
    await expect(run('m-other', { purpose: 'screening' })).rejects.toThrow(/evolve_bench_runs_purpose_check/);
    expect((await t.pool.query('select purpose from evolve_bench_runs')).rows).toEqual([{ purpose: 'screen' }]);
  });

  it('the down file deletes screen runs (with their results), restores 0071\'s six purposes and is re-runnable', async () => {
    await run('d-screen', { tasks: [['S-1', true]] });
    await run('d-screen-run', { state: 'running', tasks: [['S-2', false]] });
    await run('d-rejudge', { purpose: 'rejudge', tasks: [['S-1', true]] });
    await run('d-cycle', { purpose: 'cycle', tasks: [['S-1', true]] });
    await t.pool.query(read(DOWN));
    expect((await t.pool.query('select id from evolve_bench_runs order by id')).rows.map((r) => r.id)).toEqual(['d-cycle', 'd-rejudge']);
    expect((await t.pool.query('select run_id from evolve_bench_results order by run_id')).rows.map((r) => r.run_id)).toEqual(['d-cycle', 'd-rejudge']);
    await expect(run('d-screen-2')).rejects.toThrow(/evolve_bench_runs_purpose_check/);
    for (const p of ['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge']) await run(`d-ok-${p}`, { purpose: p }); // 0071's six still hold
    await t.pool.query(read(DOWN)); // re-runnable
    await t.pool.query(read(UP));
    await run('d-screen-3');
    await t.pool.query(read(DOWN));
    await t.pool.query(read(DOWN));
  });
});

describe('the screen purpose', () => {
  it('screen is the last bench purpose and not a full-set purpose (bench-cached never returns it)', async () => {
    expect([...BENCH_PURPOSES]).toEqual(['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge', 'screen']);
    expect([...FULL_SET_PURPOSES]).toEqual(['cycle', 'manual', 'aa', 'seed']);
    await run('c-screen', { ageMs: HOUR, tasks: [['S-1', true]] });
    expect(ok(await cli(['bench-cached'], { strategyVersion: 1, split: 'train', benchBase: BASE })).run).toBeNull();
  });

  it('bench-start with screen has no manual cap: a third (and a fourth) in a UTC day starts', async () => {
    const start = (id: string, purpose: string) => cli(['bench-start'], { id, strategyVersion: 1, split: 'train', benchBase: BASE, purpose });
    for (const i of [1, 2, 3, 4]) ok(await start(`s-screen-${i}`, 'screen'));
    expect(ok(await cli(['bench-count-today'], { purpose: 'screen' }))).toEqual({ count: 4 });
    // the manual cap (2 a day) is unchanged
    ok(await start('s-manual-1', 'manual')); ok(await start('s-manual-2', 'manual'));
    expect(await start('s-manual-3', 'manual')).toMatchObject({ code: 1, out: { error: 'cap' } });
    expect((await start('s-x', 'screening')).code).toBe(2);
  });

  it('benchUsage leaves a screen run out of every sum (the week, the one-off and the re-judge seconds)', async () => {
    const now = Date.now();
    await run('u-screen-done', { secs: 500, ageMs: HOUR });
    await run('u-screen-error', { state: 'error', secs: 300, ageMs: HOUR });
    await run('u-screen-stopped', { state: 'stopped', secs: 200, ageMs: HOUR });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE, now })).toEqual({ weekSeconds: 0, oneOffSeconds: 0, rejudgeSeconds: 0 });
    await run('u-cycle', { purpose: 'cycle', secs: 40, ageMs: DAY });
    expect(await benchUsage(t.pool, TENANT, { benchBase: BASE, now })).toEqual({ weekSeconds: 40, oneOffSeconds: 0, rejudgeSeconds: 0 });
    expect(ok(await cli(['bench-usage'], { benchBase: BASE }, now))).toEqual({ weekSeconds: 40, oneOffSeconds: 0, rejudgeSeconds: 0 });
  });

  it('currentBenchBase skips screen runs: the newest non-screen run\'s base, or null when only screen runs exist', async () => {
    expect(await currentBenchBase(t.pool, TENANT)).toBeNull();
    await run('b-screen-only', { base: BASE2, ageMs: HOUR });
    expect(await currentBenchBase(t.pool, TENANT)).toBeNull();
    await run('b-cycle', { purpose: 'cycle', base: BASE, ageMs: 3 * HOUR });
    await run('b-screen-newer', { base: BASE2, ageMs: 0 });
    expect(await currentBenchBase(t.pool, TENANT)).toBe(BASE);
    await run('b-repeat-newest', { purpose: 'repeat', base: BASE2, ageMs: 0 });
    expect(await currentBenchBase(t.pool, TENANT)).toBe(BASE2); // only screen is left out
  });

  it('a running screen run blocks a rollback (busy), a finished one does not', async () => {
    const v2 = await tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion: 1, engineerGuidance: 'Run the typecheck before you finish.', ideaGuidance: G.ideaGuidance, rationale: 'fewer gate failures', proposedBy: 'gm' })).then((v) => v!);
    await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'better', bench: null, againstVersion: 1, now: Date.now() }));
    const activate = () => tx(t.pool, (c) => activateStrategy(c, TENANT, 1, { name: 'Luca' }));
    expect(await tx(t.pool, (c) => startBenchRun(c, TENANT, { id: 'busy-screen', strategyVersion: v2, split: 'train', benchBase: BASE, purpose: 'screen' }))).toBe('ok');
    expect((await activate()).kind).toBe('busy');
    expect((await t.pool.query('select version, state from evolve_strategies order by version')).rows).toEqual([{ version: 1, state: 'retired' }, { version: v2, state: 'active' }]);
    await tx(t.pool, (c) => endBenchRun(c, TENANT, { runId: 'busy-screen', state: 'done', solved: 0, total: 0, engineerSeconds: 0 }));
    expect((await activate()).kind).toBe('ok');
  });

  it('listBenchRuns gives a train screen run no per-task results (null, as a holdout run), a train cycle run keeps them', async () => {
    await run('l-screen', { tasks: [['S-1', true], ['S-2', false]], ageMs: 0 });
    await run('l-cycle', { purpose: 'cycle', tasks: [['S-1', true], ['S-2', false]], ageMs: HOUR });
    await run('l-holdout', { purpose: 'cycle', split: 'holdout', tasks: [['S-3', true]], ageMs: 2 * HOUR });
    const byId = new Map((await listBenchRuns(t.pool, TENANT)).map((r) => [r.id, r]));
    expect(byId.get('l-screen')!.purpose).toBe('screen');
    expect(byId.get('l-screen')!.results).toBeNull();
    expect(byId.get('l-holdout')!.results).toBeNull();
    expect(byId.get('l-cycle')!.results).toEqual([
      { taskId: 'S-1', solved: true, failedStep: null, engineerSeconds: 0, filesChanged: 0 },
      { taskId: 'S-2', solved: false, failedStep: null, engineerSeconds: 0, filesChanged: 0 },
    ]);
  });
});

describe('bench-task-counts', () => {
  it('counts done and stopped train runs per task, ordered by task id; error and running runs count none', async () => {
    await run('k-1', { state: 'done', secs: 100, tasks: [['S-2', true], ['S-1', false], ['S-3', true]] });
    await run('k-2', { state: 'stopped', secs: 50, tasks: [['S-1', true], ['S-2', true]] }); // stopped part-way: S-3 has no result here
    await run('k-3', { state: 'done', secs: 70, tasks: [['S-1', false], ['S-2', false], ['S-3', false]] });
    await run('k-err', { state: 'error', secs: 30, tasks: [['S-1', true], ['S-4', true]] });
    await run('k-running', { state: 'running', secs: 0, tasks: [['S-1', true], ['S-5', true]] });
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'screen' }))).toEqual({
      tasks: [{ taskId: 'S-1', solved: 1, of: 3 }, { taskId: 'S-2', solved: 2, of: 3 }, { taskId: 'S-3', solved: 1, of: 2 }],
      seconds: 250, // the error run's 30 seconds count, the running run's 0
    });
    expect(await benchTaskCounts(t.pool, TENANT, { benchBase: BASE, purpose: 'screen' })).toMatchObject({ seconds: 250 });
  });

  it('another base, another purpose and a holdout run are not counted; an empty answer is {tasks: [], seconds: 0}', async () => {
    await run('o-1', { tasks: [['S-1', true]], secs: 10 });
    await run('o-base', { base: BASE2, tasks: [['S-1', true], ['S-9', true]], secs: 20 });
    await run('o-purpose', { purpose: 'repeat', tasks: [['S-1', true], ['S-8', true]], secs: 40 });
    await run('o-cycle', { purpose: 'cycle', tasks: [['S-1', true]], secs: 80 });
    await run('o-holdout', { split: 'holdout', tasks: [['S-7', true]], secs: 160 });
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'screen' }))).toEqual({ tasks: [{ taskId: 'S-1', solved: 1, of: 1 }], seconds: 10 + 160 });
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE2, purpose: 'screen' }))).toEqual({ tasks: [{ taskId: 'S-1', solved: 1, of: 1 }, { taskId: 'S-9', solved: 1, of: 1 }], seconds: 20 });
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'repeat' }))).toEqual({ tasks: [{ taskId: 'S-1', solved: 1, of: 1 }, { taskId: 'S-8', solved: 1, of: 1 }], seconds: 40 });
    expect(ok(await cli(['bench-task-counts'], { benchBase: 'c'.repeat(40), purpose: 'screen' }))).toEqual({ tasks: [], seconds: 0 });
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'aa' }))).toEqual({ tasks: [], seconds: 0 });
  });

  it('strict input: a non-40-hex base, an unknown key, an unknown or missing purpose, bad JSON and no stdin are refused (exit 2) without naming anything', async () => {
    expect(readsStdin(['bench-task-counts'])).toBe(true);
    await run('v-1', { tasks: [['S-1', true]] });
    const good = { benchBase: BASE, purpose: 'screen' };
    const bad: Record<string, unknown>[] = [
      { ...good, benchBase: 'abc' }, { ...good, benchBase: 'A'.repeat(40) }, { ...good, benchBase: 'a'.repeat(41) }, { ...good, benchBase: undefined },
      { ...good, extra: 1 }, { ...good, purpose: 'screening' }, { ...good, purpose: undefined }, { ...good, purpose: 7 },
    ];
    for (const b of bad) {
      const r = await cli(['bench-task-counts'], b);
      expect(r.code, JSON.stringify(b)).toBe(2);
      expect(r.out.error).toBe('bad_input');
      expect(JSON.stringify(r.out)).not.toMatch(/S-1/);
    }
    expect((await cli(['bench-task-counts'], 'not json')).code).toBe(2);
    expect((await runCli(['bench-task-counts'], { pool: t.pool })).code).toBe(2);
  });
});

describe('config (step 13)', () => {
  it('config answers screening: true next to population and sequential', async () => {
    const c = ok(await cli(['config']));
    expect(c).toMatchObject({ population: true, sequential: true, screening: true });
  });
});
