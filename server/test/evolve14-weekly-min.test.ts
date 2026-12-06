import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { lintMigration } from './migration-lint.ts';
import { SettingsIn } from '../src/evolve-loop/schemas.ts';
import { EVOLVE_BENCH_WEEKLY } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 14, task 1 (S14-R7, M2): migration 0074 and the weekly bench minimum, 60 -> 120. The numbers come from the contract; the
// literals below are the spec's (a change of the constant must be a deliberate edit here).
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0074_evolve_weekly_min.up.sql', DOWN = '0074_evolve_weekly_min.down.sql';
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').split(';').map((s) => s.trim()).filter(Boolean);
const TENANT = 't-1';
const CHECK = 'evolve_settings_bench_weekly_minutes_check';

let t: TestApp | undefined;
afterEach(async () => { await t?.close(); t = undefined; });

describe('the contract and the schema', () => {
  it('the weekly minimum is 120, the maximum and the default are unchanged, and the schema follows the constant', () => {
    expect(EVOLVE_BENCH_WEEKLY).toEqual({ min: 120, max: 10080, default: 240 });
    const ok = (n: unknown) => SettingsIn.safeParse({ benchWeeklyMinutes: n }).success;
    expect([0, 120, 240, 10080].every(ok)).toBe(true);
    expect([1, 59, 60, 119, 10081, -1, 120.5].some(ok)).toBe(false);
  });
});

describe('migration 0074', () => {
  it('is one update and two statements on the weekly check of evolve_settings, and passes the c80 lint', () => {
    const up = statements(read(UP));
    expect(up).toHaveLength(3);
    expect(up[0]).toBe('update evolve_settings set bench_weekly_minutes = 120 where bench_weekly_minutes between 1 and 119');
    expect(up[1]).toBe(`alter table evolve_settings drop constraint ${CHECK}`);
    expect(up[2]).toBe(`alter table evolve_settings add constraint ${CHECK} check (bench_weekly_minutes = 0 or bench_weekly_minutes between 120 and 10080)`);
    expect(statements(read(DOWN))).toEqual([
      `alter table evolve_settings drop constraint if exists ${CHECK}`,
      `alter table evolve_settings add constraint ${CHECK} check (bench_weekly_minutes = 0 or bench_weekly_minutes between 60 and 10080)`,
    ]);
    expect(lintMigration({ name: '0074_evolve_weekly_min', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
  });

  it('the DB: the check keeps the name 0072 gave it; 1..119 are refused, 0 and 120..10080 accepted', async () => {
    t = await makeTestApp({});
    const q = (sql: string, args: unknown[] = []) => t!.pool.query(sql, args);
    const put = (v: number) => q(`insert into evolve_settings (tenant_id, bench_weekly_minutes) values ($1, $2) on conflict (tenant_id) do update set bench_weekly_minutes = excluded.bench_weekly_minutes`, [TENANT, v]);
    expect((await q(`select conname from pg_constraint where conrelid = 'evolve_settings'::regclass and contype = 'c' and conname = $1`, [CHECK])).rowCount).toBe(1);
    for (const v of [0, 120, 240, 10080]) await put(v);
    for (const v of [1, 59, 60, 90, 119, 10081, -1]) await expect(put(v), String(v)).rejects.toThrow(new RegExp(CHECK));
  });

  it('the up step raises a stored 1..119 to 120 and leaves 0 and 120 or more alone; the down step re-allows 60 and is re-runnable', async () => {
    t = await makeTestApp({});
    const q = (sql: string, args: unknown[] = []) => t!.pool.query(sql, args);
    const put = (v: number) => q(`insert into evolve_settings (tenant_id, bench_weekly_minutes) values ($1, $2) on conflict (tenant_id) do update set bench_weekly_minutes = excluded.bench_weekly_minutes`, [TENANT, v]);
    const stored = async () => (await q('select bench_weekly_minutes from evolve_settings where tenant_id = $1', [TENANT])).rows[0].bench_weekly_minutes;
    await q(read(DOWN));
    await q(read(DOWN)); // re-runnable
    await put(60); // the old bound holds again
    await expect(put(59), 'below the old minimum').rejects.toThrow(new RegExp(CHECK));
    for (const [before, after] of [[60, 120], [90, 120], [1, 120], [119, 120], [0, 0], [120, 120], [121, 121], [240, 240], [10080, 10080]]) {
      await put(before);
      await q(read(UP));
      expect(await stored(), `${before}`).toBe(after);
      await q(read(DOWN));
    }
    await q(read(UP));
    await expect(put(60)).rejects.toThrow(new RegExp(CHECK));
    await put(120);
  });
});

describe('PUT /evolve/settings', () => {
  it('benchWeeklyMinutes 119 is 400, 120 is 200, 0 is 200; the stored value is what was written', async () => {
    t = await makeTestApp({ staffingStepMs: 100_000 });
    const A = await withAdmin(t.app);
    const r119 = await A.admin.req('PUT', '/evolve/settings', { benchWeeklyMinutes: 119 });
    expect(r119.status, JSON.stringify(r119.body)).toBe(400);
    const r120 = await A.admin.req('PUT', '/evolve/settings', { benchWeeklyMinutes: 120 });
    expect(r120.status, JSON.stringify(r120.body)).toBe(200);
    expect(r120.body.settings).toMatchObject({ benchWeeklyMinutes: 120 });
    const r0 = await A.admin.req('PUT', '/evolve/settings', { benchWeeklyMinutes: 0 });
    expect(r0.status, JSON.stringify(r0.body)).toBe(200);
    expect(r0.body.settings).toMatchObject({ benchWeeklyMinutes: 0 });
    expect((await A.admin.req('PUT', '/evolve/settings', { benchWeeklyMinutes: 60 })).status).toBe(400);
  });
});
