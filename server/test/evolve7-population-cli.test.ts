import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli, readsStdin } from '../src/cli/evolve-missions.ts';
import { seedStrategy } from '../src/evolve-loop/store.ts';
import { BENCH_PURPOSES, BENCH_RUN_STATES } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 7, task 2: the mission CLI's population commands (in-process, as evolve4-cli.test.ts).
let t: TestApp;
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };

beforeEach(async () => { t = await makeTestApp({ staffingStepMs: 100_000 }); await withAdmin(t.app); await tx(t.pool, (c) => seedStrategy(c, TENANT, G)); });
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };

const W = [{ version: 1, fitness: 0.5, novelty: 0.3, weight: 1 }];
/** every population command with a valid body, the keys it may take, and bodies that must be exit 2 */
const VALID: Record<string, Record<string, unknown>> = {
  'bench-results': { strategyVersion: 1, benchBase: BASE, split: 'train' },
  'bench-usage': { benchBase: BASE },
  'population-list': { benchBase: BASE },
  'population-set': { benchBase: BASE, version: 1, inPool: true, reason: 'seeded', fitness: 0.5, novelty: 0.5, trainSolved: 1, trainTotal: 2, engineerSeconds: 10 },
  'selection-record': { id: 'sel-1', benchBase: BASE, cycleId: 'c-1', seed: 'c-1', weights: W, chosenVersion: 1, neighbours: [1] },
  'bench-margin': { benchBase: BASE, raiseTo: 3, flips: 1 },
};
const BAD: [string, Record<string, unknown>][] = [
  ['bench-results', { split: 'holdout' }], ['bench-results', { strategyVersion: 0 }], ['bench-results', { benchBase: 'abc' }], ['bench-results', { split: undefined }],
  ['bench-usage', { benchBase: 'ABC' }], ['bench-usage', { benchBase: undefined }],
  ['population-list', { benchBase: undefined }],
  ['population-set', { reason: 'x'.repeat(301) }], ['population-set', { reason: undefined }], ['population-set', { inPool: 'yes' }], ['population-set', { version: 0 }],
  ['population-set', { fitness: 1.5 }], ['population-set', { fitness: -0.1 }], ['population-set', { novelty: 2 }], ['population-set', { trainSolved: -1 }], ['population-set', { trainTotal: 1.5 }],
  ['population-set', { engineerSeconds: -1 }], ['population-set', { trainSolved: 3, trainTotal: 2 }], ['population-set', { reason: 'a\u0000b' }],
  ['selection-record', { id: 'bad id' }], ['selection-record', { weights: [...W, ...W, ...W, ...W, ...W, ...W] }], ['selection-record', { weights: [{ version: 1, fitness: 2, novelty: 0, weight: 1 }] }],
  ['selection-record', { weights: [{ version: 1, fitness: 0.5, novelty: 0, weight: 1, extra: 1 }] }], ['selection-record', { neighbours: [1, 2, 3] }], ['selection-record', { neighbours: [0] }],
  ['selection-record', { chosenVersion: 0 }], ['selection-record', { cycleId: '' }], ['selection-record', { seed: 5 }],
  ['bench-margin', { raiseTo: 1 }], ['bench-margin', { raiseTo: 5 }], ['bench-margin', { flips: -1 }], ['bench-margin', { flips: 1.5 }], ['bench-margin', { benchBase: undefined }],
];

describe('the population commands take strict JSON on stdin', () => {
  for (const [cmd, body] of Object.entries(VALID)) {
    it(`${cmd}: a valid body is accepted; an unknown key is exit 2; no stdin is exit 2; ${cmd} reads stdin`, async () => {
      expect(readsStdin([cmd]), cmd).toBe(true);
      expect((await cli([cmd], body)).code, JSON.stringify(await cli([cmd], body))).toBe(0);
      const r = await cli([cmd], { ...body, extra: 1 });
      expect(r.code).toBe(2);
      expect(r.out.error).toBe('bad_input');
      expect((await runCli([cmd], { pool: t.pool })).code).toBe(2);
      expect((await cli([cmd], 'not json')).code).toBe(2);
      expect((await cli([cmd], [body])).code).toBe(2);
    });
  }
  for (const [cmd, patch] of BAD) {
    it(`${cmd} refuses ${JSON.stringify(patch).slice(0, 80)} (exit 2), and writes nothing`, async () => {
      const r = await cli([cmd], { ...VALID[cmd], ...patch });
      expect(r.code, JSON.stringify(r.out)).toBe(2);
      expect(r.out.error).toBe('bad_input');
      expect((await t.pool.query('select (select count(*) from evolve_population) + (select count(*) from evolve_selections) + (select count(*) from evolve_bench_margins) as n')).rows[0].n).toBe('0');
    });
  }
  it('the ranges at their edges are accepted', async () => {
    ok(await cli(['population-set'], { ...VALID['population-set'], fitness: 0, novelty: 1, trainSolved: 2, trainTotal: 2, reason: 'x'.repeat(300) }));
    ok(await cli(['selection-record'], { ...VALID['selection-record'], weights: [...W, ...W, ...W, ...W, ...W], neighbours: [1, 1], chosenVersion: 1 }));
    ok(await cli(['selection-record'], { ...VALID['selection-record'], id: 'sel-2', weights: [], neighbours: [] }));
    ok(await cli(['bench-margin'], { benchBase: BASE, raiseTo: 4, flips: 0 }));
  });
});

