import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { makeSchema, makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { lintMigration } from './migration-lint.ts';
import { checkAppendOnlyGuards } from './append-only-guards.ts';
import { seedStrategy } from '../src/evolve-loop/store.ts';
import { readStep, freezeRules, appendStepEvent, fileRequest, endStep, requestFreeze, rulesSha256, STEP_ENDED_REASON, STEP_POOL_FIXED_TEXT } from '../src/evolve-loop/steps.ts';
import {
  parseStepRules, parseStepRequest, STEP_REQUEST_INVALID, STEP_RULES_INVALID, STEP_PHASES, type StepRules2, type AnyStepRules, type StepPhase,
} from '../../shared/contracts/src/evolve-steps.ts';

// Evolution step 16, task 2 (S16-R1, R2, R3; S16-R10 item 12): migration 0076 (plan requests and events, draft rules, the pin trigger), the store and the
// owner and admin routes for steps (retry, stop, close, freeze from the draft's rules). Fixtures are synthetic: made-up shas, step numbers 9xx and 15.
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0076_evolve_step_plan.up.sql', DOWN = '0076_evolve_step_plan.down.sql';
const TENANT = 't-1';
const BASE = 'a'.repeat(40), E = 'e'.repeat(64), F = 'f'.repeat(64);
const clone = <T>(x: T): T => structuredClone(x);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const PINS = { 'evolve/runner/screen.ts': '1'.repeat(40) };
const PIN3 = { poolSha256: E, poolCount: 12, poolFileSha256: F };
const ALL_PHASES: StepPhase[] = ['build', 'batchA', 'batchB', 'select', 'report'];

const TAIL = {
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 3, base: BASE } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
};
/** A schema 2 draft with a build pool (no pin field). */
const BUILD: StepRules2 = {
  schema: 2, plan: { kind: 'measure', phases: ALL_PHASES },
  pool: { source: 'build', build: { base: BASE, missionFrom: 901, missionTo: 905, excludeCommitted: true, maxCandidates: 40 } }, ...clone(TAIL),
};
/** The runner's pool pin of BUILD: the same rules plus the three fields. */
const PINNED: StepRules2 = { ...clone(BUILD), pool: { ...clone(BUILD.pool), ...PIN3 } as StepRules2['pool'] };
/** A schema 2 draft with a reserve pool: the frozen form adds the two fields the tick fills in. */
const RESERVE: StepRules2 = {
  schema: 2, plan: { kind: 'measure', phases: ['batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] } },
  ...clone(TAIL), screening: { ...TAIL.screening, countEarlierScreen: true },
};
const RESERVE_FROZEN: StepRules2 = { ...clone(RESERVE), pool: { ...clone(RESERVE.pool), poolSha256: E, poolCount: 26 } as StepRules2['pool'] };
const withPool = (r: StepRules2, extra: Record<string, unknown>): StepRules2 => ({ ...clone(r), pool: { ...clone(r.pool), ...extra } as StepRules2['pool'] });

describe('the fixtures and migration 0076 (pure)', () => {
  it('the rules fixtures parse in their forms', () => {
    expect(parseStepRules(clone(BUILD), 'draft')).toEqual(BUILD);
    expect(parseStepRules(clone(PINNED), 'pinned')).toEqual(PINNED);
    expect(parseStepRules(clone(RESERVE), 'draft')).toEqual(RESERVE);
    expect(parseStepRules(clone(RESERVE_FROZEN), 'frozen')).toEqual(RESERVE_FROZEN);
  });

  it('is expand-only (nullable columns, a widened check, indexes, one replaced function) and passes the c80 lint with its down file', () => {
    const up = read(UP).replace(/--[^\n]*/g, '');
    expect(up).not.toMatch(/\b(rename|alter column|truncate)\b/i);
    expect(up).not.toMatch(/^\s*(delete|update)\b/im);
    expect(up).not.toMatch(/add column \w+ [^,;]*not null/i);
    expect([...up.matchAll(/drop (\w+)/gi)].map((m) => m[1].toLowerCase())).toEqual(['constraint', 'constraint']); // the two fn checks, each re-added
    expect(up).not.toMatch(/create trigger/i); // the same trigger, a new function body (the 0075 trigger count stays)
    const ao = new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers', 'evolve_step_rules', 'evolve_step_events']);
    expect(lintMigration({ name: '0076_evolve_step_plan', up: read(UP), down: read(DOWN) }, ao)).toEqual([]);
  });

  it('the down file restores the 0075 rules insert guard body exactly', () => {
    const body = (sql: string, re: RegExp) => re.exec(sql)?.[1];
    expect(body(read(DOWN), /create or replace function evolve_step_rules_insert_guard\(\)[\s\S]*?\$\$([\s\S]*?)\$\$;/))
      .toBe(body(read('0075_evolve_steps.up.sql'), /create function evolve_step_rules_insert_guard\(\)[\s\S]*?\$\$([\s\S]*?)\$\$;/));
  });
});

// ---- the DB

let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
const q = (sql: string, args: unknown[] = []) => t.pool.query(sql, args);
const sha = (r: unknown) => rulesSha256(r as AnyStepRules);
async function dbSetup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  await withAdmin(t.app);
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
}
/** a published draft (the scrub done), optionally with draft rules */
const step = (n: number, o: { state?: string; rules?: unknown; designState?: string } = {}) =>
  q(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state, state, draft_rules) values ($1, $2, 'A step', 'A goal', '# Design', $3, $4, $5::jsonb)`,
    [TENANT, n, o.designState ?? 'published', o.state ?? 'draft', o.rules === undefined ? null : JSON.stringify(o.rules)]);
/** a rules version inserted by SQL, as the CLI would: `by` is the frozen_by (the pool pin is 'runner') */
const addRules = (n: number, version: number, rules: unknown, by = 'u-owner') =>
  q(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, frozen_by) values ($1, $2, $3, $4::jsonb, $5, $6)`, [TENANT, n, version, JSON.stringify(rules), sha(rules), by]);
