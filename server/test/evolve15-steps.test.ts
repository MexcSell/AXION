import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { makeSchema, makeTestApp, withAdmin, Browser, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { lintMigration } from './migration-lint.ts';
import { discoverAppendOnly, checkAppendOnlyGuards } from './append-only-guards.ts';
import { seedStrategy, startBenchRun, endBenchRun } from '../src/evolve-loop/store.ts';
import { readStep, freezeRules, appendStepEvent, rulesSha256, firstAdmin } from '../src/evolve-loop/steps.ts';
import {
  parseStepRules, parseStepRequest, parseStepSummary, parseCodePins, canonicalJson, StepInputError, STEP_RULE_RANGES, STEP_RULES_INVALID, STEP_REQUEST_INVALID,
  STEP_PINS_INVALID, STEP_PENDING_TITLE, type StepRules,
} from '../../shared/contracts/src/evolve-steps.ts';

// Evolution step 15, task 1 (S15-R1, R2, R3; M2): the step contract, migration 0075 and its DB rules, the store and the admin routes /evolve/steps.
// Fixtures are synthetic: made-up shas, no task id or task text anywhere.
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0075_evolve_steps.up.sql', DOWN = '0075_evolve_steps.down.sql';
const TENANT = 't-1';
const BASE = 'a'.repeat(40), SHA_X = 'c'.repeat(64);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const clone = <T>(x: T): T => structuredClone(x);
/** Step 15's own rules (S15-R10), with a synthetic base and pool hash. */
const RULES: StepRules = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'b'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};
/** A second, different version (an amendment before data). */
const RULES2: StepRules = { ...clone(RULES), pool: { ...clone(RULES.pool), poolCount: 25 } };
const RULES3: StepRules = { ...clone(RULES), screening: { ...clone(RULES.screening), dailyCapMin: 200 } };
/** Synthetic code pins (S15-R2): repo paths to made-up blob shas. */
const PINS = { 'evolve/runner/screen.ts': '1'.repeat(40), 'evolve/runner/steps/rules.ts': '2'.repeat(40) };
/** Where each ranged rule lives in StepRules. */
const RANGE_AT: Record<keyof typeof STEP_RULE_RANGES, 'screening' | 'select' | 'calibration' | 'reviews'> = {
  maxResults: 'screening', earlyStopSame: 'screening', batchBResults: 'screening', capMin: 'screening', dailyCapMin: 'screening',
  trainRuns: 'calibration', perDay: 'reviews', trainSize: 'select',
};
const withField = (section: string, key: string, value: unknown): unknown => {
  const r = clone(RULES) as unknown as Record<string, Record<string, unknown>>;
  r[section][key] = value;
  return r;
};
const refusal = (f: () => unknown): string | null => { try { f(); return null; } catch (e) { return e instanceof StepInputError ? e.message : `other: ${(e as Error).message}`; } };

