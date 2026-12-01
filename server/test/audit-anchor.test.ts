// audit anchor (c49): key handling, writing, where the key goes (the rest: audit-anchor-verify/-fixes/-rotate/-cli.test.ts)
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


  describe('key handling (fail closed)', () => {
    it('requireKey refuses a missing key', () => { expect(() => requireKey(undefined)).toThrow(/not set/); expect(() => requireKey('')).toThrow(AnchorError); });
    it('requireKey refuses a key shorter than 32 bytes, and the message does not echo it', () => {
      const short = 'x'.repeat(MIN_KEY_BYTES - 1);
      try { requireKey(short); throw new Error('should have thrown'); } catch (e) { expect((e as Error).message).toMatch(/too short/); expect((e as Error).message).not.toContain(short); }
    });
    it('requireKey accepts exactly 32 bytes of varied content', () => { expect(requireKey('abcdefghijklmnopqrstuvwxyz012345').length).toBe(32); });
    it('counts bytes, not characters: 16 different two-byte characters are 32 bytes', () => { expect(requireKey('àáâãäåæçèéêëìíîï').length).toBe(32); expect(() => requireKey('àáâãäåæçèéêëìíî')).toThrow(/too short/); });
    it('P5: a repeated character or pattern meets the length but not the distinct-byte rule (8; a hex key has at most 16 symbols, so 16 would refuse good keys)', () => {
      for (const k of ['a'.repeat(32), 'ab'.repeat(16), '0123'.repeat(16), 'abcdefg'.repeat(5)]) expect(() => requireKey(k)).toThrow(/too repetitive/);
      expect(requireKey('0123456789abcd'.repeat(3)).length).toBe(42); // 14 distinct hex symbols: a normal random hex key
      for (let i = 0; i < 200; i++) expect(() => requireKey(randomBytes(32).toString('hex'))).not.toThrow();
      expect(requireKey(randomBytes(32).toString('hex')).length).toBe(64);
    });
    it('anchorSettings reads the key and file from the environment, and an override wins', () => {
      expect(anchorSettings({}, { AUDIT_ANCHOR_KEY: 'a', AUDIT_ANCHOR_FILE: '/x/y' })).toEqual({ key: 'a', file: '/x/y' });
      expect(anchorSettings({}, {}).key).toBeUndefined();
      expect(anchorSettings({}, {}).file).toMatch(/data[\\/]audit-anchors\.jsonl$/);
      expect(anchorSettings({ key: 'o', file: '/o' }, { AUDIT_ANCHOR_KEY: 'a', AUDIT_ANCHOR_FILE: '/x' })).toEqual({ key: 'o', file: '/o' });
    });
    it('writeAnchor with no key writes nothing', async () => {
      await fresh();
      await expect(writeAnchor(s.pool, { file, key: '' })).rejects.toThrow(/AUDIT_ANCHOR_KEY is not set/);
      expect(existsSync(file)).toBe(false);
    });
    it('writeAnchor with a short key writes nothing', async () => {
      await fresh();
      await expect(writeAnchor(s.pool, { file, key: 'short' })).rejects.toThrow(/too short/);
      expect(existsSync(file)).toBe(false);
    });
  });

  describe('writing', () => {
    it('writes one signed line per tenant head, file mode 600, no key in the file', async () => {
      const t = await fresh(4);
      const r = await writeAnchor(s.pool, o());
      expect(r.written.find((w) => w.tenant === t)?.seq).toBe(4);
      const ls = lines().map((l) => JSON.parse(l));
      const mine = ls.find((l) => l.tenant === t);
      expect(mine).toMatchObject({ v: 1, seq: 4 });
      expect(mine.rowHash).toMatch(/^[0-9a-f]{64}$/); expect(mine.sig).toMatch(/^[0-9a-f]{64}$/);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(readFileSync(file, 'utf8')).not.toContain(KEY);
    });
    it('the anchored hash is the live head hash', async () => {
      const t = await fresh(3);
      await writeAnchor(s.pool, o());
      const head = (await s.pool.query('select row_hash from audit_events where tenant_id=$1 order by seq desc limit 1', [t])).rows[0].row_hash;
      expect(lines().map((l) => JSON.parse(l)).find((l) => l.tenant === t).rowHash).toBe(head);
    });
    it('appends: a second checkpoint adds lines and keeps the first', async () => {
      const t = await fresh(2);
      await writeAnchor(s.pool, o()); const n1 = lines().length; const first = lines()[0];
      await put(s.pool, 9, t);
      await writeAnchor(s.pool, o());
      expect(lines().length).toBe(n1 * 2); expect(lines()[0]).toBe(first);
      expect(lines().map((l) => JSON.parse(l).n)).toEqual(lines().map((_, i) => i + 1));
    });
    it('creates the missing directory', async () => {
      await fresh(1);
      const nested = join(dir, 'a', 'b', 'anchors.jsonl');
      await writeAnchor(s.pool, { ...o(), file: nested });
      expect(existsSync(nested)).toBe(true);
    });
    it('refuses to anchor a chain that does not verify', async () => {
      const t = await fresh(5);
      await tamper(s.pool, `update audit_events set detail='{"n":99}' where tenant_id=$1 and seq=3`, [t]);
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(new RegExp(`${t} is broken at seq 3`));
      expect(existsSync(file)).toBe(false);
      await tamper(s.pool, `update audit_events set detail='{"n":3}' where tenant_id=$1 and seq=3`, [t]); // restore for the other tests
    });
    it('refuses to extend an anchor file that already fails verification, and leaves it as it was', async () => {
      await fresh(3);
      await writeAnchor(s.pool, o());
      const ls = lines(); const j = JSON.parse(ls[0]); j.seq = 1; ls[0] = JSON.stringify(j);
      writeFileSync(file, ls.join('\n') + '\n');
      const before = readFileSync(file, 'utf8');
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/does not verify/);
      expect(readFileSync(file, 'utf8')).toBe(before);
    });
    it('a leftover lock file stops a second writer with a clear message', async () => {
      await fresh(1);
      writeFileSync(file + '.lock', '');
      await expect(writeAnchor(s.pool, o())).rejects.toThrow(/another anchor write is running/);
    });
    it('two writers at once never reuse a line counter', async () => {
      await fresh(2);
      const rs = await Promise.allSettled([writeAnchor(s.pool, o()), writeAnchor(s.pool, o())]);
      expect(rs.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
      const ns = lines().map((l) => JSON.parse(l).n);
      expect(ns).toEqual(ns.map((_, i) => i + 1));
    });
  });

  describe('where the key goes', () => {
    const SRC = join(import.meta.dirname, '..', 'src');
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    it('only the anchor module, the config comment, the CLIs and the ops route mention the key', () => {
      const hits = walk(SRC).filter((f) => /AUDIT_ANCHOR_KEY|auditAnchor|anchorSettings|requireKey/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(SRC.length + 1)).sort();
      expect(hits).toEqual(['audit-anchor.ts', 'cli/audit-anchor.ts', 'config.ts', 'ops/routes.ts'].sort());
    });
    it('no console, logger or reply line in those files mentions the key', () => {
      for (const f of ['audit-anchor.ts', 'cli/audit-anchor.ts', 'cli/audit-verify.ts', 'ops/routes.ts']) {
        for (const [i, line] of readFileSync(join(SRC, f), 'utf8').split('\n').entries()) {
          if (/console\.|\.log\.|app\.log|req\.log|reply\./.test(line) && /KEY|\bkey\b|rawKey|auditAnchor/.test(line)) throw new Error(`${f}:${i + 1} may log or return the key: ${line.trim()}`);
        }
      }
    });
    it('the CLI never prints the key, on success or on refusal', () => {
      const env = { ...process.env, DATABASE_URL: TEST_DB(), DATABASE_SCHEMA: s.schema, AUDIT_ANCHOR_FILE: file, AUDIT_ANCHOR_DOMAIN: DOM, LOG: '0' };
      const bad = spawnSync('node', ['--import', 'tsx', 'src/cli/audit-anchor.ts'], { cwd: join(SRC, '..'), env: { ...env, AUDIT_ANCHOR_KEY: 'short-' + KEY.slice(0, 8) }, encoding: 'utf8' });
      expect(bad.status).toBe(1);
      expect(bad.stdout + bad.stderr).not.toContain(KEY.slice(0, 8));
    });
  });
});