/** a frozen step with its version 1 (the state guard moves it to frozen) */
async function frozen(n: number, rules: unknown = BUILD) { await step(n); await addRules(n, 1, rules); await q(`update evolve_steps set state = 'frozen' where number = $1`, [n]); }
const plan = (n: number, summary: Record<string, string | number>) => tx(t.pool, (c) => appendStepEvent(c, TENANT, n, { fn: 'plan', actor: 'runner', summary, textMd: null }));
const mark = (n: number, phase: StepPhase, m: string, attempt = 1, extra: Record<string, string | number> = {}) => plan(n, { phase, attempt, mark: m, ...extra });
const count = async (sql: string, args: unknown[] = []) => (await q(sql, args)).rows[0].n as number;
/** the plan's F2 request of the build at `attempt`, in `state` (as the runner files and moves it) */
const f2 = (n: number, attempt: number, state: string) =>
  q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by, phase, attempt, state) values ($1, $2, $3, 'F2', $4::jsonb, 'runner', 'build', $5, $6)`,
    [`f2-${n}-${attempt}`, TENANT, n, JSON.stringify({ phase: 'build', attempt }), attempt, state]);
const requestRows = async (n: number) => (await q(`select fn, params, phase, attempt, state, reason, requested_by from evolve_step_requests where step_number = $1 order by created_at, id`, [n])).rows;

describe('migration 0076: up, down, up', () => {
  type Snap = Record<'tables' | 'columns' | 'constraints' | 'indexes' | 'triggers' | 'functions', string[]>;
  async function snap(pool: pg.Pool): Promise<Snap> {
    const s = async (sql: string) => (await pool.query(sql)).rows.map((r) => JSON.stringify(r)).sort();
    const ns = `current_schema()::regnamespace`;
    return {
      tables: await s(`select c.relname, c.relkind from pg_class c where c.relnamespace = ${ns} and c.relkind in ('r','S','v')`),
      columns: await s(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = current_schema()`),
      constraints: await s(`select c.relname as t, k.conname, pg_get_constraintdef(k.oid) as def from pg_constraint k join pg_class c on c.oid = k.conrelid where c.relnamespace = ${ns}`),
      indexes: await s(`select tablename, indexname, indexdef from pg_indexes where schemaname = current_schema()`),
      triggers: await s(`select c.relname as t, g.tgname, pg_get_triggerdef(g.oid) as def from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = ${ns} and not g.tgisinternal`),
      functions: await s(`select p.proname, md5(p.prosrc) as src from pg_proc p where p.pronamespace = ${ns}`),
    };
  }

  it('up adds the columns, the indexes and the widened checks; down restores the schema exactly, re-runnably; up again equals the first up', async () => {
    const s = await makeSchema({ migrate: false });
    try {
      await migrate(s.pool, 'up', 75);
      const before = await snap(s.pool);
      await s.pool.query(read(UP));
      const after = await snap(s.pool);
      const added = (k: keyof Snap) => after[k].filter((x) => !before[k].includes(x)).map((x) => JSON.parse(x));
      expect(added('columns').map((c) => `${c.table_name}.${c.column_name}:${c.is_nullable}`).sort())
        .toEqual(['evolve_step_requests.attempt:YES', 'evolve_step_requests.phase:YES', 'evolve_steps.draft_rules:YES']);
      expect(added('indexes').map((i) => i.indexname).sort()).toEqual(['evolve_step_events_plan_once', 'evolve_step_requests_phase_once']);
      expect(after.triggers).toEqual(before.triggers); // no new trigger: the 0075 guard function is replaced
      expect(after.functions).not.toEqual(before.functions);
      await s.pool.query(read(DOWN));
      expect(await snap(s.pool)).toEqual(before);
      await s.pool.query(read(DOWN)); // re-runnable
      expect(await snap(s.pool)).toEqual(before);
      await s.pool.query(read(UP));
      expect(await snap(s.pool)).toEqual(after);
      await s.pool.query(read(DOWN));
      await migrate(s.pool, 'up'); // and through the runner
      expect(await snap(s.pool)).toEqual(after);
    } finally { await s.drop(); }
  });

  it('a down with plan rows in place still runs (the narrowed checks are added not valid; new rows stay checked)', async () => {
    const s = await makeSchema();
    try {
      await s.pool.query(`insert into evolve_steps (tenant_id, number, title, goal) values ('t-1', 901, 'A step', 'A goal')`);
      await s.pool.query(`insert into evolve_step_events (tenant_id, step_number, fn, actor, summary) values ('t-1', 901, 'plan', 'runner', '{"phase":"build","attempt":1,"mark":"start"}')`);
      await s.pool.query(`insert into evolve_step_requests (id, tenant_id, step_number, fn, requested_by) values ('r-stop', 't-1', 901, 'stop', 'u-1')`);
      await s.pool.query(read(DOWN));
      const valid = (await s.pool.query(`select k.conname, k.convalidated from pg_constraint k join pg_class c on c.oid = k.conrelid
        where c.relnamespace = current_schema()::regnamespace and k.conname in ('evolve_step_events_fn_check','evolve_step_requests_fn_check') order by 1`)).rows;
      expect(valid).toEqual([{ conname: 'evolve_step_events_fn_check', convalidated: false }, { conname: 'evolve_step_requests_fn_check', convalidated: false }]);
      await expect(s.pool.query(`insert into evolve_step_events (tenant_id, step_number, fn, actor) values ('t-1', 901, 'plan', 'runner')`)).rejects.toThrow(/evolve_step_events_fn_check/);
    } finally { await s.drop(); }
  });

  it('the c80 append-only guards hold for the steps tables', async () => {
    const s = await makeSchema();
    try { expect((await checkAppendOnlyGuards(s.pool)).filter((v) => v.table.startsWith('evolve_'))).toEqual([]); } finally { await s.drop(); }
  });
});

describe('the step 15 image keeps running on schema 76 (Review Focus 2)', () => {
  // The statements below are copied from b321fbc8's server/src/cli/evolve-missions.ts (step-state, step-events, step-create, step-publish, step-request)
  // and server/src/evolve-loop/steps.ts (writeDraft, freezeRules, appendStepEvent, fileRequest); none names a column 0076 adds.
  it('its step-state, step-events, step-event, step-request, step-create, step-publish and request/draft writes run unchanged and answer as before', async () => {
    await dbSetup();
    const T = [TENANT];
    // step-create (published draft) and the site's draft write (no draft_rules column named)
    await q(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state) values ($1, $2, $3, $4, $5, 'published') on conflict (tenant_id, number) do nothing`, [TENANT, 901, 'A step', 'A goal', '# Design']);
    await q(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state, design_by) values ($1, $2, $3, $4, $5, 'pending-scrub', $6)
    on conflict (tenant_id, number) do update set title = excluded.title, goal = excluded.goal, design_md = excluded.design_md, design_state = 'pending-scrub',
      design_by = excluded.design_by, updated_at = now()
    where evolve_steps.state = 'draft'`, [TENANT, 902, 'Another', 'A goal', '# Design', 'u-1']);
    await q(`update evolve_steps set design_md = $3, title = coalesce($4, title), goal = coalesce($5, goal), design_state = 'published', updated_at = now() where tenant_id = $1 and number = $2`, [TENANT, 902, '# Scrubbed', null, null]);
    // a freeze as the step 15 image writes it (schema 1 rules, pins, state forward, an F1 event) and a request, a claim and an event
    const rules1 = { schema: 1, pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train'] }, poolSha256: E, poolCount: 26 },
      screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 }, select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
      calibration: { trainRuns: 16 }, reviews: { perDay: 3 } };
    await q(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, code_pins, frozen_by) values ($1, $2, $3, $4::jsonb, $5, $6::jsonb, $7)`, [TENANT, 901, 1, JSON.stringify(rules1), sha(rules1), JSON.stringify(PINS), 'u-owner']);
    await q(`update evolve_steps set state = 'frozen', updated_at = now() where tenant_id = $1 and number = $2`, [TENANT, 901]);
    await q(`insert into evolve_step_events (tenant_id, step_number, fn, actor, summary, text_md) values ($1, $2, $3, $4, $5::jsonb, $6)`, [TENANT, 901, 'F1', 'runner', JSON.stringify({ version: 1, pins: 1 }), null]);
    for (const [id, fn] of [['r-a', 'F5'], ['r-b', 'F3']]) await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by) values ($1, $2, $3, $4, $5::jsonb, $6)`, [id, TENANT, 901, fn, fn === 'F3' ? JSON.stringify({ base: BASE, n: 16 }) : '{}', 'u-1']);
    // step 16's rows beside them, before any of the old queries below: a plan request with its phase columns and a plan event
    const filed = await tx(t.pool, (c) => fileRequest(c, TENANT, 901, { fn: 'F2', phase: 'build', attempt: 1 }, 'runner'));
    expect(filed.kind).toBe('ok');
    await mark(901, 'build', 'start');
    // step-request: pending -> claimed
    const r = (await q(`select state, fn, params, requested_by from evolve_step_requests where tenant_id = $1 and id = $2 for update`, [TENANT, 'r-b'])).rows[0];
    expect(r).toEqual({ state: 'pending', fn: 'F3', params: { base: BASE, n: 16 }, requested_by: 'u-1' });
    await q(`update evolve_step_requests set state = $3, reason = $4, updated_at = now() where tenant_id = $1 and id = $2`, [TENANT, 'r-b', 'claimed', null]);
    // step-state (the four queries)
    const s = (await q(`select number, state, title, goal, design_md, design_state, golive from evolve_steps where tenant_id = $1 and state in ('draft', 'frozen')
      order by (state = 'frozen') desc, number desc limit 1`, T)).rows[0];
    expect(s).toEqual({ number: 901, state: 'frozen', title: 'A step', goal: 'A goal', design_md: '# Design', design_state: 'published', golive: null });
    const d = (await q(`select number, title, goal, design_md, design_state from evolve_steps where tenant_id = $1 and state = 'draft' and design_state = 'pending-scrub'
      and number <> $2 order by number desc limit 1`, [TENANT, s.number])).rows[0];
    expect(d).toBeUndefined();
    const rr = (await q(`select version, rules, rules_sha256, code_pins from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version desc limit 1`, [TENANT, s.number])).rows[0];
    expect(rr).toEqual({ version: 1, rules: rules1, rules_sha256: sha(rules1), code_pins: PINS });
    const pend = (await q(`select id, fn, params, requested_by, created_at from evolve_step_requests where tenant_id = $1 and step_number = $2 and state = 'pending'
      order by created_at, id`, [TENANT, s.number])).rows;
    expect(pend.map((x) => [x.id, x.fn, x.params, x.requested_by])).toEqual([['r-a', 'F5', {}, 'u-1'], [(filed as { id: string }).id, 'F2', { phase: 'build', attempt: 1 }, 'runner']]); // the old read sees the plan request with its old columns
    const claimed = (await q(`select id, fn, updated_at from evolve_step_requests where tenant_id = $1 and step_number = $2 and state = 'claimed'
      order by updated_at, id`, [TENANT, s.number])).rows;
    expect(claimed.map((x) => x.id)).toEqual(['r-b']);
    // step-events
    const rows = (await q(`select id::text as id, fn, actor, at, summary from evolve_step_events
      where tenant_id = $1 and step_number = $2 and ($3::text is null or fn = $3) and ($4::timestamptz is null or at >= $4::timestamptz)
      order by at desc, id desc limit $5`, [TENANT, 901, 'F1', null, 500])).rows;
    expect(rows.map((x) => [x.fn, x.actor, x.summary])).toEqual([['F1', 'runner', { version: 1, pins: 1 }]]);
    const all = (await q(`select id::text as id, fn, actor, at, summary from evolve_step_events
      where tenant_id = $1 and step_number = $2 and ($3::text is null or fn = $3) and ($4::timestamptz is null or at >= $4::timestamptz)
      order by at desc, id desc limit $5`, [TENANT, 901, null, null, 500])).rows; // no kind filter: the plan event is returned as one more row of the same shape
    expect(all.map((x) => [x.fn, x.summary.mark ?? null])).toEqual([['plan', 'start'], ['F1', null]]);
    expect((await q(`select min(at) as at from evolve_step_events where tenant_id = $1 and step_number = $2`, [TENANT, 901])).rows[0].at).toBeInstanceOf(Date);
    // step-close of the step 15 image (frozen -> closed) works too
    await q(`update evolve_steps set state = $3, updated_at = now() where tenant_id = $1 and number = $2`, [TENANT, 901, 'closed']);
    expect(await count(`select count(*)::int as n from evolve_steps where state = 'closed'`)).toBe(1);
  });
});