describe('the step contract (pure)', () => {
  it('parseStepRules accepts step 15\'s values and returns an equal copy; the values lie within STEP_RULE_RANGES', () => {
    const p = parseStepRules(clone(RULES));
    expect(p).toEqual(RULES);
    expect(canonicalJson(p)).toBe(canonicalJson(RULES));
    for (const [k, [lo, hi]] of Object.entries(STEP_RULE_RANGES)) {
      const v = (RULES as unknown as Record<string, Record<string, number>>)[RANGE_AT[k as keyof typeof STEP_RULE_RANGES]][k];
      expect(v >= lo && v <= hi, k).toBe(true);
    }
  });

  it('parseStepRules refuses each ranged field just outside its range, and a fraction, with one fixed text', () => {
    for (const [k, [lo, hi]] of Object.entries(STEP_RULE_RANGES)) {
      const at = RANGE_AT[k as keyof typeof STEP_RULE_RANGES];
      for (const v of [lo - 1, hi + 1, lo + 0.5, String(lo)]) expect(refusal(() => parseStepRules(withField(at, k, v))), `${k}=${v}`).toBe(STEP_RULES_INVALID);
    }
  });

  it('parseStepRules refuses an extra key (top or nested), a missing key, a wrong schema or file, bad splits, crossed picks and uppercase or short hex', () => {
    const bad: [string, unknown][] = [
      ['extra top key', { ...clone(RULES), extra: 1 }],
      ['extra nested key', withField('screening', 'extra', 1)],
      ['missing key', (() => { const r = clone(RULES) as unknown as Record<string, unknown>; delete r.reviews; return r; })()],
      ['schema 2', { ...clone(RULES), schema: 2 }],
      ['another reserve file', withField('pool', 'reserveFile', '../reserve.json')],
      ['splits empty', { ...clone(RULES), pool: { ...clone(RULES.pool), excludeSet: { ...RULES.pool.excludeSet, splits: [] } } }],
      ['splits twice', { ...clone(RULES), pool: { ...clone(RULES.pool), excludeSet: { ...RULES.pool.excludeSet, splits: ['train', 'train'] } } }],
      ['splits unknown', { ...clone(RULES), pool: { ...clone(RULES.pool), excludeSet: { ...RULES.pool.excludeSet, splits: ['test'] } } }],
      ['pickHigh below pickLow', withField('select', 'pickHigh', 0.1)],
      ['pickLow above 1', withField('select', 'pickLow', 1.5)],
      ['earlyStopSame above maxResults', withField('screening', 'earlyStopSame', 10)],
      ['countEarlierScreen not boolean', withField('screening', 'countEarlierScreen', 'yes')],
      ['uppercase benchBase', withField('pool', 'benchBase', 'A'.repeat(40))],
      ['uppercase poolSha256', withField('pool', 'poolSha256', 'B'.repeat(64))],
      ['short benchBase', withField('pool', 'benchBase', 'a'.repeat(39))],
      ['not an object', [RULES]],
      ['null', null],
    ];
    for (const [name, x] of bad) expect(refusal(() => parseStepRules(x)), name).toBe(STEP_RULES_INVALID);
  });

  it('a refusal names a schema path, never the input (an unknown key is not echoed)', () => {
    try { parseStepRules({ ...clone(RULES), 'T-901': 1 }); expect.unreachable(); } catch (e) {
      expect(e).toBeInstanceOf(StepInputError);
      expect(JSON.stringify({ m: (e as StepInputError).message, f: (e as StepInputError).field })).not.toContain('901');
    }
  });

  it('canonicalJson sorts keys at every depth, with no spaces; arrays keep their order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}');
    expect(canonicalJson([{ b: 1, a: 2 }, 3, 'x'])).toBe('[{"a":2,"b":1},3,"x"]');
    const reversed = (x: unknown): unknown => (Array.isArray(x) ? x.map(reversed) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).reverse().map(([k, v]) => [k, reversed(v)])) : x);
    expect(JSON.stringify(reversed(RULES))).not.toBe(JSON.stringify(RULES));
    expect(canonicalJson(reversed(RULES))).toBe(canonicalJson(RULES));
    expect(rulesSha256(RULES)).toMatch(/^[0-9a-f]{64}$/);
    expect(rulesSha256(clone(RULES))).toBe(rulesSha256(RULES));
    expect(rulesSha256(RULES2)).not.toBe(rulesSha256(RULES));
  });

  it('parseStepRequest accepts the allow-list and refuses an unknown fn, n as a string, a sha with ;, a 2 MB string and every other shape', () => {
    expect(parseStepRequest({ fn: 'F3', base: BASE, n: 16 })).toEqual({ fn: 'F3', base: BASE, n: 16 });
    expect(parseStepRequest({ fn: 'F4', model: true })).toEqual({ fn: 'F4', model: true });
    expect(parseStepRequest({ fn: 'F4', from: BASE, to: 'd'.repeat(40), model: false })).toEqual({ fn: 'F4', from: BASE, to: 'd'.repeat(40), model: false });
    expect(parseStepRequest({ fn: 'F5' })).toEqual({ fn: 'F5' });
    expect(parseStepRequest({ fn: 'F1', rules: clone(RULES) })).toEqual({ fn: 'F1', rules: RULES });
    expect(parseStepRequest({ fn: 'F6', kind: 'result' })).toEqual({ fn: 'F6', kind: 'result' }); // step 16 (S16-R7): F6 names its kind
    const bad: [string, unknown][] = [
      ['unknown fn', { fn: 'F9' }], ['F1 without rules', { fn: 'F1' }], ['F1 with bad rules', { fn: 'F1', rules: { ...clone(RULES), extra: 1 } }],
      ['F1 with an extra key', { fn: 'F1', rules: RULES, by: 'u-1' }], ['F1 with uppercase hex', { fn: 'F1', rules: withField('pool', 'benchBase', 'A'.repeat(40)) }], ['F2 without its phase', { fn: 'F2' }], ['F6 without its kind', { fn: 'F6' }], ['no fn', {}],
      ['n as a string', { fn: 'F3', base: BASE, n: '16' }], ['n below the range', { fn: 'F3', base: BASE, n: STEP_RULE_RANGES.trainRuns[0] - 1 }],
      ['n above the range', { fn: 'F3', base: BASE, n: STEP_RULE_RANGES.trainRuns[1] + 1 }], ['negative n', { fn: 'F3', base: BASE, n: -1 }],
      ['a sha with ;', { fn: 'F3', base: 'a'.repeat(39) + ';', n: 16 }], ['a path', { fn: 'F3', base: '../../etc/passwd', n: 16 }],
      ['a 2 MB string', { fn: 'F3', base: 'a'.repeat(2_000_000), n: 16 }], ['uppercase sha', { fn: 'F3', base: 'A'.repeat(40), n: 16 }],
      ['an extra key', { fn: 'F5', path: '/tmp/x' }], ['F3 without n', { fn: 'F3', base: BASE }],
      ['F4 with one end only', { fn: 'F4', from: BASE, model: true }], ['F4 with a ref name', { fn: 'F4', from: BASE, to: 'main; rm -rf /', model: true }],
      ['F4 model as a string', { fn: 'F4', model: 'true' }], ['F4 without model', { fn: 'F4' }],
      ['an array', [{ fn: 'F5' }]], ['a string', 'F5'], ['null', null],
    ];
    for (const [name, x] of bad) expect(refusal(() => parseStepRequest(x)), name).toBe(STEP_REQUEST_INVALID);
  });

  it('parseCodePins needs a non-empty map of repo paths to 40-hex blob shas (an empty map is refused)', () => {
    expect(parseCodePins({ ...PINS })).toEqual(PINS);
    for (const x of [{}, null, [], { 'evolve/runner/screen.ts': 'A'.repeat(40) }, { 'evolve/runner/screen.ts': '1'.repeat(39) }, { '../screen.ts': '1'.repeat(40) },
      { '/abs/screen.ts': '1'.repeat(40) }, { 'a b.ts': '1'.repeat(40) }, { 'evolve//x.ts': '1'.repeat(40) }])
      expect(refusal(() => parseCodePins(x)), JSON.stringify(x)).toBe(STEP_PINS_INVALID);
  });

  it('parseStepSummary keeps numbers, booleans, short strings and number lists; refuses objects, nulls, long strings and mixed lists', () => {
    expect(parseStepSummary({ count: 3, ok: true, kind: 'pins', rates: [0.25, 0.5] })).toEqual({ count: 3, ok: true, kind: 'pins', rates: [0.25, 0.5] });
    for (const x of [{ a: { b: 1 } }, { a: null }, { a: 'x'.repeat(81) }, { a: [1, 'x'] }, { 'a b': 1 }, [1], null]) expect(refusal(() => parseStepSummary(x)), JSON.stringify(x)).not.toBeNull();
  });
});

// ---- the database

