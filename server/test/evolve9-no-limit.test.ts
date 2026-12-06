import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { lintMigration } from './migration-lint.ts';
import { readSettings, writeSettings } from '../src/evolve-loop/store.ts';
import { SettingsIn } from '../src/evolve-loop/schemas.ts';
import { EVOLVE_LIMITS, EVOLVE_LIMIT_MINS, EVOLVE_BENCH_CYCLES, EVOLVE_BENCH_WEEKLY, EVOLVE_NO_LIMIT } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 9, task 1: migration 0072 and the "0 = no limit" contract (S9-R1, S9-R4c, S9-R6).
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0072_evolve_no_limit.up.sql', DOWN = '0072_evolve_no_limit.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const TENANT = 't-1';
const CHECK = 'evolve_settings_bench_cycles_per_day_check';

let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });

describe('the contract constants', () => {
  it('0 = no limit; a value between 0 and the old minimum is not a limit; the ranges are the spec\'s', () => {
    expect(EVOLVE_NO_LIMIT).toBe(0);
    expect(EVOLVE_LIMITS).toEqual({ changesPerDay: { min: 0, max: 48, default: 48 }, wallMinutes: { min: 0, max: 45, default: 45 }, engineerMinutes: { min: 0, max: 30, default: 30 }, rollbacksToPause: { min: 0, max: 2, default: 2 } });
    expect(EVOLVE_LIMIT_MINS).toEqual({ changesPerDay: 1, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1 });
    expect(EVOLVE_BENCH_CYCLES).toEqual({ min: 0, max: 20, default: 1 });
    expect(EVOLVE_BENCH_WEEKLY).toEqual({ min: 120, max: 10080, default: 240 }); // min 60 before step 14 (S14-R7)
  });

  it('SettingsIn: exactly 0 or [min..max] for every limit', () => {
    const ok = (b: unknown) => SettingsIn.safeParse(b).success;
    for (const k of Object.keys(EVOLVE_LIMITS) as (keyof typeof EVOLVE_LIMITS)[]) {
      expect(ok({ [k]: 0 }), `${k} 0`).toBe(true);
      expect(ok({ [k]: EVOLVE_LIMIT_MINS[k] }), `${k} min`).toBe(true);
      expect(ok({ [k]: EVOLVE_LIMITS[k].max }), `${k} max`).toBe(true);
      expect(ok({ [k]: EVOLVE_LIMITS[k].max + 1 }), `${k} max+1`).toBe(false);
      expect(ok({ [k]: -1 }), `${k} -1`).toBe(false);
      if (EVOLVE_LIMIT_MINS[k] > 1) expect(ok({ [k]: EVOLVE_LIMIT_MINS[k] - 1 }), `${k} min-1`).toBe(false);
      expect(ok({ [k]: EVOLVE_LIMIT_MINS[k] + 0.5 }), `${k} fraction`).toBe(false);
    }
    expect([0, 1, 20].every((n) => ok({ benchCyclesPerDay: n }))).toBe(true);
    expect([21, -1, 1.5].some((n) => ok({ benchCyclesPerDay: n }))).toBe(false);
    expect([0, 120, 240, 10080].every((n) => ok({ benchWeeklyMinutes: n }))).toBe(true);
    expect([1, 59, 60, 119, 10081, -1, 120.5, '240', null].some((n) => ok({ benchWeeklyMinutes: n }))).toBe(false);
  });
});

describe('migration 0072', () => {
  it('is three statements on evolve_settings, passes the c80 lint, and the down file reverses it', async () => {
    const up = statements(read(UP));
    expect(up).toHaveLength(4);
    for (const s of up) expect(s, s.slice(0, 80)).toMatch(/^alter table evolve_settings (drop constraint|add constraint|add column bench_weekly_minutes|alter column changes_per_day set default 48)/);
    expect(up.join('\n')).not.toMatch(/\b(rename|drop (table|column)|delete|update)\b/i);
    expect(lintMigration({ name: '0072_evolve_no_limit', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
  });

  it('the DB: the cycles CHECK is 0..20 (under the name Postgres gave 0067\'s), the weekly CHECK is 0 or 120..10080 (since 0074), the changes default is 48; the down file reverses all three', async () => {
    t = await makeTestApp({});
    const q = (sql: string, args: unknown[] = []) => t.pool.query(sql, args);
    const insert = (col: string, v: number) => q(`insert into evolve_settings (tenant_id, ${col}) values ($1, $2) on conflict (tenant_id) do update set ${col} = excluded.${col}`, [TENANT, v]);
    // the constraint has the name the migration drops and re-adds
    expect((await q(`select conname from pg_constraint where conrelid = 'evolve_settings'::regclass and contype = 'c' and conname = $1`, [CHECK])).rowCount).toBe(1);
    await insert('bench_cycles_per_day', 0);
    await insert('bench_cycles_per_day', 20);
    await expect(insert('bench_cycles_per_day', 21)).rejects.toThrow(new RegExp(CHECK));
    await expect(insert('bench_cycles_per_day', -1)).rejects.toThrow(/check/);
    for (const ok of [0, 120, 240, 10080]) await insert('bench_weekly_minutes', ok);
    for (const bad of [30, 59, 60, 119, 10081, -1]) await expect(insert('bench_weekly_minutes', bad), String(bad)).rejects.toThrow(/bench_weekly_minutes_check/);
    await q('delete from evolve_settings');
    // defaults: a row first written by a patch without them (S9-R4c: changes_per_day was 12)
    await tx(t.pool, (c) => writeSettings(c, TENANT, { ideasEnabled: true }, 'u-1'));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ changesPerDay: 48, benchWeeklyMinutes: 240, benchCyclesPerDay: 1 });
    // a stored 0 reads back as 0 (not as a default)
    await tx(t.pool, (c) => writeSettings(c, TENANT, { changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 }, 'u-1'));
    expect(await readSettings(t.pool, TENANT)).toMatchObject({ changesPerDay: 0, wallMinutes: 0, engineerMinutes: 0, rollbacksToPause: 0, benchCyclesPerDay: 0, benchWeeklyMinutes: 0 });
    // down: refuses while a cycles value above 2 is stored; then reverses all three
    await insert('bench_cycles_per_day', 3);
    await expect(q(read(DOWN))).rejects.toThrow(new RegExp(CHECK));
    await insert('bench_cycles_per_day', 2);
    await q(read(DOWN));
    await expect(insert('bench_cycles_per_day', 3)).rejects.toThrow(new RegExp(CHECK));
    await expect(q('select bench_weekly_minutes from evolve_settings')).rejects.toThrow(/does not exist/);
    await q('delete from evolve_settings');
    await tx(t.pool, (c) => c.query(`insert into evolve_settings (tenant_id) values ($1)`, [TENANT]));
    expect((await q('select changes_per_day from evolve_settings')).rows[0].changes_per_day).toBe(12);
    await q(read(DOWN)); // re-runnable
    await q(read(UP));
    await insert('bench_cycles_per_day', 20);
  });
});