describe('the rules trigger (S16-R3)', () => {
  it('a human version of a build pool may not carry a pin field; a reserve pool\'s own two fields and schema 1 are unaffected', async () => {
    await dbSetup();
    await step(901);
    await addRules(901, 1, BUILD);
    for (const extra of [{ poolSha256: E }, { poolCount: 12 }, { poolFileSha256: F }, PIN3]) {
      await expect(addRules(901, 2, withPool(BUILD, extra)), JSON.stringify(Object.keys(extra))).rejects.toThrow(/only the runner writes a pool pin/);
      await expect(addRules(901, 2, withPool(BUILD, extra), 'u-other')).rejects.toThrow(/only the runner writes a pool pin/);
    }
    await addRules(901, 2, withPool(BUILD, { build: { ...(BUILD.pool as { build: object }).build, maxCandidates: 41 } })); // a human amendment before the pin
    await step(902);
    await addRules(902, 1, RESERVE_FROZEN); // a reserve pool carries poolSha256 and poolCount from its freeze
    expect(await count(`select count(*)::int as n from evolve_step_rules where step_number in (901, 902)`)).toBe(3);
  });

  it('the pool pin: accepted once, on a schema 2 build pool without pins, differing in the three fields only; every later version is refused', async () => {
    await dbSetup();
    await frozen(901, BUILD);
    await addRules(901, 2, PINNED, 'runner');
    expect((await q(`select version, frozen_by from evolve_step_rules where step_number = 901 order by version`)).rows).toEqual([{ version: 1, frozen_by: 'u-owner' }, { version: 2, frozen_by: 'runner' }]);
    await expect(addRules(901, 3, PINNED, 'runner')).rejects.toThrow(/pool is pinned/);
    await expect(addRules(901, 3, BUILD)).rejects.toThrow(/pool is pinned/);
    await expect(addRules(901, 3, withPool(PINNED, { poolCount: 13 }), 'u-owner')).rejects.toThrow(/pool is pinned/);
    expect(await count(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).toBe(2);
  });

  it('a pin on top of a human amendment (version 2) is accepted when it equals that version apart from the pins', async () => {
    await dbSetup();
    await frozen(902, BUILD);
    const amended = withPool(BUILD, { build: { ...(BUILD.pool as { build: object }).build, maxCandidates: 30 } });
    await addRules(902, 2, amended);
    await addRules(902, 3, withPool(amended, PIN3), 'runner');
    expect(await count(`select count(*)::int as n from evolve_step_rules where step_number = 902`)).toBe(3);
  });

  it('a pool pin is refused when: there is no previous version, the previous is a reserve pool or schema 1, the rules differ elsewhere, the pool differs apart from the pins, or a pin field is missing', async () => {
    await dbSetup();
    await step(901);
    await expect(addRules(901, 1, PINNED, 'runner')).rejects.toThrow(/follows a schema 2 build pool/); // no previous version
    await step(902);
    await addRules(902, 1, RESERVE_FROZEN);
    await expect(addRules(902, 2, withPool(RESERVE_FROZEN, { poolFileSha256: F }), 'runner')).rejects.toThrow(/follows a schema 2 build pool/); // a reserve pool
    await step(903);
    await addRules(903, 1, { schema: 1, pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train'] }, poolSha256: E, poolCount: 26 },
      screening: TAIL.screening, select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 }, calibration: TAIL.calibration, reviews: TAIL.reviews });
    await expect(addRules(903, 2, PINNED, 'runner')).rejects.toThrow(/follows a schema 2 build pool/); // schema 1
    await frozen(904, BUILD);
    const bad: [string, unknown][] = [
      ['screening differs', { ...clone(PINNED), screening: { ...PINNED.screening, dailyCapMin: 200 } }],
      ['plan differs', { ...clone(PINNED), plan: { kind: 'measure', phases: ['build', 'batchA'] } }],
      ['build range differs', withPool(PINNED, { build: { ...(BUILD.pool as { build: object }).build, missionTo: 906 } })],
      ['an extra pool field', withPool(PINNED, { extra: 1 })],
      ['poolFileSha256 missing', (() => { const r = clone(PINNED); delete (r.pool as unknown as Record<string, unknown>).poolFileSha256; return r; })()],
      ['poolSha256 missing', (() => { const r = clone(PINNED); delete (r.pool as unknown as Record<string, unknown>).poolSha256; return r; })()],
      ['poolCount missing', (() => { const r = clone(PINNED); delete (r.pool as unknown as Record<string, unknown>).poolCount; return r; })()],
      ['no pin at all', clone(BUILD)],
      ['the pool turns reserve', withPool(RESERVE_FROZEN, { poolFileSha256: F })],
    ];
    for (const [name, rules] of bad) await expect(addRules(904, 2, rules, 'runner'), name).rejects.toThrow(/evolve_step_rules: a pool pin/);
    expect(await count(`select count(*)::int as n from evolve_step_rules where step_number = 904`)).toBe(1);
  });

  it('the existing rules (step 15) still follow the version sequence, and a bench-run carried step still refuses a version', async () => {
    await dbSetup();
    await step(901);
    await addRules(901, 1, BUILD);
    await expect(addRules(901, 3, withPool(BUILD, { build: { ...(BUILD.pool as { build: object }).build, maxCandidates: 41 } }))).rejects.toThrow(/next rules version is 2/);
    await expect(addRules(999, 1, BUILD)).rejects.toThrow(/no such step/);
  });
});

