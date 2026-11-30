// audit anchor (c49): rolled back, the CLIs, GET /operations/anchors (split from audit-anchor.test.ts)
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


  describe('rolled back (honest limits)', () => {
    it('deleting the last line of a multi-tenant checkpoint after a later write is `rolled_back`', async () => {
      const a = await fresh(2); const b = await fresh(2);
      await writeAnchor(s.pool, o());
      await put(s.pool, 50, a);
      await writeAnchor(s.pool, o()); // the second checkpoint holds every tenant in this schema
      const ls = lines(); writeFileSync(file, ls.slice(0, -1).join('\n') + '\n');
      const rep = await verifyAnchors(s.pool, o());
      expect(rep.ok).toBe(false);
      expect(rep.tenants.every((t) => t.status === 'rolled_back')).toBe(true);
      expect(rep.tenants[0].reason).toMatch(/last checkpoint has \d+ of \d+ lines/);
      void b;
    });
    it('deleting a line in the middle of the file is rolled_back (the counter has a gap)', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o()); await put(s.pool, 5, t); await writeAnchor(s.pool, o()); await put(s.pool, 6, t); await writeAnchor(s.pool, o());
      const ls = lines(); const keep = ls.filter((_, i) => i !== 1);
      writeFileSync(file, keep.join('\n') + '\n');
      expect(await statusOf(t)).toBe('rolled_back');
    });
    it('deleting the first line is rolled_back (the counter no longer starts at 1)', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o()); await put(s.pool, 5, t); await writeAnchor(s.pool, o());
      writeFileSync(file, lines().slice(1).join('\n') + '\n');
      expect(await statusOf(t)).toBe('rolled_back');
    });
    it('replaying an old line at the end (older seq after a newer one) is rolled_back', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o()); const old = lines().find((l) => JSON.parse(l).tenant === t)!;
      await put(s.pool, 5, t); await writeAnchor(s.pool, o());
      const r = JSON.parse(old); // re-sign is impossible without the key, so the replay keeps its old n and breaks the counter
      writeFileSync(file, readFileSync(file, 'utf8') + JSON.stringify(r) + '\n');
      expect(await statusOf(t)).toBe('rolled_back');
    });
    it('LIMIT: deleting the whole final single-tenant checkpoint cannot be seen from the file (ok, not a false alarm)', async () => {
      const t = 'solo-' + randomBytes(3).toString('hex');
      const sc = await makeSchema();
      try {
        await put(sc.pool, 1, t); await writeAnchor(sc.pool, o());
        await put(sc.pool, 2, t); await writeAnchor(sc.pool, o());
        writeFileSync(file, lines().slice(0, -1).join('\n') + '\n');
        const rep = await verifyAnchors(sc.pool, { ...o(), tenant: t });
        expect(rep.tenants[0]).toMatchObject({ status: 'ok', anchoredSeq: 1 }); // documented limit: undetectable; the older anchor still holds
      } finally { await sc.drop(); }
    });
  });

  describe('the CLIs', () => {
    const run = (script: string, extra: Record<string, string>, args: string[] = []) =>
      spawnSync('node', ['--import', 'tsx', `src/cli/${script}.ts`, ...args], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: TEST_DB(), DATABASE_SCHEMA: s.schema, AUDIT_ANCHOR_FILE: file, AUDIT_ANCHOR_KEY: '', AUDIT_ANCHOR_DOMAIN: DOM, ...extra } });
    it('audit:anchor writes, audit:verify passes (exit 0) and reports the anchor', async () => {
      const t = await fresh(3);
      const a = run('audit-anchor', { AUDIT_ANCHOR_KEY: KEY });
      expect(a.status).toBe(0); expect(a.stdout).toMatch(/audit anchor written/); expect(a.stdout).toMatch(/copy off-host: line \d+ sig [0-9a-f]{12}\b/); expect(a.stdout + a.stderr).not.toContain(KEY);
      const v = run('audit-verify', { AUDIT_ANCHOR_KEY: KEY }, [t]);
      expect(v.status).toBe(0); expect(v.stdout).toMatch(new RegExp(`audit anchor OK for ${t}`));
    });
    it('audit:verify with no key exits 1 and says not verifiable', async () => {
      const t = await fresh(2);
      const v = run('audit-verify', {}, [t]);
      expect(v.status).toBe(1); expect(v.stdout).toMatch(/audit chain OK/); expect(v.stdout).toMatch(/ANCHOR_MISSING/);
    });
    it('audit:verify exits 1 on a truncated tail', async () => {
      const t = await fresh(5);
      expect(run('audit-anchor', { AUDIT_ANCHOR_KEY: KEY }).status).toBe(0);
      await tamper(s.pool, `delete from audit_events where tenant_id=$1 and seq>3`, [t]);
      const v = run('audit-verify', { AUDIT_ANCHOR_KEY: KEY }, [t]);
      expect(v.status).toBe(1); expect(v.stdout).toMatch(/TRUNCATED/);
    });
    it('audit:anchor with no key exits 1 and writes nothing', async () => {
      await fresh(1);
      const a = run('audit-anchor', {});
      expect(a.status).toBe(1); expect(a.stderr).toMatch(/NOT written/); expect(existsSync(file)).toBe(false);
    });
  });
});

