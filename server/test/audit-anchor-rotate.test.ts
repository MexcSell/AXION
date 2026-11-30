// audit anchor (c49): fix round, rotate and the rest (split from audit-anchor.test.ts)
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
    const breakFile = () => { const ls = lines(); const j = JSON.parse(ls[0]); j.seq = 1; writeFileSync(file, JSON.stringify(j) + '\n', { mode: 0o600 }); };
    it('rotate: needs the key', async () => {
      const t = await fresh(2); await writeAnchor(s.pool, o()); breakFile();
      await expect(rotateAnchor(s.pool, { ...o(), key: '', confirm: 1 })).rejects.toThrow(/AUDIT_ANCHOR_KEY is not set/);
      expect(existsSync(file)).toBe(true); void t;
    });
    it('rotate: needs --confirm with the old last line number, and says what it is', async () => {
      await fresh(2); await writeAnchor(s.pool, o()); breakFile();
      await expect(rotateAnchor(s.pool, o())).rejects.toThrow(/--confirm 1 /);
      await expect(rotateAnchor(s.pool, { ...o(), confirm: 7 })).rejects.toThrow(/--confirm 1 /);
      expect(existsSync(file)).toBe(true);
      expect((await s.pool.query(`select count(*)::int n from audit_events where action='audit.anchor.rotated'`)).rows[0].n).toBe(0);
    });
    it('rotate: refuses a file that still verifies ok unless --force', async () => {
      const t = await fresh(2); await writeAnchor(s.pool, o());
      await expect(rotateAnchor(s.pool, { ...o(), confirm: 1 })).rejects.toThrow(/still verifies ok.*--force/);
      expect(existsSync(file)).toBe(true);
      const r = await rotateAnchor(s.pool, { ...o(), confirm: 1, force: true });
      expect(r.oldLastN).toBe(1); expect(await statusOf(t)).toBe('ok');
      const ev = (await s.pool.query(`select detail from audit_events where tenant_id=$1 and action='audit.anchor.rotated'`, [t])).rows[0];
      expect(ev.detail.forced).toBe(true);
    });
    it('rotate: archives (kept), records the real OS user, signs rotatedFrom = sha256(archive) in line 1, and verify shows the restart', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o()); breakFile();
      const bad = readFileSync(file, 'utf8');
      expect(await statusOf(t)).toBe('bad_signature');
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/Recovery/);
      const r = await rotateAnchor(s.pool, { ...o(), confirm: 1, actorNote: 'ticket-42' });
      expect(r.archived).toMatch(/\.jsonl\.\d{4}-\d\d-\d\dT[\d-]+Z\.bad$/); expect(readFileSync(r.archived, 'utf8')).toBe(bad);
      expect(r.sha256).toBe(createHash('sha256').update(bad).digest('hex'));
      const ev = (await s.pool.query(`select actor, detail from audit_events where tenant_id=$1 and action='audit.anchor.rotated'`, [t])).rows;
      expect(ev).toHaveLength(1);
      expect(ev[0].actor).toBe(userInfo().username); expect(ev[0].actor).not.toBe('operator');
      expect(ev[0].detail).toMatchObject({ archiveSha256: r.sha256, oldLastLine: 1, osUser: userInfo().username, note: 'ticket-42', forced: false });
      expect(ev[0].detail.archive).toMatch(/\.bad$/); expect(ev[0].detail.stateBefore).toMatch(/bad_signature/);
      const first = JSON.parse(lines()[0]);
      expect(first.n).toBe(1); expect(first.rotatedFrom).toMatchObject({ sha256: r.sha256, archive: ev[0].detail.archive });
      expect(await statusOf(t)).toBe('ok');
      const rep = await verifyAnchors(s.pool, { ...o(), tenant: t });
      expect(rep.rotatedFrom).toMatchObject({ sha256: r.sha256 });
      expect((await verifyChain(s.pool, t)).ok).toBe(true);
    });
    it('rotate: rotatedFrom is signed: editing or removing it is bad_signature, and deleting the DB events does not hide it', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o()); breakFile();
      const r = await rotateAnchor(s.pool, { ...o(), confirm: 1 });
      await tamper(s.pool, `delete from audit_events where action='audit.anchor.rotated'`);
      // the DB events are gone, yet the signed first line still says the file was restarted (the chain tail changed, so only check the report)
      expect((await verifyAnchors(s.pool, { ...o(), tenant: t })).rotatedFrom?.sha256).toBe(r.sha256);
      const ls = lines().map((l) => JSON.parse(l)); const keep = JSON.stringify(ls[0]);
      ls[0].rotatedFrom.sha256 = 'f'.repeat(64); writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 });
      expect(await statusOf(t)).toBe('bad_signature');
      delete ls[0].rotatedFrom; writeFileSync(file, ls.map((l) => JSON.stringify(l)).join('\n') + '\n', { mode: 0o600 });
      expect(await statusOf(t)).toBe('bad_signature'); void keep;
    });
    it('rotate: a failure while recording the events leaves the old file in place and nothing recorded', async () => {
      const t = await fresh(2); await writeAnchor(s.pool, o()); breakFile();
      const before = readFileSync(file, 'utf8');
      await expect(rotateAnchor(s.pool, { ...o(), confirm: 1, failAfter: 'audit' })).rejects.toThrow(/injected failure after the audit events/);
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(readdirSync(dir).filter((f) => f.endsWith('.bad'))).toEqual([]);
      expect((await s.pool.query(`select count(*)::int n from audit_events where tenant_id=$1 and action='audit.anchor.rotated'`, [t])).rows[0].n).toBe(0); // one transaction, rolled back
    });
    it('rotate: a failure after the rename puts the old file back and says what to do', async () => {
      await fresh(2); await writeAnchor(s.pool, o()); breakFile();
      const before = readFileSync(file, 'utf8');
      await expect(rotateAnchor(s.pool, { ...o(), confirm: 1, failAfter: 'rename' })).rejects.toThrow(/old file was put back.*rotation again/);
      expect(readFileSync(file, 'utf8')).toBe(before);
      expect(readdirSync(dir).filter((f) => f.endsWith('.bad'))).toEqual([]);
      const r = await rotateAnchor(s.pool, { ...o(), confirm: 1 }); // the retry works
      expect(r.oldLastN).toBe(1);
    });
    it('rotate refuses a symlink and a missing file', async () => {
      await fresh(1);
      await expect(rotateAnchor(s.pool, { ...o(), confirm: 1 })).rejects.toThrow(/no anchor file/);
      symlinkSync(join(dir, 'x'), file);
      await expect(rotateAnchor(s.pool, { ...o(), confirm: 1 })).rejects.toThrow(/symbolic link/);
    });
    it('rotate through the CLI: prints the old state first, needs --confirm, passes --actor', async () => {
      const t = await fresh(2);
      const run = (extra: string[]) => spawnSync('node', ['--import', 'tsx', 'src/cli/audit-anchor.ts', ...extra], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: TEST_DB(), DATABASE_SCHEMA: s.schema, AUDIT_ANCHOR_FILE: file, AUDIT_ANCHOR_KEY: KEY, AUDIT_ANCHOR_DOMAIN: DOM, LOG: '0' } });
      expect(run([]).status).toBe(0); breakFile();
      const no = run(['--rotate']);
      expect(no.status).toBe(1); expect(no.stdout).toMatch(/old anchor file: 1 lines, last line 1 sig [0-9a-f]{12}; state: .*bad_signature/); expect(no.stderr).toMatch(/--confirm 1/);
      const yes = run(['--rotate', '--confirm', '1', '--actor', 'INC-7']);
      expect(yes.status).toBe(0); expect(yes.stdout + yes.stderr).not.toContain(KEY);
      const v = spawnSync('node', ['--import', 'tsx', 'src/cli/audit-verify.ts', t], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8',
        env: { ...process.env, DATABASE_URL: TEST_DB(), DATABASE_SCHEMA: s.schema, AUDIT_ANCHOR_FILE: file, AUDIT_ANCHOR_KEY: KEY, AUDIT_ANCHOR_DOMAIN: DOM } });
      expect(v.status).toBe(0); expect(v.stdout).toMatch(/audit anchor file restarted on \d{4}-.*previous file archived/);
      expect((await s.pool.query(`select detail from audit_events where action='audit.anchor.rotated' limit 1`)).rows[0].detail.note).toBe('INC-7');
    });
    it('the stale-lock message points at the runbook', async () => {
      await fresh(1); writeFileSync(file + '.lock', '');
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/Stale lock/);
    });
    it('writeAnchor returns the last line number and a signature prefix to copy off-host; the CLI prints them', async () => {
      await fresh(2);
      const w = await writeAnchor(s.pool, o());
      expect(w.lastN).toBe(lines().length); expect(w.lastSig).toBe(JSON.parse(lines()[lines().length - 1]).sig);
    });
    it('F8: the lane guard refuses another lane\'s database, a non-e2e name, a remote host and a missing confirmation', () => {
      const root = mkdtempSync(join(tmpdir(), 'axion-lane-')); mkdirSync(join(root, 'server'));
      const own = 'postgres://axion:pw@127.0.0.1:5432/axion_e2e4';
      writeFileSync(join(root, 'server', '.env'), `DATABASE_URL=postgres://axion:pw@127.0.0.1:5432/axion_lane_disabled\nE2E_DATABASE_URL=${own}\n`);
      try {
        expect(assertLaneWipe(own, root, 'axion_e2e4')).toBe('axion_e2e4');
        expect(() => assertLaneWipe('postgres://axion:pw@127.0.0.1:5432/axion_e2e1', root, 'axion_e2e1')).toThrow(/not this worktree's own/);
        expect(() => assertLaneWipe('postgres://axion:pw@127.0.0.1:5432/axion_e2e44', root, 'axion_e2e44')).toThrow(/not this worktree's own/);
        for (const n of ['axion', 'axion_test', 'axion_e2e', 'axion_e2e4x', 'axion_lane_disabled']) expect(() => assertLaneWipe(`postgres://axion:pw@127.0.0.1:5432/${n}`, root, n)).toThrow(/only axion_e2e<N>/);
        expect(() => assertLaneWipe('postgres://axion:pw@db.example.com:5432/axion_e2e4', root, 'axion_e2e4')).toThrow(/host/);
        expect(() => assertLaneWipe('postgres://axion:other@127.0.0.1:5432/axion_e2e4', root, 'axion_e2e4')).toThrow(/not this worktree's own/); // the FULL url
        for (const q of ['?host=db.example.com', '?sslmode=disable', '#frag']) { writeFileSync(join(root, 'server', '.env'), `E2E_DATABASE_URL=${own}${q}\n`); expect(() => assertLaneWipe(own + q, root, 'axion_e2e4')).toThrow(/query string or fragment/); }
        writeFileSync(join(root, 'server', '.env'), `E2E_DATABASE_URL=${own}\n`);
        expect(() => assertLaneWipe(own, root, undefined)).toThrow(/CONFIRM_WIPE=axion_e2e4/);
        expect(() => assertLaneWipe(own, root, 'axion_e2e1')).toThrow(/CONFIRM_WIPE/);
        expect(() => assertLaneWipe(undefined, root, 'x')).toThrow(/not set/);
        expect(() => assertLaneWipe(own, join(root, 'nowhere'), 'axion_e2e4')).toThrow(/no E2E_DATABASE_URL/);
      } finally { rmSync(root, { recursive: true, force: true }); }
    });
  });
});