describe('the new columns and indexes', () => {
  it('a request names its phase and attempt together (1 to 3, a known phase), once per (step, phase, attempt); plan and stop are functions now', async () => {
    await dbSetup();
    await step(901);
    const ins = (id: string, fn: string, phase: string | null, attempt: number | null) =>
      q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, requested_by, phase, attempt) values ($1, $2, 901, $3, 'u-1', $4, $5)`, [id, TENANT, fn, phase, attempt]);
    await ins('a', 'F2', 'build', 1);
    await expect(ins('b', 'F2', 'build', 1)).rejects.toThrow(/evolve_step_requests_phase_once/);
    await ins('c', 'F2', 'build', 2);
    await ins('d', 'plan', 'batchA', 1);
    await ins('e', 'stop', null, null);
    await ins('f', 'stop', null, null); // requests without a phase are not keyed
    await ins('g', 'F5', null, null);
    await expect(ins('h', 'F2', 'build', 4)).rejects.toThrow(/evolve_step_requests_attempt_check/);
    await expect(ins('i', 'F2', 'build', 0)).rejects.toThrow(/evolve_step_requests_attempt_check/);
    await expect(ins('j', 'F2', 'tidy', 1)).rejects.toThrow(/evolve_step_requests_phase_check/);
    await expect(ins('k', 'F2', 'build', null)).rejects.toThrow(/evolve_step_requests_phase_attempt_check/);
    await expect(ins('l', 'F2', null, 1)).rejects.toThrow(/evolve_step_requests_phase_attempt_check/);
    await expect(ins('m', 'F9', null, null)).rejects.toThrow(/evolve_step_requests_fn_check/);
    for (const p of STEP_PHASES) await ins(`p-${p}`, 'F3', p, 3);
  });

  it('a plan mark is written once per (step, phase, attempt, mark); another attempt or mark or step is fine; the new function name is accepted for events', async () => {
    await dbSetup();
    await step(901); await step(902);
    await mark(901, 'build', 'start');
    await expect(mark(901, 'build', 'start')).rejects.toThrow(/evolve_step_events_plan_once/);
    await mark(901, 'build', 'done');
    await mark(901, 'build', 'start', 2);
    await mark(901, 'batchA', 'start');
    await mark(902, 'build', 'start');
    // the key is for `plan` events only
    await tx(t.pool, (c) => appendStepEvent(c, TENANT, 901, { fn: 'F2', actor: 'runner', summary: { phase: 'build', attempt: 1, mark: 'start' }, textMd: null }));
    await tx(t.pool, (c) => appendStepEvent(c, TENANT, 901, { fn: 'F2', actor: 'runner', summary: { phase: 'build', attempt: 1, mark: 'start' }, textMd: null }));
    await expect(q(`insert into evolve_step_events (tenant_id, step_number, fn, actor) values ($1, 901, 'plan2', 'runner')`, [TENANT])).rejects.toThrow(/evolve_step_events_fn_check/);
    await expect(q(`update evolve_step_events set text_md = 'x'`)).rejects.toThrow(/append-only/);
  });
});

// ---- the store and the routes

async function routeSetup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  const A = await withAdmin(t.app);
  const mina = (await A.member('Mina')).b;
  const kai = await A.member('Kai');
  await q(`update users set role = 'admin' where id = $1`, [kai.id]); // a second administrator, not the owner
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
  return { owner: A.admin, ownerId: A.adminId, mina, kai: kai.b };
}
const DRAFT = { title: 'A step', goal: 'A goal for the step.', designMd: '# A step\n\nThe design.' };
const audits = async (action: string) => (await q(`select subject, detail from audit_events where action = $1 order by seq`, [action])).rows;
const stateOf = async (n: number) => (await q(`select state from evolve_steps where number = $1`, [n])).rows[0].state as string;

describe('PUT, freeze from the draft rules, and the step read (S16-R2, R8)', () => {
  it('PUT stores schema 2 draft rules (400 for schema 1, a pin field or any other shape), an edit without rules keeps them, and the read returns them', async () => {
    const { owner, kai } = await routeSetup();
    expect((await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, rules: clone(BUILD) })).body.draftRules).toEqual(BUILD);
    expect((await q(`select draft_rules from evolve_steps where number = 901`)).rows[0].draft_rules).toEqual(BUILD);
    const bad: unknown[] = [withPool(BUILD, PIN3), withPool(BUILD, { poolSha256: E }), { ...clone(BUILD), extra: 1 }, { ...clone(BUILD), schema: 1 }, 'rules', [], null,
      withPool(RESERVE_FROZEN, {}), { ...clone(BUILD), plan: { kind: 'measure', phases: ['batchA'] } },
      // S16-R9: a range only, never a mission list (and no id under any key)
      (() => { const r = clone(BUILD) as Record<string, any>; r.pool.build.missions = ['M-901', 'M-902']; return r; })(), { ...clone(BUILD), note: 't901' }];
    for (const rules of bad) {
      const r = await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, rules });
      expect(r.status, JSON.stringify(rules).slice(0, 60)).toBe(400);
      expect(JSON.stringify(r.body)).not.toContain(E);
    }
    expect((await q(`select draft_rules from evolve_steps where number = 901`)).rows[0].draft_rules).toEqual(BUILD);
    expect((await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, title: 'Edited' })).body).toMatchObject({ title: 'Edited', draftRules: BUILD });
    expect((await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, rules: clone(RESERVE) })).body.draftRules).toEqual(RESERVE);
    expect((await kai.req('GET', '/evolve/steps/901')).body.draftRules).toEqual(RESERVE); // rules hold numbers and symbols only, so another administrator sees them
    expect((await audits('evolve.step.draft')).at(-1)).toMatchObject({ detail: { number: 901, rules: true } });
    expect((await q(`select state from evolve_steps where number = 901`)).rows[0].state).toBe('draft');
    expect((await owner.req('PUT', '/evolve/steps/902', DRAFT)).body.draftRules).toBeNull();
  });

  it('the freeze with `{}` files F1 with the draft\'s rules; with `{rules}` it files an amendment; without either it is 400; it answers 409 for equal rules, a pinned pool, a pending design', async () => {
    const { owner, ownerId } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, rules: clone(BUILD) });
    const pending = await owner.req('POST', '/evolve/steps/901/freeze', {});
    expect([pending.status, pending.body.message]).toEqual([409, 'The design is waiting for the scrub; freeze it once it is published.']);
    await q(`update evolve_steps set design_state = 'published' where number = 901`);
    const f = await owner.req('POST', '/evolve/steps/901/freeze', {});
    expect(f.status).toBe(200);
    expect((await q(`select fn, params, requested_by, phase, attempt from evolve_step_requests`)).rows).toEqual([{ fn: 'F1', params: { rules: BUILD }, requested_by: ownerId, phase: null, attempt: null }]);
    expect((await audits('evolve.step.freeze'))[0]).toMatchObject({ detail: { number: 901, rulesSha256: rulesSha256(BUILD) } });
    expect(parseStepRequest({ fn: 'F1', ...(await q(`select params from evolve_step_requests`)).rows[0].params })).toEqual({ fn: 'F1', rules: BUILD }); // the runner re-validates
    // the runner's freeze, then the same draft again is "unchanged"; a reserve pool's filled-in fields do not make it differ
    await tx(t.pool, (c) => freezeRules(c, TENANT, 901, BUILD, ownerId, PINS, 'runner'));
    expect((await owner.req('POST', '/evolve/steps/901/freeze', {})).body.message).toBe('These rules equal the current version.');
    await owner.req('PUT', '/evolve/steps/902', { ...DRAFT, rules: clone(RESERVE) });
    await q(`update evolve_steps set design_state = 'published' where number = 902`);
    await tx(t.pool, (c) => freezeRules(c, TENANT, 902, RESERVE_FROZEN, ownerId, PINS, 'runner'));
    expect((await owner.req('POST', '/evolve/steps/902/freeze', {})).body.message).toBe('These rules equal the current version.');
    // an amendment through `rules` (a draft form body), and a pin makes the rules final
    const amended = withPool(BUILD, { build: { ...(BUILD.pool as { build: object }).build, maxCandidates: 30 } });
    expect((await owner.req('POST', '/evolve/steps/901/freeze', { rules: amended })).status).toBe(200);
    expect((await owner.req('POST', '/evolve/steps/901/freeze', { rules: withPool(BUILD, PIN3) })).status).toBe(400); // a pin field in the draft form
    await addRules(901, 2, amended);
    await addRules(901, 3, withPool(amended, PIN3), 'runner');
    const pinned = await owner.req('POST', '/evolve/steps/901/freeze', { rules: BUILD });
    expect([pinned.status, pinned.body.message]).toEqual([409, 'The pool is pinned, so the rules are final.']);
    // no rules at all, an unknown step, a body of another shape
    await owner.req('PUT', '/evolve/steps/903', DRAFT);
    await q(`update evolve_steps set design_state = 'published' where number = 903`);
    const none = await owner.req('POST', '/evolve/steps/903/freeze', {});
    expect([none.status, none.body.message]).toEqual([400, STEP_RULES_INVALID]);
    expect((await owner.req('POST', '/evolve/steps/904/freeze', {})).status).toBe(404);
    expect((await owner.req('POST', '/evolve/steps/903/freeze', { rules: BUILD, extra: 1 })).status).toBe(400);
    expect(await count(`select count(*)::int as n from evolve_step_requests where step_number = 903`)).toBe(0);
  });

  it('phases, waitingOn and attention come from the plan events (the runner\'s state machine is read, never recomputed)', async () => {
    const { owner, kai } = await routeSetup();
    const put = (await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, rules: clone(BUILD) })).body;
    expect(put).toMatchObject({ waitingOn: 'runner', attention: false }); // pending-scrub: the runner's scrub first, no badge yet
    expect(put.phases).toEqual(ALL_PHASES.map((phase) => ({ phase, state: 'todo', attempt: 0 }))); // `at` and `reason` are absent, not null
    await q(`update evolve_steps set design_state = 'published' where number = 901`);
    expect((await owner.req('GET', '/evolve/steps/901')).body).toMatchObject({ waitingOn: 'owner-freeze', attention: true }); // a published draft waits for the owner's freeze
    await q(`delete from evolve_steps where number = 901`);
    await frozen(901, BUILD);
    const g = async () => (await owner.req('GET', '/evolve/steps/901')).body;
    expect(await g()).toMatchObject({ draftRules: null, attention: false, waitingOn: null, phases: ALL_PHASES.map((phase) => ({ phase, state: 'todo' })) });
    await mark(901, 'build', 'start', 1, { waitingOn: 'runner' });
    await mark(901, 'build', 'failed', 1, { waitingOn: 'owner-retry', reason: 'the build ended without a pool' });
    let b = await g();
    expect(b.phases[0]).toEqual({ phase: 'build', state: 'failed', attempt: 1, at: expect.any(String), reason: 'the build ended without a pool' });
    expect([b.waitingOn, b.attention]).toEqual(['owner-retry', true]);
    expect((await kai.req('GET', '/evolve/steps/901')).body.attention).toBe(true);
    await mark(901, 'build', 'start', 2, { waitingOn: 'runner' });
    b = await g();
    expect(b.phases[0]).toEqual({ phase: 'build', state: 'running', attempt: 2, at: expect.any(String) }); // a start mark has no reason: the key is absent
    expect([b.waitingOn, b.attention]).toEqual(['runner', false]);
    await mark(901, 'build', 'done', 2, { waitingOn: 'runner' });
    await mark(901, 'batchA', 'start', 1, { waitingOn: 'runner' });
    await mark(901, 'batchA', 'done', 1, { waitingOn: 'runner' });
    b = await g();
    expect(b.phases.map((p: { phase: string; state: string; attempt: number }) => [p.phase, p.state, p.attempt])).toEqual([
      ['build', 'done', 2], ['batchA', 'done', 1], ['batchB', 'todo', 0], ['select', 'todo', 0], ['report', 'todo', 0]]);
    await plan(901, { mark: 'ready', waitingOn: 'controller' });
    expect([(await g()).waitingOn, (await g()).attention]).toEqual(['controller', false]);
    await plan(901, { mark: 'ready', waitingOn: 'owner-close' });
    expect([(await g()).waitingOn, (await g()).attention]).toEqual(['owner-close', true]);
    expect(await readStep(t.pool, TENANT, 901)).toMatchObject({ waitingOn: 'owner-close', attention: true });
    await q(`update evolve_steps set state = 'closed' where number = 901`);
    expect([(await g()).waitingOn, (await g()).attention]).toEqual([null, false]); // an ended step waits for nobody on the owner's account
    await plan(901, { mark: 'ready', waitingOn: 'controller' });
    expect([(await g()).waitingOn, (await g()).attention]).toEqual(['controller', false]); // a closed step whose select ships still waits for the controller's go-live
  });

  it('a step with 230 notes still reads its phases from the plan events, not from the capped event list', async () => {
    const { owner } = await routeSetup();
    await frozen(901, BUILD);
    await mark(901, 'build', 'start', 1, { waitingOn: 'runner' });
    for (let i = 0; i < 230; i++) await tx(t.pool, (c) => appendStepEvent(c, TENANT, 901, { fn: 'note', actor: 'runner', summary: { i }, textMd: null }));
    const b = (await owner.req('GET', '/evolve/steps/901')).body;
    expect(b.events.length).toBe(200);
    expect(b.phases[0]).toMatchObject({ phase: 'build', state: 'running' });
    expect(b.waitingOn).toBe('runner');
  });
});

describe('the owner routes: 403 for a member and for a non-first administrator, 400 and 404 for bad input', () => {
  it('retry, stop and close are owner-only and store nothing for anyone else', async () => {
    const { owner, mina, kai } = await routeSetup();
    await frozen(901, BUILD);
    await mark(901, 'build', 'failed');
    await mark(901, 'batchA', 'start');
    const calls: [string, unknown][] = [['/evolve/steps/901/retry', { phase: 'build' }], ['/evolve/steps/901/stop', {}], ['/evolve/steps/901/close', { outcome: 'abandoned' }],
      ['/evolve/steps/901/retry', {}], ['/evolve/steps/901/close', { outcome: 'nope' }]];
    for (const [url, body] of calls) {
      const m = await mina.req('POST', url, body);
      expect([m.status, m.body.message], `member ${url}`).toEqual([403, 'Only an administrator can do this.']);
      const k = await kai.req('POST', url, body);
      expect([k.status, k.body.message], `admin ${url}`).toEqual([403, 'Only the owner (the first administrator) can do this.']);
    }
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(0);
    expect(await stateOf(901)).toBe('frozen');
    // the owner: unknown step 404; a bad number 404; bad bodies 400 with fixed text and no value
    expect((await owner.req('POST', '/evolve/steps/902/retry', { phase: 'build' })).status).toBe(404);
    expect((await owner.req('POST', '/evolve/steps/902/stop', {})).status).toBe(404);
    expect((await owner.req('POST', '/evolve/steps/902/close', { outcome: 'abandoned' })).status).toBe(404);
    expect((await owner.req('POST', '/evolve/steps/0/stop', {})).status).toBe(404);
    const hostile: [string, unknown][] = [
      ['retry', {}], ['retry', { phase: 'T-901' }], ['retry', { phase: 'build', attempt: 2 }], ['retry', { phase: ['build'] }], ['retry', 'build'], ['retry', { phase: 'x'.repeat(5000) }],
      ['stop', { phase: 'build' }], ['stop', { fn: 'stop' }], ['close', {}], ['close', { outcome: 'frozen' }], ['close', { outcome: 'closed', force: true }], ['close', { outcome: 7 }],
    ];
    for (const [route, body] of hostile) {
      const r = await owner.req('POST', `/evolve/steps/901/${route}`, body);
      expect(r.status, `${route} ${JSON.stringify(body)?.slice(0, 40)}`).toBe(400);
      expect(r.body.message).toBe('The request is not valid.');
      expect(JSON.stringify(r.body)).not.toMatch(/T-901|xxxxx|force/);
    }
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(0);
    expect((await audits('evolve.step.retry')).length + (await audits('evolve.step.stop')).length + (await audits('evolve.step.close')).length).toBe(0);
  });
});

describe('retry (S16-R1, R2)', () => {
  it('files each phase\'s request at attempt + 1 from the plan alone, in the shape the contract parses, audited', async () => {
    const { owner, ownerId } = await routeSetup();
    await frozen(901, BUILD);
    for (const p of ALL_PHASES) await mark(901, p, 'failed', 1, { waitingOn: 'owner-retry', reason: 'a fixed reason' });
    for (const p of ALL_PHASES) {
      const r = await owner.req('POST', '/evolve/steps/901/retry', { phase: p });
      expect(r.status, p).toBe(200);
    }
    const rows = await requestRows(901);
    expect(rows.map((x) => [x.fn, x.phase, x.attempt, x.params])).toEqual([
      ['F2', 'build', 2, { phase: 'build', attempt: 2 }],
      ['plan', 'batchA', 2, { phase: 'batchA', attempt: 2 }],
      ['plan', 'batchB', 2, { phase: 'batchB', attempt: 2 }],
      ['F3', 'select', 2, { mode: 'select', phase: 'select', attempt: 2 }],
      ['F6', 'report', 2, { kind: 'result', phase: 'report', attempt: 2 }],
    ]);
    for (const x of rows) {
      expect(x.requested_by).toBe(ownerId);
      expect(x.state).toBe('pending');
      expect(parseStepRequest({ fn: x.fn, ...x.params })).toMatchObject({ fn: x.fn }); // the runner re-validates what the route stored
    }
    expect((await audits('evolve.step.retry')).map((a) => a.detail)).toEqual(ALL_PHASES.map((phase) => ({ number: 901, phase, attempt: 2, request: expect.any(String) })));
    const body = (await owner.req('GET', '/evolve/steps/901')).body;
    expect(body.requests.map((x: { fn: string }) => x.fn).sort()).toEqual(['F2', 'F3', 'F6', 'plan', 'plan']);
  });

  it('refuses with a fixed 409 and stores nothing: a draft, a phase not in the plan, a phase that has not failed, a double retry, the third attempt\'s failure, an ended step', async () => {
    const { owner } = await routeSetup();
    const retry = async (n: number, phase: string) => { const r = await owner.req('POST', `/evolve/steps/${n}/retry`, { phase }); return [r.status, r.body.message]; };
    await step(902, { rules: BUILD });
    expect(await retry(902, 'build')).toEqual([409, 'This step is not frozen, so it has no plan to retry.']);
    await frozen(901, RESERVE_FROZEN);
    expect(await retry(901, 'build')).toEqual([409, 'This phase is not part of the step\'s plan.']); // a reserve plan has no build
    expect(await retry(901, 'batchA')).toEqual([409, 'This phase has not failed, so there is nothing to retry.']); // todo
    await mark(901, 'batchA', 'start');
    expect(await retry(901, 'batchA')).toEqual([409, 'This phase has not failed, so there is nothing to retry.']); // running
    await mark(901, 'batchA', 'done');
    expect(await retry(901, 'batchA')).toEqual([409, 'This phase has not failed, so there is nothing to retry.']); // done
    await mark(901, 'batchB', 'failed', 1, { waitingOn: 'owner-retry' });
    expect(await retry(901, 'batchB')).toEqual([200, undefined]);
    expect(await retry(901, 'batchB')).toEqual([409, 'A retry of this phase is already filed; wait for the runner.']); // a double retry
    expect(await count(`select count(*)::int as n from evolve_step_requests where step_number = 901`)).toBe(1);
    // attempt 2 fails, attempt 3 is filed, fails, and the cap holds
    await mark(901, 'batchB', 'failed', 2, { waitingOn: 'owner-retry' });
    expect(await retry(901, 'batchB')).toEqual([200, undefined]);
    await mark(901, 'batchB', 'failed', 3, { waitingOn: 'owner-retry' });
    expect(await retry(901, 'batchB')).toEqual([409, 'This phase has used its 3 attempts; only closing or abandoning the step remains.']);
    expect((await requestRows(901)).map((x) => [x.phase, x.attempt])).toEqual([['batchB', 2], ['batchB', 3]]);
    // an ended step
    await q(`update evolve_steps set state = 'abandoned' where number = 901`);
    expect(await retry(901, 'batchB')).toEqual([409, 'This step is closed or abandoned; nothing can be retried.']);
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(2);
    expect((await audits('evolve.step.retry')).length).toBe(2);
  });

  it('a build retry is refused once the pool is pinned (S16-R2), and files nothing', async () => {
    const { owner } = await routeSetup();
    await frozen(901, BUILD);
    await addRules(901, 2, PINNED, 'runner');
    await mark(901, 'build', 'failed');
    const r = await owner.req('POST', '/evolve/steps/901/retry', { phase: 'build' });
    expect([r.status, r.body.message]).toEqual([409, 'The pool is pinned, so the build cannot run again.']);
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(0);
  });

  it('the open-request cap answers 409 and files nothing', async () => {
    const { owner } = await routeSetup();
    await frozen(901, BUILD);
    await mark(901, 'build', 'failed');
    for (let i = 0; i < 10; i++) await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, requested_by) values ($1, $2, 901, 'F5', 'u-1')`, [`open-${i}`, TENANT]);
    const r = await owner.req('POST', '/evolve/steps/901/retry', { phase: 'build' });
    expect([r.status, r.body.message]).toEqual([409, 'This step already has 10 open requests; wait for the runner to serve them.']);
    expect(await count(`select count(*)::int as n from evolve_step_requests where phase is not null`)).toBe(0);
  });
});

