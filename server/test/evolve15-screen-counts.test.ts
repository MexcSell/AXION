import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { seedStrategy, benchTaskCounts } from '../src/evolve-loop/store.ts';
import { rulesSha256 } from '../src/evolve-loop/steps.ts';
import type { StepRules } from '../../shared/contracts/src/evolve-steps.ts';

// Evolution step 15, task 4 (S15-R4, R10): bench-task-counts by step and batch. Batch A counts the step's stamped batch-A runs on the base (plus, when
// asked, the unstamped screen runs there), batch B only its stamped batch-B runs; `seconds` sums every run stamped with the step, `secondsToday` those
// started in the UTC day. Without `step` the answer is step 13's. Fixtures are synthetic: made-up shas and 9xx task ids; nothing real is named.
const TENANT = 't-1';
const BASE = 'a'.repeat(40), BASE2 = 'b'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const RULES: StepRules = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'c'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};
const PINS = { 'evolve/runner/screen.ts': '1'.repeat(40), 'evolve/runner/steps/rules.ts': '2'.repeat(40) };
const SHA = rulesSha256(RULES);
const NOW = Date.parse('2026-12-10T12:00:00Z');

let t: TestApp;
beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  await withAdmin(t.app);
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown, now = NOW) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)), now: () => now });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
async function frozenStep(n: number) {
  ok(await cli(['step-create'], { number: n, title: 'A step', goal: 'A goal', designMd: '# Design' }));
  ok(await cli(['step-freeze'], { number: n, rules: RULES, codePins: PINS }));
}
/** one run started at `at` (ISO), stamped when `step` is given, with per-task results `tasks` ([task id, solved]) */
async function run(id: string, o: { base?: string; purpose?: string; state?: string; split?: string; secs?: number; at?: string; step?: { n: number; batch: 'A' | 'B' }; tasks?: [string, boolean][] } = {}) {
  const { base = BASE, purpose = 'screen', state = 'done', split = 'train', secs = 100, at = '2026-12-10T08:00:00Z', step, tasks = [] } = o;
  await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose,
      step_number, rules_sha256, step_batch) values ($1, $2, 1, $3, $4, $5, 1, 2, $6, $7::timestamptz, $7::timestamptz, $8, $9, $10, $11)`,
  [TENANT, id, split, base, state, secs, at, purpose, step?.n ?? null, step ? SHA : null, step?.batch ?? null]);
  for (const [task, solved] of tasks) await t.pool.query(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step) values ($1, $2, $3, $4, null)`, [TENANT, id, task, solved]);
}
const counts = (step?: { number: number; batch: 'A' | 'B'; includeUnstamped: boolean }, base = BASE) =>
  cli(['bench-task-counts'], { benchBase: base, purpose: 'screen', ...(step ? { step } : {}) });

