import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintMigration } from './migration-lint.ts';

// Evolution step 3, task 1: migration 0066 (Settings › Evolution, the scorecard rows, the runner status, thumbs, reverts).
// C3: it is expand-only (old code, 66187928, keeps running on the new schema) and has a real down file.
const MIG = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const read = (f: string) => readFileSync(join(MIG, f), 'utf8');
const UP = '0066_evolve_loop.up.sql', DOWN = '0066_evolve_loop.down.sql';
const TABLES = ['evolve_settings', 'evolve_changes', 'evolve_runner_status', 'evolve_thumbs', 'evolve_reverts'];
const statements = (sql: string) => sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '').split(';').map((s) => s.trim()).filter(Boolean);

describe('migration 0066', () => {
  it('0066 is expand-only', () => {
    const up = statements(read(UP));
    expect(up.length).toBeGreaterThanOrEqual(6); // five tables and the index
    for (const s of up) expect(s, s.slice(0, 80)).toMatch(/^\s*(create table|create index|create unique index)\b/i);
    for (const t of TABLES) expect(up.some((s) => new RegExp(`^create table ${t}\\s*\\(`, 'i').test(s)), t).toBe(true);
    const down = statements(read(DOWN));
    expect(down.length).toBeGreaterThan(0);
    const dropped = down.flatMap((s) => { const m = /^drop table (?:if exists )?([a-z_][a-z0-9_]*)\s*$/i.exec(s); return m ? [m[1]] : ['<not a plain drop table: ' + s.slice(0, 60) + '>']; });
    expect(dropped.sort()).toEqual([...TABLES].sort());
  });

  it('0066 passes the c80 lint', () => {
    expect(lintMigration({ name: '0066_evolve_loop', up: read(UP), down: read(DOWN) }, new Set(['audit_events', 'events', 'messages', 'task_reviews', 'approval_requests', 'mission_ledgers']))).toEqual([]);
  });
});