describe('stop (S16-R4)', () => {
  it('files {fn: stop} only while the build phase runs, once, and nothing otherwise', async () => {
    const { owner, ownerId } = await routeSetup();
    const stop = async (n: number) => { const r = await owner.req('POST', `/evolve/steps/${n}/stop`, {}); return [r.status, r.body.message]; };
    await step(902, { rules: BUILD });
    expect(await stop(902)).toEqual([409, 'The build is not running, so there is nothing to stop.']); // a draft
    await frozen(901, BUILD);
    expect(await stop(901)).toEqual([409, 'The build is not running, so there is nothing to stop.']); // todo
    await mark(901, 'build', 'start');
    await f2(901, 1, 'claimed');
    expect(await stop(901)).toEqual([200, undefined]);
    expect((await requestRows(901)).filter((r) => r.fn === 'stop')).toEqual([{ fn: 'stop', params: {}, phase: null, attempt: null, state: 'pending', reason: null, requested_by: ownerId }]);
    expect(await stop(901)).toEqual([409, 'A stop is already filed; wait for the runner.']);
    await q(`update evolve_step_requests set state = 'done' where step_number = 901`);
    await mark(901, 'build', 'failed', 1, { reason: 'stopped by the owner' });
    expect(await stop(901)).toEqual([409, 'The build is not running, so there is nothing to stop.']);
    await frozen(903, RESERVE_FROZEN);
    await mark(903, 'batchA', 'start');
    expect(await stop(903)).toEqual([409, 'The build is not running, so there is nothing to stop.']); // another phase running
    expect(await count(`select count(*)::int as n from evolve_step_requests where fn = 'stop'`)).toBe(1);
    expect((await audits('evolve.step.stop')).length).toBe(1);
    expect(parseStepRequest({ fn: 'stop' })).toEqual({ fn: 'stop' });
  });
});

