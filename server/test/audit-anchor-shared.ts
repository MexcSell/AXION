// Shared helpers of the audit-anchor tests (c49), split into audit-anchor*.test.ts so no file takes 2 min (fast deploy, 2026-12-01).
import type pg from 'pg';
import { randomBytes } from 'node:crypto';
import { audit, chainHash, GENESIS } from '../src/audit.ts';

export const KEY = randomBytes(32).toString('hex');
export const DOM = 'test-deployment';
export const put = (pool: pg.Pool, n: number, tenantId: string) =>
  audit(pool, { tenantId, actor: 'u1', action: 'test.event', subject: 'x' + n, result: 'ok', correlationId: 'c' + n, detail: { n } });
export async function tamper(pool: pg.Pool, sql: string, params: unknown[] = []) {
  const c = await pool.connect();
  try {
    await c.query('alter table audit_events disable trigger user');
    try { await c.query(sql, params); } finally { await c.query('alter table audit_events enable trigger user'); }
  } finally { c.release(); }
}
/** The attacker's best move: rewrite every row of a tenant with recomputed hashes (the chain stays internally consistent). */
export async function rehashAll(pool: pg.Pool, tenant: string, edit: (n: number) => string = (n) => `{"n":${n},"evil":true}`) {
  const c = await pool.connect();
  try {
    await c.query('alter table audit_events disable trigger user');
    const rows = (await c.query(`select seq, to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at, actor, action, subject, result, correlation_id from audit_events where tenant_id=$1 order by seq`, [tenant])).rows;
    let prev = GENESIS;
    for (const r of rows) {
      const detail = JSON.parse(edit(Number(r.seq)));
      const h = chainHash(prev, { tenantId: tenant, seq: Number(r.seq), at: r.at, actor: r.actor, action: r.action, subject: r.subject, result: r.result, correlationId: r.correlation_id, detail });
      await c.query('update audit_events set detail=$3, prev_hash=$4, row_hash=$5 where tenant_id=$1 and seq=$2', [tenant, r.seq, JSON.stringify(detail), prev, h]);
      prev = h;
    }
    await c.query('alter table audit_events enable trigger user');
  } finally { c.release(); }
}