type Snap = Record<string, string[]>;
async function schemaSnap(pool: pg.Pool): Promise<Snap> {
  const q = async (sql: string) => (await pool.query(sql)).rows.map((r) => JSON.stringify(r)).sort();
  const ns = `current_schema()::regnamespace`;
  return {
    tables: await q(`select c.relname, c.relkind from pg_class c where c.relnamespace = ${ns} and c.relkind in ('r','S','v')`),
    columns: await q(`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = current_schema()`),
    constraints: await q(`select c.relname as t, k.conname, pg_get_constraintdef(k.oid) as def from pg_constraint k join pg_class c on c.oid = k.conrelid where c.relnamespace = ${ns}`),
    indexes: await q(`select tablename, indexname, indexdef from pg_indexes where schemaname = current_schema()`),
    triggers: await q(`select c.relname as t, g.tgname, pg_get_triggerdef(g.oid) as def from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = ${ns} and not g.tgisinternal`),
    functions: await q(`select p.proname, md5(p.prosrc) as src from pg_proc p where p.pronamespace = ${ns}`),
  };
}

describe('migration 0075', () => {
  it('is expand-only: new tables, nullable columns, an index and triggers; it passes the c80 lint with its down file', () => {
    const up = read(UP).replace(/--[^\n]*/g, '');
    expect(up).not.toMatch(/\b(rename|drop|alter column)\b/i);
    expect(up).not.toMatch(/^\s*(delete|update|truncate)\b/im);
    expect([...up.matchAll(/alter table (\w+)/gi)].map((m) => m[1])).toEqual(['evolve_bench_runs']);
    expect(up).not.toMatch(/add column \w+ [^,;]*not null/i);
    const ao = new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers', 'evolve_step_rules', 'evolve_step_events']);
    expect(lintMigration({ name: '0075_evolve_steps', up: read(UP), down: read(DOWN) }, ao)).toEqual([]);
  });

  it('up then down then up leaves the schema equal; down drops only what up added, and is re-runnable', async () => {
    const s = await makeSchema({ migrate: false });
    try {
      await migrate(s.pool, 'up', 74);
      const before = await schemaSnap(s.pool);
      await s.pool.query(read(UP));
      const after = await schemaSnap(s.pool);
      expect(after.tables.filter((x) => !before.tables.includes(x)).map((x) => JSON.parse(x).relname).sort())
        .toEqual(['evolve_step_events', 'evolve_step_events_id_seq', 'evolve_step_requests', 'evolve_step_rules', 'evolve_steps']);
      await s.pool.query(read(DOWN));
      expect(await schemaSnap(s.pool)).toEqual(before);
      await s.pool.query(read(DOWN)); // re-runnable
      expect(await schemaSnap(s.pool)).toEqual(before);
      await s.pool.query(read(UP));
      expect(await schemaSnap(s.pool)).toEqual(after);
      await s.pool.query(read(DOWN));
      await migrate(s.pool, 'up', 75); // and through the runner (to this migration: later ones, 0076 on, have their own up/down tests)
      expect(await schemaSnap(s.pool)).toEqual(after);
    } finally { await s.drop(); }
  });

  it('the c80 catalog: rules and events are append-only with all four guards; the step and bench-run guards are not counted as append-only', async () => {
    const s = await makeSchema();
    try {
      const found = await discoverAppendOnly(s.pool);
      expect(found).toEqual(expect.arrayContaining(['evolve_step_rules', 'evolve_step_events']));
      expect(found).not.toContain('evolve_steps');
      expect(found).not.toContain('evolve_bench_runs');
      expect(found).not.toContain('evolve_step_requests');
      expect((await checkAppendOnlyGuards(s.pool)).filter((v) => v.table.startsWith('evolve_'))).toEqual([]);
      const names = (await s.pool.query(`select tgname from pg_trigger g join pg_class c on c.oid = g.tgrelid where c.relnamespace = current_schema()::regnamespace
        and not g.tgisinternal and c.relname like 'evolve_%' order by 1`)).rows.map((r) => r.tgname as string);
      for (const n of names) expect(n).toMatch(/^evolve_step_\w+_guard$/);
      expect(names.length).toBe(10);
    } finally { await s.drop(); }
  });
});

let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
const q = (sql: string, args: unknown[] = []) => t.pool.query(sql, args);
const step = (n: number, o: { state?: string; design?: string; designState?: string } = {}) =>
  q(`insert into evolve_steps (tenant_id, number, title, goal, design_md, design_state, state) values ($1, $2, 'A step', 'A goal', $3, $4, $5)`,
    [TENANT, n, o.design ?? '# Design', o.designState ?? 'published', o.state ?? 'draft']);
const freeze = (n: number, r: StepRules, by = 'u-owner') => tx(t.pool, (c) => freezeRules(c, TENANT, n, r, by, PINS));
const versions = async (n: number) => (await q(`select version, rules_sha256 from evolve_step_rules where tenant_id = $1 and step_number = $2 order by version`, [TENANT, n])).rows;
/**
 * S16-R10 item 3: a race test waits on a condition, not on a sleep: the backend `pid` is blocked on a lock (pg_stat_activity), polled every 25 ms with a
 * 5 s ceiling; past the ceiling the test fails instead of going on with an order it did not make.
 */
async function blockedOnLock(pid: number, ceilingMs = 5000): Promise<void> {
  const until = Date.now() + ceilingMs;
  for (;;) {
    const r = await q(`select wait_event_type from pg_stat_activity where pid = $1`, [pid]);
    if (r.rows[0]?.wait_event_type === 'Lock') return;
    if (Date.now() > until) throw new Error(`the second transaction did not block on a lock within ${ceilingMs} ms`);
    await new Promise((res) => setTimeout(res, 25));
  }
}
/** a bench run inserted the way the step 14 image does (no new column named), or stamped */
const run = (id: string, stamp?: { n: number; sha: string; batch: string }) => stamp
  ? q(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose, step_number, rules_sha256, step_batch)
       values ($1, $2, 1, 'train', $3, 'running', 'screen', $4, $5, $6)`, [TENANT, id, BASE, stamp.n, stamp.sha, stamp.batch])
  : q(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose) values ($1, $2, 1, 'train', $3, 'running', 'screen')`, [TENANT, id, BASE]);