describe('close and abandon (S16-R2; item 12)', () => {
  it('close needs a frozen step whose newest plan mark is ready; abandon works from draft or frozen; both refuse while the build runs, with no row and no state change', async () => {
    const { owner } = await routeSetup();
    const end = async (n: number, outcome: string) => { const r = await owner.req('POST', `/evolve/steps/${n}/close`, { outcome }); return [r.status, r.body.message]; };
    await step(902, { rules: BUILD });
    expect(await end(902, 'closed')).toEqual([409, 'This step is a draft; it can only be abandoned.']);
    await frozen(901, BUILD);
    expect(await end(901, 'closed')).toEqual([409, 'The plan has not reached ready; close the step once it has.']);
    await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, requested_by) values ('r-open', $1, 901, 'F5', 'u-1')`, [TENANT]);
    await mark(901, 'build', 'start');
    await f2(901, 1, 'claimed');
    expect(await end(901, 'abandoned')).toEqual([409, 'The build is running; stop it first, then try again.']);
    expect(await end(901, 'closed')).toEqual([409, 'The build is running; stop it first, then try again.']);
    expect(await stateOf(901)).toBe('frozen');
    expect(await requestRows(901)).toEqual([expect.objectContaining({ fn: 'F5', state: 'pending', reason: null }), expect.objectContaining({ fn: 'F2', state: 'claimed' })]); // no stop is filed by the refused abandon
    expect(await count(`select count(*)::int as n from evolve_step_events where fn = 'note'`)).toBe(0);
    expect((await audits('evolve.step.close')).length).toBe(0);
    // after the stop the build is failed: close still needs ready, and ready must be the newest mark
    await mark(901, 'build', 'failed', 1, { reason: 'stopped by the owner' });
    expect(await end(901, 'closed')).toEqual([409, 'The plan has not reached ready; close the step once it has.']);
    await plan(901, { mark: 'ready', waitingOn: 'owner-close' });
    await mark(901, 'batchA', 'start');
    expect(await end(901, 'closed')).toEqual([409, 'The plan has not reached ready; close the step once it has.']);
    expect(await end(901, 'abandoned')).toEqual([200, undefined]);
    expect(await stateOf(901)).toBe('abandoned');
    expect((await requestRows(901))[0]).toMatchObject({ state: 'refused', reason: STEP_ENDED_REASON });
    // a draft is abandoned; an unknown step is 404; an ended step is 409
    expect(await end(902, 'abandoned')).toEqual([200, undefined]);
    expect(await end(902, 'abandoned')).toEqual([409, 'This step is already closed or abandoned.']);
    expect(await end(901, 'closed')).toEqual([409, 'This step is already closed or abandoned.']);
    expect((await owner.req('POST', '/evolve/steps/903/close', { outcome: 'abandoned' })).status).toBe(404);
  });

  it('a close at ready: state closed, every pending and claimed request refused with the fixed reason (done ones kept), a note event, audited; nothing more can be filed (item 12)', async () => {
    const { owner } = await routeSetup();
    await frozen(901, BUILD);
    await mark(901, 'build', 'done', 1, { waitingOn: 'runner' });
    for (const [id, fn, st] of [['r-1', 'F5', 'pending'], ['r-2', 'F3', 'claimed'], ['r-3', 'F4', 'done'], ['r-4', 'F5', 'refused']]) {
      await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, state, reason, requested_by) values ($1, $2, 901, $3, '{}', $4, $5, 'u-1')`,
        [id, TENANT, fn, st, st === 'refused' ? 'an earlier reason' : null]);
    }
    await plan(901, { mark: 'ready', waitingOn: 'owner-close' });
    expect((await owner.req('GET', '/evolve/steps/901')).body).toMatchObject({ waitingOn: 'owner-close', attention: true });
    const r = await owner.req('POST', '/evolve/steps/901/close', { outcome: 'closed' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: 'closed', waitingOn: null, attention: false });
    expect((await q(`select id, state, reason from evolve_step_requests order by id`)).rows).toEqual([
      { id: 'r-1', state: 'refused', reason: STEP_ENDED_REASON }, { id: 'r-2', state: 'refused', reason: STEP_ENDED_REASON },
      { id: 'r-3', state: 'done', reason: null }, { id: 'r-4', state: 'refused', reason: 'an earlier reason' }]);
    expect(STEP_ENDED_REASON).toBe('the step ended');
    expect((await q(`select fn, actor, summary from evolve_step_events where fn = 'note'`)).rows).toEqual([{ fn: 'note', actor: 'owner', summary: { state: 'closed', from: 'frozen' } }]);
    expect((await audits('evolve.step.close'))[0]).toMatchObject({ subject: 'step-901', detail: { number: 901, from: 'frozen', to: 'closed', refused: 2 } });
    // nothing is filed on an ended step: the site's request route, the store's fileRequest and the owner routes
    const f = await owner.req('POST', '/evolve/steps/901/requests', { fn: 'F5' });
    expect([f.status, f.body.message]).toEqual([409, 'This step is closed or abandoned; it takes no requests.']);
    expect(await tx(t.pool, (c) => fileRequest(c, TENANT, 901, { fn: 'F5' }, 'u-1'))).toEqual({ kind: 'closed' });
    expect(await tx(t.pool, (c) => endStep(c, TENANT, 901, 'abandoned', 'u-1'))).toEqual({ kind: 'ended' });
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(4);
  });

  it('endStep on the store: unknown, a draft close, and an abandon of a draft with requests (they are refused too)', async () => {
    await dbSetup();
    expect(await tx(t.pool, (c) => endStep(c, TENANT, 905, 'abandoned', 'u-1'))).toEqual({ kind: 'unknown' });
    await step(901);
    expect(await tx(t.pool, (c) => endStep(c, TENANT, 901, 'closed', 'u-1'))).toEqual({ kind: 'not-frozen' });
    await tx(t.pool, (c) => fileRequest(c, TENANT, 901, { fn: 'F5' }, 'u-1'));
    expect(await tx(t.pool, (c) => endStep(c, TENANT, 901, 'abandoned', 'u-1'))).toEqual({ kind: 'ok', from: 'draft', refused: 1 });
    expect((await requestRows(901)).map((x) => [x.state, x.reason])).toEqual([['refused', 'the step ended']]);
  });
});

