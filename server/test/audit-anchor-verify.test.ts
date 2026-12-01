// audit anchor (c49): verifying (split from audit-anchor.test.ts)
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type pg from 'pg';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync, statSync, readdirSync, symlinkSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { userInfo } from 'node:os';
import { makeSchema, makeTestApp, withAdmin, TEST_DB, type TestApp } from './helpers.ts';
import { audit, chainHash, verifyChain, GENESIS } from '../src/audit.ts';
import { writeAnchor, verifyAnchors, rotateAnchor, requireKey, anchorSettings, AnchorError, MIN_KEY_BYTES } from '../src/audit-anchor.ts';
import { assertLaneWipe } from '../scripts/lane-db-guard.ts';
import { KEY, DOM, put, tamper, rehashAll } from './audit-anchor-shared.ts';

describe('audit anchor (c49)', () => {
  let s: Awaited<ReturnType<typeof makeSchema>>;
  let dir = '';
  let file = '';
  const o = () => ({ key: KEY, file, domain: DOM });
  // one scratch schema per test: a tampered tenant must never block the next test's anchor (writeAnchor refuses broken chains)
  beforeEach(async () => { s = await makeSchema(); dir = mkdtempSync(join(tmpdir(), 'axion-anchor-')); file = join(dir, 'audit-anchors.jsonl'); });
  afterEach(async () => { rmSync(dir, { recursive: true, force: true }); await s.drop(); });
  let tn = 0;
  /** a tenant of its own per test, so tests never see each other's rows */
  const fresh = async (n = 6) => { const t = 'ta-' + ++tn; for (let i = 1; i <= n; i++) await put(s.pool, i, t); return t; };
  const statusOf = async (t: string, over: Record<string, unknown> = {}) => (await verifyAnchors(s.pool, { ...o(), tenant: t, ...over })).tenants.find((x) => x.tenant === t)?.status;
  const lines = () => readFileSync(file, 'utf8').split('\n').filter(Boolean);


  describe('verifying', () => {
    it('ok after a clean anchor, and still ok after the chain grew', async () => {
      const t = await fresh(4);
      await writeAnchor(s.pool, o());
      expect(await statusOf(t)).toBe('ok');
      await put(s.pool, 10, t); await put(s.pool, 11, t);
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep).toMatchObject({ ok: true, configured: true });
      expect(rep.tenants[0]).toMatchObject({ status: 'ok', anchoredSeq: 4 });
      expect(rep.lastAnchorAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    });
    it('deleting the newest N rows is `truncated` (the chain alone still says ok)', async () => {
      const t = await fresh(8);
      await writeAnchor(s.pool, o());
      await tamper(s.pool, `delete from audit_events where tenant_id=$1 and seq > 5`, [t]);
      expect(await verifyChain(s.pool, t)).toMatchObject({ ok: true, checked: 5 }); // the c31 limit: internally consistent
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep.ok).toBe(false);
      expect(rep.tenants[0]).toMatchObject({ status: 'truncated', anchoredSeq: 8 });
      expect(rep.tenants[0].reason).toMatch(/seq 8 is no longer in the chain/);
    });
    it('deleting just the newest one row is truncated too', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o());
      await tamper(s.pool, `delete from audit_events where tenant_id=$1 and seq = 3`, [t]);
      expect(await statusOf(t)).toBe('truncated');
    });
    it('deleting through the c31 purge path (axion.purge_demo) is still caught', async () => {
      const t = await fresh(4);
      await writeAnchor(s.pool, o());
      const c = await s.pool.connect();
      try {
        await c.query('begin'); await c.query(`set local axion.purge_demo = 'on'`);
        // the guard on audit_events has no purge exception (c31), so this must fail; the tail stays and the anchor stays ok
        await expect(c.query(`delete from audit_events where tenant_id=$1 and seq=4`, [t])).rejects.toThrow(/append-only/);
        await c.query('rollback');
      } finally { c.release(); }
      expect(await statusOf(t)).toBe('ok');
    });
    it('a full rehash with recomputed hashes is `rewritten` (the chain alone still says ok)', async () => {
      const t = await fresh(6);
      await writeAnchor(s.pool, o());
      await rehashAll(s.pool, t);
      expect(await verifyChain(s.pool, t)).toMatchObject({ ok: true, checked: 6 });
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep.tenants[0]).toMatchObject({ status: 'rewritten' });
      expect(rep.ok).toBe(false);
    });
    it('a rehash that also drops the tail is truncated', async () => {
      const t = await fresh(6);
      await writeAnchor(s.pool, o());
      await tamper(s.pool, `delete from audit_events where tenant_id=$1 and seq > 2`, [t]);
      await rehashAll(s.pool, t);
      expect(await statusOf(t)).toBe('truncated');
    });
    it('a rewrite of an older anchored row is found even after a later anchor', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o());
      await put(s.pool, 7, t); await put(s.pool, 8, t);
      await writeAnchor(s.pool, o());
      await rehashAll(s.pool, t, (n) => (n === 3 ? '{"n":3,"evil":1}' : `{"n":${n}}`));
      expect(await statusOf(t)).toBe('rewritten');
    });
    it('rows added after the anchor are not a problem (rewrite only after the anchor is invisible to it: stated limit)', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o());
      await put(s.pool, 4, t);
      await tamper(s.pool, `update audit_events set detail='{"n":"x"}' where tenant_id=$1 and seq=4`, [t]);
      expect(await statusOf(t)).toBe('ok'); // seq 4 is past the anchor: only the c31 chain check sees that edit
      expect((await verifyChain(s.pool, t)).ok).toBe(false);
    });
    it('editing a line of the anchor file is `bad_signature`', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o());
      const ls = lines().map((l) => JSON.parse(l));
      const i = ls.findIndex((l) => l.tenant === t); ls[i].seq = 1; // the attacker lowers the anchored seq
      writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n');
      expect(await statusOf(t)).toBe('bad_signature');
    });
    it('editing the anchored hash, or the tenant name, is bad_signature', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      const ls = lines().map((l) => JSON.parse(l)); const i = ls.findIndex((l) => l.tenant === t);
      ls[i].rowHash = 'f'.repeat(64);
      writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n');
      expect(await statusOf(t)).toBe('bad_signature');
    });
    it('garbage in the file, or a wrong key, is bad_signature (never ok)', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      expect(await statusOf(t, { key: randomBytes(32).toString('hex') })).toBe('bad_signature');
      writeFileSync(file, readFileSync(file, 'utf8') + 'not json\n');
      expect(await statusOf(t)).toBe('bad_signature');
    });
    it('a forged line signed by someone without the key is rejected', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      const ls = lines().map((l) => JSON.parse(l)); const i = ls.findIndex((l) => l.tenant === t);
      ls[i].sig = ls[i].sig.replace(/^./, (c: string) => (c === '0' ? '1' : '0'));
      writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n');
      expect(await statusOf(t)).toBe('bad_signature');
    });
    it('no key is `anchor_missing`, never ok', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      const rep = await verifyAnchors(s.pool, { file, tenant: t, key: '' });
      expect(rep).toMatchObject({ ok: false, configured: false });
      expect(rep.tenants[0]).toMatchObject({ status: 'anchor_missing' });
      expect(rep.tenants[0].reason).toMatch(/AUDIT_ANCHOR_KEY/);
    });
    it('a short key is anchor_missing too', async () => { const t = await fresh(1); expect(await statusOf(t, { key: 'short' })).toBe('anchor_missing'); });
    it('no file is `anchor_missing`', async () => {
      const t = await fresh(2);
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep).toMatchObject({ ok: false, configured: false, lastAnchorAt: null });
      expect(rep.tenants[0].status).toBe('anchor_missing');
    });
    it('a tenant that has rows but no anchor line is anchor_missing, not ok', async () => {
      const a = await fresh(2);
      await writeAnchor(s.pool, o());
      const b = await fresh(2);
      expect(await statusOf(b)).toBe('anchor_missing');
      expect(await statusOf(a)).toBe('ok');
    });
    it('a tenant whose rows are all gone is truncated', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o());
      await tamper(s.pool, `delete from audit_events where tenant_id=$1`, [t]);
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep.tenants.find((x) => x.tenant === t)?.status).toBe('truncated');
      expect(rep.ok).toBe(false);
    });
    it('without a tenant filter every tenant is reported, one bad tenant fails the whole', async () => {
      const a = await fresh(2); const b = await fresh(2);
      await writeAnchor(s.pool, o());
      await tamper(s.pool, `delete from audit_events where tenant_id=$1 and seq=2`, [b]);
      const rep = await verifyAnchors(s.pool, o());
      expect(rep.tenants.find((x) => x.tenant === a)?.status).toBe('ok');
      expect(rep.tenants.find((x) => x.tenant === b)?.status).toBe('truncated');
      expect(rep.ok).toBe(false);
    });
  });
});
