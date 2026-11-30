import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { MUTANTS } from './mutants.ts';
import { VIS_MUTANTS } from './vis-mutants.ts';
import { MUTANT_SHARDS } from './mutants-suite.ts';
import { VIS_MUTANT_SHARDS } from './vis-mutants-suite.ts';

// fast deploy (2026-12-01): the two mutant suites run in shard files; a shard file that goes missing, or calls the wrong shard,
// would silently drop mutants, so every shard 1..N has exactly one file that calls exactly it, and every mutant is in one shard
describe('mutant shards', () => {
  const dir = new URL('.', import.meta.url).pathname;
  const files = readdirSync(dir);
  for (const [prefix, fn, n, all] of [['mutants', 'mutantSuite', MUTANT_SHARDS, MUTANTS], ['vis-mutants', 'visMutantSuite', VIS_MUTANT_SHARDS, VIS_MUTANTS]] as const) {
    it(`${prefix}: one file per shard 1..${n}, each calling its own shard`, () => {
      const re = new RegExp(`^${prefix}-(\\d+)\\.test\\.ts$`);
      const shards = files.map((f) => re.exec(f)).filter((m) => m !== null).map((m) => Number(m![1])).sort((a, b) => a - b);
      expect(shards).toEqual(Array.from({ length: n }, (_, i) => i + 1));
      for (const k of shards) {
        const calls = [...readFileSync(`${dir}${prefix}-${k}.test.ts`, 'utf8').matchAll(new RegExp(`\\b${fn}\\((\\d+)\\)`, 'g'))].map((m) => Number(m[1]));
        expect(calls, `${prefix}-${k}.test.ts`).toEqual([k]);
      }
      expect(files).not.toContain(`${prefix}.test.ts`);
    });
    it(`${prefix}: every mutant falls in exactly one shard, and no shard is empty`, () => {
      const counts = Array.from({ length: n }, (_, k) => all.filter((_, i) => i % n === k).length);
      expect(counts.reduce((a, b) => a + b, 0)).toBe(all.length);
      expect(counts.every((c) => c > 0)).toBe(true);
    });
  }
});