async function dbSetup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  await withAdmin(t.app);
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
}

describe('the DB rules of 0075 (triggers)', () => {
  it('rules versions and events refuse UPDATE, DELETE and TRUNCATE', async () => {
    await dbSetup();
    await step(901);
    await freeze(901, RULES);
    await tx(t.pool, (c) => appendStepEvent(c, TENANT, 901, { fn: 'note', actor: 'controller', summary: { versions: 1 }, textMd: null }));
    await expect(q(`update evolve_step_rules set rules_sha256 = $1`, [SHA_X])).rejects.toThrow(/append-only/);
    await expect(q(`update evolve_step_rules set code_pins = '{"x":"y"}'`)).rejects.toThrow(/append-only/);
    await expect(q(`delete from evolve_step_rules`)).rejects.toThrow(/append-only/);
    await expect(q(`truncate evolve_step_rules`)).rejects.toThrow(/append-only/);
    await expect(q(`update evolve_step_events set text_md = 'x'`)).rejects.toThrow(/append-only/);
    await expect(q(`delete from evolve_step_events`)).rejects.toThrow(/append-only/);
    await expect(q(`truncate evolve_step_events`)).rejects.toThrow(/append-only/);
    expect((await versions(901)).length).toBe(1);
    expect((await q(`select count(*)::int as n from evolve_step_events`)).rows[0].n).toBe(2); // the freeze's F1 event and the note
  });

  it('a second rules version before any stamped run succeeds; a version out of sequence is refused', async () => {
    await dbSetup();
    await step(902);
    expect(await freeze(902, RULES)).toMatchObject({ kind: 'ok', version: 1, sha256: rulesSha256(RULES), previous: null });
    expect(await freeze(902, RULES)).toEqual({ kind: 'unchanged' });
    expect(await freeze(902, RULES2)).toMatchObject({ kind: 'ok', version: 2, previous: rulesSha256(RULES) });
    expect((await versions(902)).map((r) => r.version)).toEqual([1, 2]);
    await expect(q(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, frozen_by) values ($1, 902, 4, '{}', $2, 'x')`, [TENANT, SHA_X]))
      .rejects.toThrow(/next rules version is 3/);
    await expect(q(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, frozen_by) values ($1, 999, 1, '{}', $2, 'x')`, [TENANT, SHA_X]))
      .rejects.toThrow(/no such step/);
  });

  it('freezeRules (the CLI\'s path) needs the code pins: empty or malformed pins throw and store nothing; a freeze stores its pins and an F1 event', async () => {
    await dbSetup();
    await step(914);
    await expect(tx(t.pool, (c) => freezeRules(c, TENANT, 914, RULES, 'u-owner', {}))).rejects.toThrow(STEP_PINS_INVALID);
    await expect(tx(t.pool, (c) => freezeRules(c, TENANT, 914, RULES, 'u-owner', { 'evolve/runner/screen.ts': 'x' }))).rejects.toThrow(StepInputError);
    expect((await versions(914)).length).toBe(0);
    expect((await q(`select state from evolve_steps where number = 914`)).rows[0].state).toBe('draft');
    expect(await tx(t.pool, (c) => freezeRules(c, TENANT, 914, RULES, 'u-owner', PINS, 'runner'))).toMatchObject({ kind: 'ok', version: 1 });
    expect((await q(`select code_pins, frozen_by from evolve_step_rules where step_number = 914`)).rows).toEqual([{ code_pins: PINS, frozen_by: 'u-owner' }]);
    expect((await q(`select fn, actor, summary, text_md from evolve_step_events where step_number = 914`)).rows)
      .toEqual([{ fn: 'F1', actor: 'runner', summary: { version: 1, rulesSha256: rulesSha256(RULES), pins: 2 }, text_md: null }]);
    await tx(t.pool, (c) => freezeRules(c, TENANT, 914, RULES2, 'u-owner', PINS));
    expect((await q(`select actor, summary from evolve_step_events where step_number = 914 order by id desc limit 1`)).rows[0])
      .toEqual({ actor: 'controller', summary: { version: 2, rulesSha256: rulesSha256(RULES2), pins: 2, previousSha256: rulesSha256(RULES) } });
  });

  it('a stamped bench run is never deleted (its step\'s rules stay final); unstamped runs delete as before, tenant-wide too', async () => {
    await dbSetup();
    await step(915);
    await freeze(915, RULES);
    await run('r-915', { n: 915, sha: rulesSha256(RULES), batch: 'A' });
    await run('r-plain-1');
    await run('r-plain-2');
    await expect(q(`delete from evolve_bench_runs where id = 'r-915'`)).rejects.toThrow(/stamped run is never deleted/);
    await expect(q(`delete from evolve_bench_runs where tenant_id = $1`, [TENANT])).rejects.toThrow(/stamped run is never deleted/); // the whole statement fails
    expect((await q(`select count(*)::int as n from evolve_bench_runs`)).rows[0].n).toBe(3);
    await q(`delete from evolve_bench_runs where id = 'r-plain-1'`);
    await q(`delete from evolve_bench_runs where tenant_id = $1 and step_number is null`, [TENANT]); // the e2e fixture's tenant-wide delete, on unstamped rows
    expect((await q(`select id from evolve_bench_runs`)).rows).toEqual([{ id: 'r-915' }]);
    await expect(freeze(915, RULES2)).rejects.toThrow(/rules are final/);
  });

  it('a rules version after a bench run carries the step\'s number is refused (the rules are final)', async () => {
    await dbSetup();
    await step(903);
    await freeze(903, RULES);
    await run('r-903-a', { n: 903, sha: rulesSha256(RULES), batch: 'A' });
    await expect(freeze(903, RULES2)).rejects.toThrow(/rules are final/);
    expect((await versions(903)).length).toBe(1);
  });

  it('a freeze racing a stamp in another transaction waits for it and is then refused', async () => {
    await dbSetup();
    await step(904);
    await freeze(904, RULES);
    const a = await t.pool.connect(), b = await t.pool.connect();
    try {
      await a.query('begin'); await b.query('begin');
      const waiter = (await b.query('select pg_backend_pid() as pid')).rows[0].pid as number;
      await a.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose, step_number, rules_sha256, step_batch)
        values ($1, 'r-904', 1, 'train', $2, 'running', 'screen', 904, $3, 'A')`, [TENANT, BASE, rulesSha256(RULES)]);
      const second = freezeRules(b, TENANT, 904, RULES2, 'u-owner', PINS).then(() => 'frozen', (e: Error) => e.message);
      await blockedOnLock(waiter);
      await a.query('commit');
      expect(await second).toMatch(/rules are final/);
      await b.query('rollback');
    } finally {
      await a.query('rollback').catch(() => {}); await b.query('rollback').catch(() => {});
      a.release(); b.release();
    }
    expect((await versions(904)).length).toBe(1);
  });

  it('two freezes racing are ordered: the second waits and becomes the next version', async () => {
    await dbSetup();
    await step(905);
    await freeze(905, RULES);
    const a = await t.pool.connect(), b = await t.pool.connect();
    try {
      await a.query('begin'); await b.query('begin');
      const waiter = (await b.query('select pg_backend_pid() as pid')).rows[0].pid as number;
      expect(await freezeRules(a, TENANT, 905, RULES2, 'u-owner', PINS)).toMatchObject({ kind: 'ok', version: 2 });
      const second = freezeRules(b, TENANT, 905, RULES3, 'u-owner', PINS);
      second.catch(() => {}); // when blockedOnLock throws first, the waiter's later rejection is not an unhandled one (the await below still sees it)
      await blockedOnLock(waiter);
      await a.query('commit');
      expect(await second).toMatchObject({ kind: 'ok', version: 3, previous: rulesSha256(RULES2) });
      await b.query('commit');
    } finally {
      // on a failure before the commits: end a first (it holds the lock b waits on), then b; after the commits both are no-ops
      await a.query('rollback').catch(() => {}); await b.query('rollback').catch(() => {});
      a.release(); b.release();
    }
    expect((await versions(905)).map((r) => r.version)).toEqual([1, 2, 3]);
  });

  it('the state moves only forward: frozen back to draft is refused, draft to closed is refused, frozen needs a rules version', async () => {
    await dbSetup();
    await step(906);
    await expect(q(`update evolve_steps set state = 'frozen' where number = 906`)).rejects.toThrow(/frozen only with a rules version/);
    await expect(q(`update evolve_steps set state = 'closed' where number = 906`)).rejects.toThrow(/only forward/);
    await freeze(906, RULES);
    expect((await q(`select state from evolve_steps where number = 906`)).rows[0].state).toBe('frozen');
    await expect(q(`update evolve_steps set state = 'draft' where number = 906`)).rejects.toThrow(/only forward/);
    await q(`update evolve_steps set state = 'closed' where number = 906`);
    await expect(q(`update evolve_steps set state = 'frozen' where number = 906`)).rejects.toThrow(/only forward/);
    await expect(q(`update evolve_steps set state = 'abandoned' where number = 906`)).rejects.toThrow(/only forward/);
    await expect(q(`update evolve_steps set number = 907 where number = 906`)).rejects.toThrow(/keeps its tenant and number/);
    expect(await freeze(906, RULES2)).toEqual({ kind: 'closed' });
    await step(908);
    await q(`update evolve_steps set state = 'abandoned' where number = 908`); // a draft may be abandoned
  });

  it('design_md is locked once the first rules version exists (before it, a draft\'s design may change)', async () => {
    await dbSetup();
    await step(909);
    await q(`update evolve_steps set design_md = '# Edited' where number = 909`);
    await freeze(909, RULES);
    await expect(q(`update evolve_steps set design_md = '# Changed after the freeze' where number = 909`)).rejects.toThrow(/design is locked/);
    await q(`update evolve_steps set title = 'A new title' where number = 909`); // the title is not the design
    expect((await q(`select design_md from evolve_steps where number = 909`)).rows[0].design_md).toBe('# Edited');
  });

  it('a stamp must carry the step\'s highest rules hash, all three stamp fields or none, and is never changed or removed', async () => {
    await dbSetup();
    await step(910);
    await freeze(910, RULES);
    await freeze(910, RULES2);
    await expect(run('r-910-old', { n: 910, sha: rulesSha256(RULES), batch: 'A' })).rejects.toThrow(/highest rules version/);
    await expect(run('r-910-x', { n: 910, sha: SHA_X, batch: 'A' })).rejects.toThrow(/highest rules version/);
    await expect(run('r-911', { n: 911, sha: rulesSha256(RULES2), batch: 'A' })).rejects.toThrow(/highest rules version/); // no such step
    await expect(q(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose, step_number, rules_sha256) values ($1, 'r-910-p', 1, 'train', $2, 'running', 'screen', 910, $3)`,
      [TENANT, BASE, rulesSha256(RULES2)])).rejects.toThrow(/evolve_bench_runs_step_stamp_check/); // no batch
    await expect(q(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose, rules_sha256, step_batch) values ($1, 'r-910-q', 1, 'train', $2, 'running', 'screen', $3, 'A')`,
      [TENANT, BASE, rulesSha256(RULES2)])).rejects.toThrow(/evolve_bench_runs_step_stamp_check/); // no step
    await expect(run('r-910-c', { n: 910, sha: rulesSha256(RULES2), batch: 'C' })).rejects.toThrow(/evolve_bench_runs_step_batch_check/);
    await run('r-910-ok', { n: 910, sha: rulesSha256(RULES2), batch: 'B' });
    await q(`update evolve_bench_runs set state = 'done', solved = 1, total = 2, ended_at = now() where id = 'r-910-ok'`); // a stamped run still ends
    await expect(q(`update evolve_bench_runs set step_batch = 'A' where id = 'r-910-ok'`)).rejects.toThrow(/never changed or removed/);
    await expect(q(`update evolve_bench_runs set step_number = null, rules_sha256 = null, step_batch = null where id = 'r-910-ok'`)).rejects.toThrow(/never changed or removed/);
    expect((await q(`select state, step_number, step_batch from evolve_bench_runs where id = 'r-910-ok'`)).rows[0]).toEqual({ state: 'done', step_number: 910, step_batch: 'B' });
  });

  it('an unstamped bench run inserts and updates as before (the store\'s own path and the step 14 statement), and a later stamp still meets the hash check', async () => {
    await dbSetup();
    await run('r-plain');
    await tx(t.pool, async (c) => {
      await startBenchRun(c, TENANT, { id: 'r-store', strategyVersion: 1, split: 'train', benchBase: BASE, purpose: 'screen' });
      await endBenchRun(c, TENANT, { runId: 'r-store', state: 'done', solved: 1, total: 2, engineerSeconds: 60 });
    });
    await q(`update evolve_bench_runs set state = 'stopped' where id = 'r-plain'`);
    expect((await q(`select id, state, step_number, rules_sha256, step_batch from evolve_bench_runs order by id`)).rows).toEqual([
      { id: 'r-plain', state: 'stopped', step_number: null, rules_sha256: null, step_batch: null },
      { id: 'r-store', state: 'done', step_number: null, rules_sha256: null, step_batch: null },
    ]);
    await expect(q(`update evolve_bench_runs set step_number = 912, rules_sha256 = $1, step_batch = 'A' where id = 'r-plain'`, [SHA_X])).rejects.toThrow(/highest rules version/);
  });

  it('an event summary holds aggregates only: the DB refuses an object, a long string or a mixed list even without the store', async () => {
    await dbSetup();
    await step(913);
    const ins = (summary: unknown) => q(`insert into evolve_step_events (tenant_id, step_number, fn, actor, summary) values ($1, 913, 'F2', 'runner', $2::jsonb)`, [TENANT, JSON.stringify(summary)]);
    await ins({ count: 3, ok: true, kind: 'pins', rates: [0.25, 0.5] });
    for (const bad of [{ a: { b: 1 } }, { a: 'x'.repeat(81) }, { a: [1, 'T-901'] }, { a: null }, { 'a b': 1 }]) await expect(ins(bad), JSON.stringify(bad)).rejects.toThrow(/aggregates|numbers, booleans/);
    await expect(tx(t.pool, (c) => appendStepEvent(c, TENANT, 913, { fn: 'F2', actor: 'runner', summary: { a: { b: 1 } }, textMd: null }))).rejects.toThrow(StepInputError);
  });
});

// ---- the routes

async function routeSetup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  const A = await withAdmin(t.app);
  const mina = (await A.member('Mina')).b;
  const kai = await A.member('Kai');
  await q(`update users set role = 'admin' where id = $1`, [kai.id]); // a second administrator, not the owner
  return { owner: A.admin, ownerId: A.adminId, mina, kai: kai.b, kaiId: kai.id };
}
const DRAFT = { title: 'Step 15', goal: 'Move the step process into AXION.', designMd: '# Step 15\n\nThe design.' };
const publish = (n: number) => q(`update evolve_steps set design_state = 'published' where tenant_id = $1 and number = $2`, [TENANT, n]);
const audits = async (action: string) => (await q(`select subject, detail from audit_events where action = $1 order by seq`, [action])).rows;

describe('the routes /evolve/steps', () => {
  it('a member gets 403 on all five routes, and nothing is stored', async () => {
    const { owner, mina } = await routeSetup();
    expect((await owner.req('PUT', '/evolve/steps/15', DRAFT)).status).toBe(200);
    const calls: [string, string, unknown][] = [
      ['GET', '/evolve/steps', undefined], ['GET', '/evolve/steps/15', undefined], ['PUT', '/evolve/steps/15', DRAFT],
      ['POST', '/evolve/steps/15/freeze', { rules: RULES }], ['POST', '/evolve/steps/15/requests', { fn: 'F5' }],
    ];
    for (const [m, u, b] of calls) {
      const r = await mina.req(m, u, b);
      expect(r.status, `${m} ${u}`).toBe(403);
      expect(r.body.message).toBe('Only an administrator can do this.');
    }
    expect((await q(`select count(*)::int as n from evolve_step_requests`)).rows[0].n).toBe(0);
    expect((await q(`select count(*)::int as n from evolve_step_rules`)).rows[0].n).toBe(0);
  });

  it('the owner check: a second administrator gets 403 on freeze (and may still edit and request); firstAdmin is the oldest approved administrator', async () => {
    const { owner, ownerId, kai } = await routeSetup();
    expect(await firstAdmin(t.pool, TENANT)).toMatchObject({ id: ownerId });
    expect((await kai.req('PUT', '/evolve/steps/15', DRAFT)).status).toBe(200);
    await publish(15);
    const r = await kai.req('POST', '/evolve/steps/15/freeze', { rules: RULES });
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('Only the owner (the first administrator) can do this.');
    expect((await kai.req('POST', '/evolve/steps/15/requests', { fn: 'F6', kind: 'result' })).status).toBe(200);
    expect((await q(`select count(*)::int as n from evolve_step_requests where fn = 'F1'`)).rows[0].n).toBe(0);
    expect((await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES })).status).toBe(200);
  });

  it('PUT creates a draft stored pending-scrub; the draft is shown to its author only; a freeze of a pending draft gets 409', async () => {
    const { owner, kai } = await routeSetup();
    const r = await owner.req('PUT', '/evolve/steps/15', DRAFT);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ number: 15, title: DRAFT.title, goal: DRAFT.goal, state: 'draft', designMd: DRAFT.designMd, designState: 'pending-scrub', rules: null, events: [], requests: [], golive: null, draftRules: null, phases: [], waitingOn: 'runner', attention: false }); // a pending-scrub draft waits for the runner's scrub
    expect((await q(`select design_state, design_by from evolve_steps where number = 15`)).rows[0].design_state).toBe('pending-scrub');
    // another administrator sees neither the design nor its title and goal (all unscrubbed free text) until the scrub publishes it
    const other = (await kai.req('GET', '/evolve/steps/15')).body;
    expect([other.title, other.goal, other.designMd, other.designState]).toEqual([STEP_PENDING_TITLE, '', null, 'pending-scrub']);
    expect((await kai.req('GET', '/evolve/steps')).body.map((s: { title: string; goal: string }) => [s.title, s.goal])).toEqual([[STEP_PENDING_TITLE, '']]);
    expect(JSON.stringify((await kai.req('GET', '/evolve/steps')).body)).not.toContain('Move the step process');
    expect((await owner.req('GET', '/evolve/steps')).body.map((s: { number: number; designMd: string | null }) => [s.number, s.designMd])).toEqual([[15, DRAFT.designMd]]);
    const f = await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES });
    expect(f.status).toBe(409);
    expect(f.body.message).toMatch(/waiting for the scrub/);
    expect((await q(`select count(*)::int as n from evolve_step_rules`)).rows[0].n).toBe(0);
    expect((await audits('evolve.step.draft')).map((a) => a.subject)).toEqual(['step-15']);
    await publish(15);
    expect((await kai.req('GET', '/evolve/steps/15')).body).toMatchObject({ title: DRAFT.title, goal: DRAFT.goal, designMd: DRAFT.designMd });
  });

  it('the freeze files an owner F1 request (ruling R6 of S15); the runner\'s freeze then makes the version; refusals: 409 pending, equal, final, PUT on frozen; 400 invalid', async () => {
    const { owner, ownerId } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/15', DRAFT);
    await publish(15);
    const f = await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES });
    expect(f.status).toBe(200);
    expect(f.body).toMatchObject({ state: 'draft', rules: null, events: [] }); // no version: the site cannot compute the code pins
    expect(f.body.requests).toEqual([{ id: expect.any(String), fn: 'F1', state: 'pending', reason: null, at: expect.any(String) }]);
    expect((await q(`select fn, params, requested_by, state from evolve_step_requests`)).rows).toEqual([{ fn: 'F1', params: { rules: RULES }, requested_by: ownerId, state: 'pending' }]);
    expect(parseStepRequest({ fn: 'F1', ...(await q(`select params from evolve_step_requests`)).rows[0].params })).toEqual({ fn: 'F1', rules: RULES }); // the runner re-validates
    expect((await q(`select count(*)::int as n from evolve_step_rules`)).rows[0].n).toBe(0);
    expect((await audits('evolve.step.freeze'))[0]).toMatchObject({ subject: 'step-15', detail: { number: 15, request: f.body.requests[0].id, rulesSha256: rulesSha256(RULES) } });
    // the runner serves it: freezeRules with the pins, by the requesting owner
    await tx(t.pool, (c) => freezeRules(c, TENANT, 15, RULES, ownerId, PINS, 'runner'));
    const g = (await owner.req('GET', '/evolve/steps/15')).body;
    expect(g.state).toBe('frozen');
    expect(g.rules).toMatchObject({ version: 1, rules: RULES, sha256: rulesSha256(RULES), frozenBy: 'Luca' });
    expect(g.events).toEqual([{ at: expect.any(String), fn: 'F1', actor: 'runner', summary: { version: 1, rulesSha256: rulesSha256(RULES), pins: 2 }, textMd: null }]);
    const same = await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES });
    expect([same.status, same.body.message]).toEqual([409, 'These rules equal the current version.']);
    const p = await owner.req('PUT', '/evolve/steps/15', { ...DRAFT, designMd: '# Changed' });
    expect(p.status).toBe(409);
    expect((await q(`select design_md from evolve_steps where number = 15`)).rows[0].design_md).toBe(DRAFT.designMd);
    // an amendment before data is filed; after a stamped run the rules are final
    expect((await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES2 })).status).toBe(200);
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await run('r-15', { n: 15, sha: rulesSha256(RULES), batch: 'A' });
    const late = await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES3 });
    expect([late.status, late.body.message]).toEqual([409, 'A bench run already carries this step, so its rules are final.']);
    expect((await q(`select count(*)::int as n from evolve_step_requests where fn = 'F1'`)).rows[0].n).toBe(2);
    // refusals of the input: 400 with a fixed text; unknown step 404; F1 only through the freeze
    expect((await owner.req('POST', '/evolve/steps/15/freeze', { rules: { ...clone(RULES), extra: 1 } })).status).toBe(400);
    expect((await owner.req('POST', '/evolve/steps/15/freeze', {})).status).toBe(400);
    expect((await owner.req('POST', '/evolve/steps/15/freeze', { rules: RULES, tenantId: 't-2' })).status).toBe(400);
    expect((await owner.req('POST', '/evolve/steps/16/freeze', { rules: RULES })).status).toBe(404);
    const viaRequests = await owner.req('POST', '/evolve/steps/15/requests', { fn: 'F1', rules: RULES3 });
    expect([viaRequests.status, viaRequests.body.message]).toEqual([400, STEP_REQUEST_INVALID]);
    expect((await q(`select count(*)::int as n from evolve_step_requests where fn = 'F1'`)).rows[0].n).toBe(2);
  });

  it('a request with a hostile parameter gets 400 and stores no row; a good one is stored with its typed params and audited', async () => {
    const { owner } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/15', DRAFT);
    const hostile: unknown[] = [
      { fn: 'F3', base: '../../etc/passwd', n: 16 }, { fn: 'F3', base: 'a'.repeat(39) + ';', n: 16 }, { fn: 'F3', base: BASE, n: '16' }, { fn: 'F3', base: BASE, n: -1 },
      { fn: 'F3', base: BASE, n: 1000 }, { fn: 'F9' }, { fn: 'F2' }, { fn: 'F5', path: '/tmp/x' }, { fn: 'F4', from: BASE, to: 'main; rm -rf /', model: true },
      { fn: 'F3', base: 'a'.repeat(900_000), n: 16 }, { fn: 'F5', tenantId: 't-2' }, [], 'F5', { fn: 'F1', rules: RULES },
    ];
    for (const b of hostile) {
      const r = await owner.req('POST', '/evolve/steps/15/requests', b);
      expect(r.status, JSON.stringify(b).slice(0, 80)).toBe(400);
      expect(r.body.message).toBe(STEP_REQUEST_INVALID);
      expect(JSON.stringify(r.body)).not.toMatch(/passwd|rm -rf|tmp/);
    }
    expect((await q(`select count(*)::int as n from evolve_step_requests`)).rows[0].n).toBe(0);
    const ok = await owner.req('POST', '/evolve/steps/15/requests', { fn: 'F3', base: BASE, n: 16 });
    expect(ok.status).toBe(200);
    expect(ok.body.requests).toEqual([{ id: expect.any(String), fn: 'F3', state: 'pending', reason: null, at: expect.any(String) }]);
    expect((await q(`select fn, params, state from evolve_step_requests`)).rows).toEqual([{ fn: 'F3', params: { base: BASE, n: 16 }, state: 'pending' }]);
    expect((await audits('evolve.step.request'))[0]).toMatchObject({ subject: 'step-15', detail: { number: 15, fn: 'F3', n: 16 } });
    expect((await owner.req('POST', '/evolve/steps/16/requests', { fn: 'F5' })).status).toBe(404);
  });

  it('open requests are capped per step', async () => {
    const { owner } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/15', DRAFT);
    for (let i = 0; i < 10; i++) expect((await owner.req('POST', '/evolve/steps/15/requests', { fn: 'F5' })).status).toBe(200);
    expect((await owner.req('POST', '/evolve/steps/15/requests', { fn: 'F5' })).status).toBe(409);
    await q(`update evolve_step_requests set state = 'done' where id = (select id from evolve_step_requests limit 1)`);
    expect((await owner.req('POST', '/evolve/steps/15/requests', { fn: 'F5' })).status).toBe(200);
  });

  it('a GET returns events with their summaries only (no row ids), newest first; golive comes from the newest F5 event', async () => {
    const { owner } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/15', DRAFT);
    expect((await owner.req('GET', '/evolve/steps/15')).body.golive).toBeNull();
    await tx(t.pool, async (c) => {
      await appendStepEvent(c, TENANT, 15, { fn: 'F5', actor: 'runner', summary: { check_runner: true, check_merged: true, check_outcome: true, check_sessions: true, stale: false, sha12: 'e'.repeat(12) }, textMd: 'an older line' });
    });
    await tx(t.pool, async (c) => {
      await appendStepEvent(c, TENANT, 15, { fn: 'F5', actor: 'runner', summary: { check_runner: false, check_merged: true, check_outcome: true, check_sessions: true, stale: true, sha12: 'f'.repeat(12) }, textMd: 'the newest line' });
      await appendStepEvent(c, TENANT, 15, { fn: 'F3', actor: 'runner', summary: { runs: 16, rates: [0.25, 0.5, 0.75] }, textMd: null });
    });
    const r = await owner.req('GET', '/evolve/steps/15');
    expect(r.status).toBe(200);
    for (const e of r.body.events) expect(Object.keys(e).sort()).toEqual(['actor', 'at', 'fn', 'summary', 'textMd']);
    expect(r.body.events.map((e: { fn: string }) => e.fn)).toEqual(['F3', 'F5', 'F5']);
    expect(r.body.events[0].summary).toEqual({ runs: 16, rates: [0.25, 0.5, 0.75] });
    expect(r.body.golive).toEqual({ line: 'the newest line', stale: true, checks: [
      { name: 'runner', ok: false }, { name: 'merged', ok: true }, { name: 'outcome', ok: true }, { name: 'sessions', ok: true }] });
    expect(JSON.stringify(r.body)).not.toMatch(/tenant_id|step_number|"id":\s*"?\d/);
    expect(await readStep(t.pool, TENANT, 15)).toEqual(r.body); // the store read (the CLI's view) is the same for the author
  });

  it('unknown and malformed step numbers are 404; the list is newest first', async () => {
    const { owner } = await routeSetup();
    expect((await owner.req('GET', '/evolve/steps/15')).status).toBe(404);
    for (const n of ['0', 'abc', '10000', '15;']) expect((await owner.req('GET', `/evolve/steps/${encodeURIComponent(n)}`)).status, n).toBe(404);
    await owner.req('PUT', '/evolve/steps/14', DRAFT);
    await owner.req('PUT', '/evolve/steps/15', DRAFT);
    expect((await owner.req('GET', '/evolve/steps')).body.map((s: { number: number }) => s.number)).toEqual([15, 14]);
    expect((await owner.req('PUT', '/evolve/steps/16', { ...DRAFT, title: '' })).status).toBe(400);
    expect((await owner.req('PUT', '/evolve/steps/16', { ...DRAFT, golive: { gitDir: '/' } })).status).toBe(400);
  });

  it('no route sets golive (the CLI\'s column) and a waiting login cannot read steps', async () => {
    const { owner } = await routeSetup();
    await owner.req('PUT', '/evolve/steps/15', DRAFT);
    expect((await q(`select golive from evolve_steps`)).rows[0].golive).toBeNull();
    const anon = new Browser(t.app);
    expect((await anon.req('GET', '/evolve/steps')).status).toBe(401);
  });
});