describe('strategy-decide and the bench commands (step 7)', () => {
  it('bench-start takes the purposes aa and seed; bench-end takes raced-out; nothing else', async () => {
    expect([...BENCH_PURPOSES]).toEqual(['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge', 'screen']); // step 8 added repeat and rejudge, step 13 screen
    expect([...BENCH_RUN_STATES]).toEqual(['running', 'done', 'stopped', 'error', 'raced-out']);
    const start = (id: string, purpose: string) => cli(['bench-start'], { id, strategyVersion: 1, split: 'train', benchBase: BASE, purpose });
    ok(await start('r-aa', 'aa')); ok(await start('r-seed', 'seed')); ok(await start('r-cycle', 'cycle'));
    expect((await start('r-x', 'other')).code).toBe(2);
    expect(ok(await cli(['bench-end'], { runId: 'r-cycle', state: 'raced-out', solved: 1, total: 4, engineerSeconds: 30 }))).toEqual({ ok: true });
    expect((await cli(['bench-end'], { runId: 'r-aa', state: 'running', solved: 1, total: 4, engineerSeconds: 30 })).code).toBe(2);
    expect((await t.pool.query('select id, state, purpose from evolve_bench_runs order by id')).rows).toEqual([
      { id: 'r-aa', state: 'running', purpose: 'aa' }, { id: 'r-cycle', state: 'raced-out', purpose: 'cycle' }, { id: 'r-seed', state: 'running', purpose: 'seed' }]);
    // aa and seed runs are not capped like manual ones, and count under their own purpose
    for (const i of [1, 2, 3]) ok(await start(`r-aa-${i}`, 'aa'));
    expect(ok(await cli(['bench-count-today'], { purpose: 'aa' }))).toEqual({ count: 4 });
    // bench-cached is unchanged: done runs only
    expect(ok(await cli(['bench-cached'], { strategyVersion: 1, split: 'train', benchBase: BASE })).run).toBeNull();
  });

  it('strategy-decide: againstVersion is required to promote, optional to refuse; the bench schema stays strict', async () => {
    const v2 = ok(await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'x', ideaGuidance: G.ideaGuidance, rationale: '' })).version;
    const bench = { benchBase: BASE, trainSolved: 5, trainTotal: 8, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 10, runIds: ['r-1'] };
    expect((await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'better', bench })).code).toBe(2); // no againstVersion
    expect((await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'better', bench: null })).code).toBe(2);
    expect((await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'better', bench: { ...bench, againstVersion: 0 } })).code).toBe(2);
    expect((await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'better', bench: { ...bench, againstVersion: 1, extra: 1 } })).code).toBe(2);
    expect(ok(await cli(['strategy-decide'], { version: v2, state: 'refused', reason: 'no', bench }))).toMatchObject({ state: 'refused' });
    const v3 = ok(await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'y', ideaGuidance: G.ideaGuidance, rationale: '' })).version;
    expect(ok(await cli(['strategy-decide'], { version: v3, state: 'active', reason: 'better', bench: { ...bench, againstVersion: 1 } }))).toEqual({ ok: true, version: v3, state: 'active', retired: 1 });
  });
});

describe('config', () => {
  it('config reports population: true', async () => {
    expect(ok(await cli(['config'])).population).toBe(true);
    const c = ok(await cli(['config']));
    expect(Object.keys(c).sort()).toEqual(['population', 'queuedIdeas', 'revertRequests', 'screening', 'sequential', 'settings', 'steps']); // step 8 added sequential: true, step 13 screening: true, step 15 steps: true
  });
});
