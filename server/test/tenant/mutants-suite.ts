// Seeded-leak mutants (c81), run in MUTANT_SHARDS files (mutants-1.test.ts … mutants-4.test.ts) so the suite's slowest file is
// about 30 s instead of 2 min (fast deploy, 2026-12-01). Each shard file mocks ../../src/agents/seed.ts itself (vi.mock is hoisted
// per test file) and calls mutantSuite(k); mutants-shards.test.ts checks that every shard file exists.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildWorld, seedTenant, type World } from './fixture.ts';
import { attachSeams, SEAMS, sharedCache } from './seam.ts';
import { swapTenant } from './swap.ts';
import { forgedScope } from './forged.ts';
import { detect, DetectorInvalid, type Violation } from './isolation.ts';
import { foreignWrites } from './writes.ts';
import { MUTANTS } from './mutants.ts';

/** how many files the mutants are split into; shard k (1-based) runs MUTANTS[i] with i % MUTANT_SHARDS === k - 1 */
export const MUTANT_SHARDS = 4;

export function mutantSuite(shard: number) {
  if (!Number.isInteger(shard) || shard < 1 || shard > MUTANT_SHARDS) throw new Error(`mutantSuite: shard must be 1..${MUTANT_SHARDS}, got ${shard}`);
  const mine = MUTANTS.filter((_, i) => i % MUTANT_SHARDS === shard - 1);
  let w: World;
  // a fresh pair of tenants per mutant: a mutant that lets a write through must not damage the next one
  beforeEach(async () => { w = await buildWorld({ configureA: attachSeams, configureB: attachSeams }); await seedTenant(w, w.A); await seedTenant(w, w.B); }, 120000);
  afterEach(async () => { await w?.close(); });

  const results: { id: string; kind: string; killed: boolean; byIntended: boolean; applied: number; first: string; n: number }[] = [];
  describe('seeded-leak mutants', () => {
    let round = 100;
    for (const m of mine) {
      it(`${m.id} ${m.kind}: ${m.what}`, async () => {
        const faulty = (m.on === 'A' ? w.A : w.B), view = m.viewer === 'A' ? w.A : w.B, other = view === w.A ? w.B : w.A;
        const seam = SEAMS.get(faulty.app)!;
        seam.applied = 0; sharedCache.clear();
        const arm = () => { if (m.sql) seam.fn = m.sql; if (m.make) seam.fn = m.make(w); if (m.header) seam.fromHeader = true; if (m.cache) { SEAMS.get(w.A.app)!.cacheOn = true; SEAMS.get(w.B.app)!.cacheOn = true; } };
        let violations: Violation[] = []; let thrown = '';
        try {
          // a fault that writes one row is only visible if the row did not exist before the check starts, so a `make` mutant is run by the targeted relations alone
          if (!m.make) violations = (await detect(w, view, other, ++round, { arm })).violations;
          if (m.expect.test('WRITE')) violations.push(...(await foreignWrites(w, view, other, arm)).violations);
          if (m.expect.test('MR4')) violations.push(...(await forgedScope(w, view, other, arm)).violations);
          if (m.expect.test('MR2')) violations.push(...(await swapTenant(w, view, other, arm)).violations);
        } catch (e) { if (e instanceof DetectorInvalid) throw e; thrown = (e as Error).message.slice(0, 160); }
        finally { seam.fn = null; seam.fromHeader = false; for (const t of [w.A, w.B]) SEAMS.get(t.app)!.cacheOn = false; sharedCache.clear(); }
        const applied = seam.applied;
        const hits = violations.map((v) => `${v.relation} ${v.where}`);
        const byIntended = hits.some((h) => m.expect.test(h));
        const killed = violations.length > 0 || thrown !== '';
        results.push({ id: m.id, kind: m.kind, killed, byIntended, applied: m.cache ? -1 : applied, first: hits[0] ?? thrown, n: violations.length });
        expect(m.cache || applied > 0, `${m.id}: the fault was never applied, so a "kill" would mean nothing`).toBe(true);
        expect(killed, `${m.id} SURVIVED: no relation noticed the seeded leak (applied ${applied} times)`).toBe(true);
        expect(byIntended, `${m.id} was caught, but not by the intended check (${m.expect}); first: ${hits.slice(0, 3).join(' | ') || thrown}`).toBe(true);
      }, 180000);
    }
    it(`kill rate (shard ${shard} of ${MUTANT_SHARDS})`, () => {
      const k = results.filter((r) => r.killed).length;
      console.log(`MUTANTS shard ${shard}/${MUTANT_SHARDS} ` + JSON.stringify(results, null, 1) + `\nKILLED ${k}/${mine.length}`);
      expect(mine.length).toBeGreaterThan(0);
      expect(k).toBe(mine.length);
    });
  });
}
