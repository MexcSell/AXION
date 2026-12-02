/**
 * Harness only (web/scripts/api-evolve-strategy.mjs), e2e databases only (isE2eDatabaseUrl). Usage: e2e-strategy-fixture.ts
 * Evolution step 4 (C13): seeds the strategy rows the Strategy section and the rollback select show, with plain inserts (the rows the
 * mission CLI's strategy-seed / strategy-decide and bench-start / bench-end write) in one transaction, for tenant t-1:
 *  - v1 active, proposed by the seed (it was rolled back to after v3);
 *  - v2 refused, proposed by the GM from v1 (it never was active, so the rollback select must not offer it);
 *  - v3 retired, proposed by the GM from v1 (it was active before, so the rollback select offers it);
 *  - bench runs: v1 train and holdout (done), v2 train (done), v3 train (done) and one stopped run, train runs with per-task results.
 * Step 7 (the population; migration 0070), the same transaction, plain inserts (the rows the CLI's population-set, selection-record and
 * bench-margin write), on the bench base of the runs above (the newest run's base, which GET /evolve/population shows):
 *  - the pool: v1 (the active, fitness 7/12, novelty 0.62) and v3 (fitness 9/12, novelty 0.41); v2 left the pool ("near duplicate of v1");
 *  - the promotion margin 3 with 2 A/A flips (evolve_bench_margins);
 *  - one parent draw (evolve_selections: id e2e-selection-1, seed e2e-cycle-1, weights for v1 and v3, v3 chosen, v1 as the neighbour).
 * Step 7 Task 5 (web/scripts/api-evolve-population.mjs): the argument `saturated` gives the active v1 a pool row of 10/12 instead of 7/12, so the
 * margin 3 is more than its 2 unsolved train tasks (S7-R13: no promotion is possible, the page says "saturated"). Without it nothing changes.
 * Earlier strategy, bench and population rows of the tenant are removed first, so a rerun gives the same picture. evolve_settings is not touched.
 * Prints one JSON line: { tenant, versions, runs, guidanceMarker, population: { benchBase, pool, left, margin, flips, selectionId, seed, chosen,
 * activeSolved, activeTotal, saturated } }.
 */
import { makePool } from '../db.ts';
import { isE2eDatabaseUrl } from './e2e-url.ts';