describe('GET /operations/anchors', () => {
  let t: TestApp; let dir = ''; let file = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'axion-anchor-')); file = join(dir, 'a.jsonl'); });
  afterEach(async () => { await t.close(); rmSync(dir, { recursive: true, force: true }); });

  it('an admin sees the status of their tenant; a member gets 403; a signed-out caller 401', async () => {
    t = await makeTestApp({ auditAnchor: { key: KEY, file, domain: DOM } });
    const A = await withAdmin(t.app); const m = await A.member('Mina');
    const before = await A.admin.req('GET', '/operations/anchors');
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ configured: false, ok: false, lastAnchorAt: null });
    expect(before.body.tenants[0].status).toBe('anchor_missing');
    await writeAnchor(t.pool, { key: KEY, file, domain: DOM });
    const after = await A.admin.req('GET', '/operations/anchors');
    expect(after.body).toMatchObject({ configured: true, ok: true });
    expect(after.body.tenants).toHaveLength(1);
    expect(after.body.tenants[0]).toMatchObject({ tenant: 't-1', status: 'ok' });
    expect(after.body.lastAnchorAt).toMatch(/^\d{4}-/);
    expect((await m.b.req('GET', '/operations/anchors')).status).toBe(403);
    const anon = await t.app.inject({ method: 'GET', url: '/api/v1/operations/anchors' });
    expect(anon.statusCode).toBe(401);
  });
  it('shows truncated after a tail delete, and the response carries no key, file path or hash', async () => {
    t = await makeTestApp({ auditAnchor: { key: KEY, file, domain: DOM } });
    const A = await withAdmin(t.app);
    await writeAnchor(t.pool, { key: KEY, file, domain: DOM });
    await tamper(t.pool, `delete from audit_events where tenant_id='t-1' and seq = (select max(seq) from audit_events where tenant_id='t-1')`);
    const r = await A.admin.req('GET', '/operations/anchors');
    expect(r.body.ok).toBe(false);
    expect(r.body.tenants[0].status).toBe('truncated');
    const text = JSON.stringify(r.body);
    expect(text).not.toContain(KEY); expect(text).not.toContain(dir); expect(text).not.toContain('audit-anchors'); expect(text).not.toMatch(/[0-9a-f]{64}/);
  });
  it('another tenant is never listed', async () => {
    t = await makeTestApp({ auditAnchor: { key: KEY, file, domain: DOM } });
    const A = await withAdmin(t.app);
    await put(t.pool, 1, 'other-tenant');
    await writeAnchor(t.pool, { key: KEY, file, domain: DOM });
    const r = await A.admin.req('GET', '/operations/anchors');
    expect(r.body.tenants.map((x: any) => x.tenant)).toEqual(['t-1']);
  });
  it('shows when the anchor file was restarted by a rotation (restartedAt), and null before', async () => {
    t = await makeTestApp({ auditAnchor: { key: KEY, file, domain: DOM } });
    const A = await withAdmin(t.app);
    await writeAnchor(t.pool, { key: KEY, file, domain: DOM });
    expect((await A.admin.req('GET', '/operations/anchors')).body.restartedAt).toBeNull();
    await rotateAnchor(t.pool, { key: KEY, file, domain: DOM, confirm: 1, force: true });
    const r = await A.admin.req('GET', '/operations/anchors');
    expect(r.body).toMatchObject({ ok: true }); expect(r.body.restartedAt).toMatch(/^\d{4}-/);
    expect(JSON.stringify(r.body)).not.toMatch(/\.bad|[0-9a-f]{64}/);
  });
  it('without AUDIT_ANCHOR_DOMAIN the route says not verifiable', async () => {
    t = await makeTestApp({ auditAnchor: { key: KEY, file, domain: '' } });
    const A = await withAdmin(t.app);
    const r = await A.admin.req('GET', '/operations/anchors');
    expect(r.body).toMatchObject({ ok: false, configured: false }); expect(r.body.reason).toMatch(/AUDIT_ANCHOR_DOMAIN/);
  });
  it('is rate limited per session', async () => {
    t = await makeTestApp({ auditAnchor: { key: KEY, file, domain: DOM } });
    const A = await withAdmin(t.app);
    let last = 0;
    for (let i = 0; i < 13; i++) last = (await A.admin.req('GET', '/operations/anchors')).status;
    expect(last).toBe(429);
  });
});