describe('the requests route (S16-R7, review items)', () => {
  it('F2, plan, stop, F3 select and F6 with a phase are 400 from the site (nothing stored); F6 result without a phase is filed', async () => {
    const { owner } = await routeSetup();
    await frozen(901, BUILD);
    const refused: unknown[] = [
      { fn: 'F2', phase: 'build', attempt: 1 }, { fn: 'plan', phase: 'batchA', attempt: 1 }, { fn: 'stop' },
      { fn: 'F3', mode: 'select', phase: 'select', attempt: 1 }, { fn: 'F6', kind: 'result', phase: 'report', attempt: 1 },
      { fn: 'F2' }, { fn: 'F2', phase: 'build' }, { fn: 'plan', phase: 'select', attempt: 1 }, { fn: 'stop', phase: 'build' }, { fn: 'F6', kind: 'result', attempt: 1 },
      { fn: 'F1', rules: BUILD },
    ];
    for (const b of refused) {
      const r = await owner.req('POST', '/evolve/steps/901/requests', b);
      expect([r.status, r.body.message], JSON.stringify(b)).toEqual([400, STEP_REQUEST_INVALID]);
    }
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(0);
    const ok = await owner.req('POST', '/evolve/steps/901/requests', { fn: 'F6', kind: 'result' });
    expect(ok.status).toBe(200);
    expect(await requestRows(901)).toEqual([expect.objectContaining({ fn: 'F6', params: { kind: 'result' }, phase: null, attempt: null, state: 'pending' })]);
    expect((await owner.req('POST', '/evolve/steps/901/requests', { fn: 'F3', base: BASE, n: 16 })).status).toBe(200);
    expect((await owner.req('POST', '/evolve/steps/901/requests', { fn: 'F5' })).status).toBe(200);
    expect(await count(`select count(*)::int as n from evolve_step_requests where phase is not null`)).toBe(0);
  });

  it('fileRequest stores a plan request\'s phase and attempt in their columns and keeps them in params; a second request at the same key fails on the unique index', async () => {
    await dbSetup();
    await frozen(901, BUILD);
    const p = { fn: 'F2', phase: 'build', attempt: 1 } as const;
    expect((await tx(t.pool, (c) => fileRequest(c, TENANT, 901, p, 'runner'))).kind).toBe('ok');
    expect(await requestRows(901)).toEqual([{ fn: 'F2', params: { phase: 'build', attempt: 1 }, phase: 'build', attempt: 1, state: 'pending', reason: null, requested_by: 'runner' }]);
    await expect(tx(t.pool, (c) => fileRequest(c, TENANT, 901, p, 'runner'))).rejects.toThrow(/evolve_step_requests_phase_once/);
    expect(await count(`select count(*)::int as n from evolve_step_requests`)).toBe(1);
  });
});