describe('bench-task-counts by step and batch', () => {
  beforeEach(async () => {
    await frozenStep(901);
    await run('u-1', { secs: 40, at: '2026-11-30T08:00:00Z', tasks: [['T-901', true], ['T-902', false]] }); // unstamped screen (step 14's)
    await run('u-cycle', { purpose: 'cycle', secs: 15, tasks: [['T-901', true]] }); // unstamped, not screen: never counted
    await run('a-1', { step: { n: 901, batch: 'A' }, secs: 100, tasks: [['T-901', true], ['T-903', true]] });
    await run('a-2', { step: { n: 901, batch: 'A' }, secs: 200, state: 'stopped', tasks: [['T-901', false]] });
    await run('a-err', { step: { n: 901, batch: 'A' }, secs: 30, state: 'error', tasks: [['T-901', true]] }); // error: no counts, its seconds count
    await run('b-1', { step: { n: 901, batch: 'B' }, secs: 300, at: '2026-12-09T23:00:00Z', tasks: [['T-902', true]] });
    await run('a-base2', { step: { n: 901, batch: 'A' }, base: BASE2, secs: 7, tasks: [['T-904', true]] }); // another base: its seconds count, not its results
  });

  it('batch A: the stamped A runs on the base plus, with includeUnstamped, the unstamped screen runs; seconds = every stamped run of the step', async () => {
    expect(ok(await counts({ number: 901, batch: 'A', includeUnstamped: true }))).toEqual({
      tasks: [{ taskId: 'T-901', solved: 2, of: 3 }, { taskId: 'T-902', solved: 0, of: 1 }, { taskId: 'T-903', solved: 1, of: 1 }],
      seconds: 100 + 200 + 30 + 300 + 7, secondsToday: 100 + 200 + 30 + 7,
    });
    expect(ok(await counts({ number: 901, batch: 'A', includeUnstamped: false }))).toEqual({
      tasks: [{ taskId: 'T-901', solved: 1, of: 2 }, { taskId: 'T-903', solved: 1, of: 1 }],
      seconds: 637, secondsToday: 337,
    });
  });

  it('batch B counts only its stamped runs (never the unstamped ones, even when asked); the UTC day bounds secondsToday', async () => {
    expect(ok(await counts({ number: 901, batch: 'B', includeUnstamped: false }))).toEqual({ tasks: [{ taskId: 'T-902', solved: 1, of: 1 }], seconds: 637, secondsToday: 337 });
    // the B run started before midnight: the next day counts it as yesterday's, the day after that counts nothing today
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'screen', step: { number: 901, batch: 'B', includeUnstamped: false } }, Date.parse('2026-12-09T23:30:00Z'))).secondsToday).toBe(300);
    expect(ok(await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'screen', step: { number: 901, batch: 'B', includeUnstamped: false } }, Date.parse('2026-12-11T00:00:00Z'))).secondsToday).toBe(0);
  });

  it('another step\'s stamped runs never count; a step with no runs answers zeros', async () => {
    await frozenStep(902);
    await run('x-1', { step: { n: 902, batch: 'A' }, secs: 50, tasks: [['T-901', true]] });
    expect(ok(await counts({ number: 902, batch: 'A', includeUnstamped: false }))).toEqual({ tasks: [{ taskId: 'T-901', solved: 1, of: 1 }], seconds: 50, secondsToday: 50 });
    expect(ok(await counts({ number: 950, batch: 'B', includeUnstamped: false }))).toEqual({ tasks: [], seconds: 0, secondsToday: 0 });
    expect(ok(await counts({ number: 901, batch: 'A', includeUnstamped: true }, 'd'.repeat(40)))).toEqual({ tasks: [], seconds: 637, secondsToday: 337 });
  });

  it('without step the answer is step 13\'s: every screen run of the base, stamped or not, and no secondsToday', async () => {
    const r = ok(await counts());
    expect(r).toEqual({
      tasks: [{ taskId: 'T-901', solved: 2, of: 3 }, { taskId: 'T-902', solved: 1, of: 2 }, { taskId: 'T-903', solved: 1, of: 1 }],
      seconds: 40 + 100 + 200 + 30 + 300,
    });
    expect(Object.keys(r).sort()).toEqual(['seconds', 'tasks']);
    expect(await benchTaskCounts(t.pool, TENANT, { benchBase: BASE, purpose: 'screen' })).toEqual(r);
  });

  it('strict input: a malformed step is exit 2', async () => {
    for (const step of [{ number: 901, batch: 'C', includeUnstamped: false }, { number: 0, batch: 'A', includeUnstamped: false }, { number: 901, batch: 'A' },
      { number: 901, batch: 'A', includeUnstamped: 'yes' }, { number: 901, batch: 'A', includeUnstamped: false, extra: 1 }, null]) {
      expect((await cli(['bench-task-counts'], { benchBase: BASE, purpose: 'screen', step })).code, JSON.stringify(step)).toBe(2);
    }
  });
});
