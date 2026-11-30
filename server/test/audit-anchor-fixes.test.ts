// audit anchor (c49): fix round F1-P2 (split from audit-anchor.test.ts)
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


  describe('fix round (c49 review)', () => {
    it('F1: a correct signature followed by junk, or in upper case, is bad_signature', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      for (const mutate of [(g: string) => g + 'zzzz', (g: string) => g.toUpperCase(), (g: string) => g.slice(0, 62)]) {
        const ls = lines().map((l) => JSON.parse(l)); const i = ls.findIndex((l) => l.tenant === t);
        const keep = ls[i].sig; ls[i].sig = mutate(keep);
        writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 });
        expect(await statusOf(t)).toBe('bad_signature');
        ls[i].sig = keep; writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 });
        expect(await statusOf(t)).toBe('ok');
      }
    });
    it('F2: a directory in place of the file reports ok:false with a reason (no throw), per tenant too', async () => {
      const t = await fresh(2);
      mkdirSync(file);
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep).toMatchObject({ ok: false, configured: true });
      expect(rep.reason).toMatch(/not a regular file/);
      expect(rep.tenants[0].status).toBe('unreadable');
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/not a regular file/);
    });
    it('F2: the route answers 200 ok:false (not 500) and the CLI exits 1 cleanly', async () => {
      const ta = await makeTestApp({ auditAnchor: { key: KEY, file, domain: DOM } });
      try {
        const A = await withAdmin(ta.app);
        mkdirSync(file);
        const r = await A.admin.req('GET', '/operations/anchors');
        expect(r.status).toBe(200); expect(r.body).toMatchObject({ ok: false, configured: true }); expect(r.body.reason).toMatch(/not a regular file/);
        const v = spawnSync('node', ['--import', 'tsx', 'src/cli/audit-verify.ts', 't-1'], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8',
          env: { ...process.env, DATABASE_URL: TEST_DB(), DATABASE_SCHEMA: ta.schema, AUDIT_ANCHOR_FILE: file, AUDIT_ANCHOR_KEY: KEY, AUDIT_ANCHOR_DOMAIN: DOM } });
        expect(v.status).toBe(1); expect(v.stderr).not.toMatch(/unhandled|EISDIR|at .*\.ts:/i); expect(v.stdout).toMatch(/UNREADABLE/);
      } finally { await ta.close(); }
    });
    it('F3: a symlink at the anchor path is refused for verify and for writing; the target is untouched', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      const real = file + '.real'; writeFileSync(real, readFileSync(file), { mode: 0o600 }); rmSync(file); symlinkSync(real, file);
      const before = readFileSync(real, 'utf8');
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep).toMatchObject({ ok: false }); expect(rep.tenants[0].status).toBe('insecure_file'); expect(rep.reason).toMatch(/symbolic link/);
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/symbolic link/);
      expect(readFileSync(real, 'utf8')).toBe(before);
    });
    it('F3: a dangling symlink is not followed to create its target', async () => {
      await fresh(1);
      const target = join(dir, 'elsewhere.jsonl'); symlinkSync(target, file);
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/symbolic link/);
      expect(existsSync(target)).toBe(false);
    });
    it('F3: a group- or world-writable file is insecure_file; chmod 600 fixes it', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      chmodSync(file, 0o666);
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep.ok).toBe(false); expect(rep.tenants[0].status).toBe('insecure_file'); expect(rep.reason).toMatch(/chmod 600/);
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/writable by group or others/);
      chmodSync(file, 0o620); expect(await statusOf(t)).toBe('insecure_file');
      chmodSync(file, 0o600); expect(await statusOf(t)).toBe('ok');
      chmodSync(file, 0o644); expect(await statusOf(t)).toBe('ok'); // readable by others is allowed; only writable is refused
    });
    it('P1: the lock is taken before anything else is read (a held lock touches neither the database nor the file)', async () => {
      await fresh(1);
      writeFileSync(file + '.lock', '');
      const boom = new Proxy({}, { get() { throw new Error('DB TOUCHED before the lock'); } }) as unknown as pg.Pool;
      await expect(writeAnchor(boom, o())).rejects.toThrow(/another anchor write is running/);
    });
    it('P1: writers racing with growing chains never produce an older head after a newer one', async () => {
      const t = await fresh(2);
      const w = async (i: number) => { await put(s.pool, 100 + i, t); try { await writeAnchor(s.pool, o()); } catch (e) { if (!/another anchor write/.test((e as Error).message)) throw e; } };
      await Promise.all([1, 2, 3, 4, 5, 6].map(w));
      const seqs = lines().map((l) => JSON.parse(l)).filter((l) => l.tenant === t).map((l) => l.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
      expect(await statusOf(t)).toBe('ok');
    });
    it('P2: a line signed for another deployment (domain) does not verify here', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, { ...o(), domain: 'deployment-A' });
      expect(await statusOf(t, { domain: 'deployment-A' })).toBe('ok');
      expect(await statusOf(t, { domain: 'deployment-B' })).toBe('bad_signature');
    });
    it('P2: the domain is REQUIRED: without it verify says not verifiable (anchor_missing, reason: no domain) and writing is refused', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o());
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t, domain: '' });
      expect(rep).toMatchObject({ ok: false, configured: false });
      expect(rep.tenants[0].status).toBe('anchor_missing'); expect(rep.reason).toMatch(/AUDIT_ANCHOR_DOMAIN is not set/);
      await expect(writeAnchor(s.pool, { ...o(), domain: '' })).rejects.toThrow(/AUDIT_ANCHOR_DOMAIN is not set/);
      await expect(rotateAnchor(s.pool, { ...o(), domain: '', confirm: 1 })).rejects.toThrow(/AUDIT_ANCHOR_DOMAIN is not set/);
    });
    it('P2: a restored copy under another schema (stand-in for another DB name) verifies ok with the same domain, and not with another', async () => {
      const t = await fresh(4);
      await writeAnchor(s.pool, o());
      const other = await makeSchema();
      try {
        await other.pool.query(`insert into audit_events(tenant_id, actor, action, subject, result, correlation_id, detail, at, seq, prev_hash, row_hash)
          select tenant_id, actor, action, subject, result, correlation_id, detail, at, seq, prev_hash, row_hash from ${s.schema}.audit_events order by id`);
        expect((await verifyChain(other.pool, t)).ok).toBe(true);
        const rep = await verifyAnchors(other.pool, { ...o(), tenant: t });
        expect(rep.ok).toBe(true); expect(rep.tenants[0].status).toBe('ok');
        expect((await verifyAnchors(other.pool, { ...o(), tenant: t, domain: 'some-other-deployment' })).tenants[0].status).toBe('bad_signature');
      } finally { await other.drop(); }
    });
    it('P2: AUDIT_ANCHOR_DOMAIN from the environment is used', () => { expect(anchorSettings({}, { AUDIT_ANCHOR_DOMAIN: 'prod-1' }).domain).toBe('prod-1'); });
  });
});