describe('final review I-1: a build start whose F2 request ended runs nothing', () => {
  it('stop is refused and abandon is allowed when the build\'s newest mark is start but its F2 request of that attempt was refused or done; a pending or claimed one still blocks', async () => {
    const { owner } = await routeSetup();
    const stop = async (n: number) => { const r = await owner.req('POST', `/evolve/steps/${n}/stop`, {}); return [r.status, r.body.message]; };
    const end = async (n: number, outcome: string) => { const r = await owner.req('POST', `/evolve/steps/${n}/close`, { outcome }); return [r.status, r.body.message]; };
    for (const [n, state] of [[901, 'refused'], [902, 'done']] as const) {
      await frozen(n, BUILD);
      await mark(n, 'build', 'start');
      await f2(n, 1, state);
      expect(await stop(n)).toEqual([409, 'The build is not running, so there is nothing to stop.']);
      expect(await end(n, 'abandoned')).toEqual([200, undefined]);
      expect(await stateOf(n)).toBe('abandoned');
    }
    // a start mark with no F2 row at all (a store written by hand) runs nothing either; the F2 of another attempt does not count
    await frozen(903, BUILD);
    await mark(903, 'build', 'start', 2);
    await f2(903, 1, 'claimed');
    expect(await stop(903)).toEqual([409, 'The build is not running, so there is nothing to stop.']);
    // a pending F2 at the start's attempt still blocks (the unit may be starting)
    await frozen(904, BUILD);
    await mark(904, 'build', 'start');
    await f2(904, 1, 'pending');
    expect(await end(904, 'abandoned')).toEqual([409, 'The build is running; stop it first, then try again.']);
    expect(await stateOf(904)).toBe('frozen');
  });
});

describe('final review I-3: once the build started, the pool rules are fixed', () => {
  it('the freeze route answers 409 for an amendment whose pool differs once a build start mark exists; other amendments still file; before the start the pool may change', async () => {
    const { owner } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/901', { ...DRAFT, rules: clone(BUILD) });
    await q(`update evolve_steps set design_state = 'published' where number = 901`);
    await addRules(901, 1, BUILD);
    await q(`update evolve_steps set state = 'frozen' where number = 901`);
    const poolEdit = withPool(BUILD, { build: { ...(BUILD.pool as { build: object }).build, missionTo: 904 } });
    const tailEdit: StepRules2 = { ...clone(BUILD), reviews: { perDay: 2 } };
    // before any start: the pool may still change (S16-R2: amendments are open until the pin)
    const before = await owner.req('POST', '/evolve/steps/901/freeze', { rules: poolEdit });
    expect(before.status).toBe(200);
    await q(`update evolve_step_requests set state = 'refused', reason = 'x' where step_number = 901`);
    await mark(901, 'build', 'start');
    const r = await owner.req('POST', '/evolve/steps/901/freeze', { rules: poolEdit });
    expect([r.status, r.body.message]).toEqual([409, STEP_POOL_FIXED_TEXT]);
    expect(await count(`select count(*)::int as n from evolve_step_requests where step_number = 901 and state = 'pending'`)).toBe(0);
    expect((await owner.req('POST', '/evolve/steps/901/freeze', { rules: tailEdit })).status).toBe(200);
  });

  it('freezeRules (the CLI\'s freeze, the binding check) refuses a version whose pool differs once a build start mark exists, and writes nothing; the same pool with other changes is stored', async () => {
    await dbSetup();
    await frozen(901, BUILD);
    const poolEdit = withPool(BUILD, { build: { ...(BUILD.pool as { build: object }).build, maxCandidates: 30 } });
    await mark(901, 'build', 'start');
    expect(await tx(t.pool, (c) => freezeRules(c, TENANT, 901, poolEdit, 'u-owner', PINS))).toEqual({ kind: 'building' });
    expect(await tx(t.pool, (c) => requestFreeze(c, TENANT, 901, poolEdit, 'u-owner'))).toEqual({ kind: 'building' });
    expect(await count(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).toBe(1);
    expect(await count(`select count(*)::int as n from evolve_step_events where step_number = 901 and fn = 'F1'`)).toBe(0);
    // a reserve pool, or schema 1, is another pool too
    expect(await tx(t.pool, (c) => freezeRules(c, TENANT, 901, RESERVE_FROZEN, 'u-owner', PINS))).toEqual({ kind: 'building' });
    const tailEdit: StepRules2 = { ...clone(BUILD), screening: { ...BUILD.screening, capMin: 500 } };
    expect(await tx(t.pool, (c) => freezeRules(c, TENANT, 901, tailEdit, 'u-owner', PINS))).toMatchObject({ kind: 'ok', version: 2 });
    // another step's start mark does not fix this step's pool
    await frozen(902, BUILD);
    expect(await tx(t.pool, (c) => freezeRules(c, TENANT, 902, poolEdit, 'u-owner', PINS))).toMatchObject({ kind: 'ok', version: 2 });
  });
});

describe('final review M6: the requests of the step name their phase and attempt', () => {
  it('a plan request carries phase and attempt in the read; any other request has neither key', async () => {
    const { owner } = await routeSetup();
    await frozen(901, BUILD);
    await mark(901, 'build', 'start');
    await mark(901, 'build', 'failed', 1, { reason: 'the build ended without a pool', waitingOn: 'owner-retry' });
    await f2(901, 2, 'pending');
    await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, requested_by) values ('r-f5', $1, 901, 'F5', 'u-1')`, [TENANT]);
    const reqs = (await owner.req('GET', '/evolve/steps/901')).body.requests as Record<string, unknown>[];
    expect(reqs.find((r) => r.fn === 'F2')).toMatchObject({ fn: 'F2', state: 'pending', phase: 'build', attempt: 2 });
    const f5 = reqs.find((r) => r.fn === 'F5')!;
    expect(Object.hasOwn(f5, 'phase') || Object.hasOwn(f5, 'attempt')).toBe(false);
  });
});