const url = process.env.E2E_DATABASE_URL;
if (!isE2eDatabaseUrl(url)) throw new Error('E2E_DATABASE_URL must point at axion_e2e or axion_e2e<N>');
const TENANT = 't-1';
const MARKER = 'E2E-STRATEGY-GUIDANCE-v1';
const pool = makePool(url, undefined, 1);
const c = await pool.connect();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const base = 'b'.repeat(40);
const SATURATED = process.argv.slice(2).includes('saturated');
const v1Solved = SATURATED ? 10 : 7;
try {
  await c.query('begin');
  await c.query('delete from evolve_selections where tenant_id = $1', [TENANT]);
  await c.query('delete from evolve_bench_margins where tenant_id = $1', [TENANT]);
  await c.query('delete from evolve_population where tenant_id = $1', [TENANT]);
  await c.query('delete from evolve_bench_results where tenant_id = $1', [TENANT]);
  await c.query('delete from evolve_bench_runs where tenant_id = $1', [TENANT]);
  await c.query('delete from evolve_strategies where tenant_id = $1', [TENANT]);
  const strat = `insert into evolve_strategies (tenant_id, version, parent_version, engineer_guidance, idea_guidance, rationale, proposed_by, state, created_at, decided_at, decision_reason, bench)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;
  const idea = 'Propose one small, testable improvement at a time.';
  // insert order keeps the one-active partial index satisfied: v3 and v2 are not active, v1 is the only active row
  await c.query(strat, [TENANT, 3, 1, `${MARKER}: prefer the smallest change; write the browser test first. (v3)`, idea, 'Ask for the test first.', 'gm', 'retired', ago(50), ago(48), 'train +2, holdout equal: promoted; later rolled back by an administrator', null]);
  await c.query(strat, [TENANT, 2, 1, 'Refactor freely when a file looks messy. (v2)', idea, 'Cleaner code first.', 'gm', 'refused', ago(80), ago(78), 'train +0: not better than v1', null]);
  await c.query(strat, [TENANT, 1, null, `${MARKER}: keep every change small and focused; add a test next to the code it covers.`, idea, 'The guidance the runner started with.', 'seed', 'active', ago(120), ago(2), null, null]);
  const run = `insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;
  const runs: [string, number, 'train' | 'holdout', 'done' | 'stopped', number, number, number, number, 'cycle' | 'manual'][] = [
    ['e2e-run-v1-train', 1, 'train', 'done', 7, 12, 1860, 100, 'manual'],
    ['e2e-run-v1-holdout', 1, 'holdout', 'done', 3, 5, 780, 99, 'manual'],
    ['e2e-run-v2-train', 2, 'train', 'done', 7, 12, 2400, 79, 'cycle'],
    ['e2e-run-v3-train', 3, 'train', 'done', 9, 12, 1500, 49, 'cycle'],
    ['e2e-run-v3-holdout', 3, 'holdout', 'stopped', 1, 2, 300, 1, 'cycle'],
  ];
  for (const [id, v, split, state, solved, total, secs, h, purpose] of runs) {
    await c.query(run, [TENANT, id, v, split, base, state, solved, total, secs, ago(h), ago(h - 0.5), purpose]);
    if (split === 'train') {
      for (let i = 1; i <= total; i++) {
        await c.query(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step, engineer_seconds, files_changed) values ($1, $2, $3, $4, $5, $6, $7)`,
          [TENANT, id, `task-${i}`, i <= solved, i <= solved ? null : 'tests', Math.round(secs / total), 2]);
      }
    }
  }
  // step 7: the pool on the runs' bench base (aggregates only), the margin and one draw
  const member = `insert into evolve_population (tenant_id, bench_base, version, in_pool, joined_at, left_at, left_reason, fitness, novelty, train_solved, train_total, engineer_seconds)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;
  await c.query(member, [TENANT, base, 1, true, ago(100), null, null, v1Solved / 12, 0.62, v1Solved, 12, 1860]);
  await c.query(member, [TENANT, base, 3, true, ago(49), null, null, 9 / 12, 0.41, 9, 12, 1500]);
  await c.query(member, [TENANT, base, 2, false, ago(79), ago(60), 'near duplicate of v1', 7 / 12, 0.05, 7, 12, 2400]);
  await c.query('insert into evolve_bench_margins (tenant_id, bench_base, margin, flips) values ($1, $2, 3, 2)', [TENANT, base]);
  const weights = [{ version: 1, fitness: 7 / 12, novelty: 0.62, weight: 0.45 }, { version: 3, fitness: 9 / 12, novelty: 0.41, weight: 0.55 }];
  await c.query(`insert into evolve_selections (tenant_id, id, at, bench_base, cycle_id, seed, weights, chosen_version, neighbours) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::int[])`,
    [TENANT, 'e2e-selection-1', ago(3), base, 'e2e-cycle-1', 'e2e-cycle-1', JSON.stringify(weights), 3, [1]]);
  await c.query('commit');
  console.log(JSON.stringify({ tenant: TENANT, versions: [1, 2, 3], runs: runs.map((r) => r[0]), guidanceMarker: MARKER,
    population: { benchBase: base, pool: [1, 3], left: [2], margin: 3, flips: 2, selectionId: 'e2e-selection-1', seed: 'e2e-cycle-1', chosen: 3,
      activeSolved: v1Solved, activeTotal: 12, saturated: SATURATED } }));
} catch (e) {
  await c.query('rollback').catch(() => undefined);
  throw e;
} finally {
  c.release();
  await pool.end();
}
