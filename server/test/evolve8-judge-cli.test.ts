import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli, readsStdin } from '../src/cli/evolve-missions.ts';
import { seedStrategy, setPopulationMember, listPopulation } from '../src/evolve-loop/store.ts';
import { BENCH_PURPOSES } from '../../shared/contracts/src/evolve-loop.ts';

// Evolution step 8, task 3: the mission CLI's re-judge write and the new bench fields (in-process, as evolve7-population-cli.test.ts).
let t: TestApp;
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };

beforeEach(async () => { t = await makeTestApp({ staffingStepMs: 100_000 }); await withAdmin(t.app); await tx(t.pool, (c) => seedStrategy(c, TENANT, G)); });
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const BENCH = { benchBase: BASE, trainSolved: 7, trainTotal: 14, holdoutSolved: 4, holdoutTotal: 6, engineerSeconds: 900, runIds: ['rj-1'], runs: 3, meanSolved: 7, againstMean: 5 };
const candidate = async (text: string) => ok(await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: text, ideaGuidance: G.ideaGuidance, rationale: 'r' })).version as number;

/** v1 seed (retired), v2 active, v3 refused; v1 and v3 in the pool on BASE */
async function fixture() {
  const v2 = await candidate('Guidance v2.'), v3 = await candidate('Guidance v3.');
  ok(await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'train +3', bench: { ...BENCH, againstVersion: 1 } }));
  ok(await cli(['strategy-decide'], { version: v3, state: 'refused', reason: 'train +1 (one run)', bench: null }));
  for (const v of [1, v2, v3]) await tx(t.pool, (c) => setPopulationMember(c, TENANT, { benchBase: BASE, version: v, inPool: true, reason: 'joined' }));
  return { v2, v3 };
}
const body = (version: number, o: Record<string, unknown> = {}) => ({ version, benchBase: BASE, againstVersion: 2, outcome: 'active', reason: 'mean 7 over 3 runs; +2 over the active', bench: BENCH, ...o });

describe('bench purposes (step 8)', () => {
  it('bench-start takes repeat and rejudge', async () => {
    expect([...BENCH_PURPOSES]).toEqual(['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge', 'screen']);
    const start = (id: string, purpose: string) => cli(['bench-start'], { id, strategyVersion: 1, split: 'train', benchBase: BASE, purpose });
    ok(await start('r-repeat', 'repeat'));
    ok(await start('r-rejudge', 'rejudge'));
    expect((await start('r-x', 're-judge')).code).toBe(2);
    // not capped like manual runs, and counted under their own purpose
    for (const i of [1, 2, 3]) ok(await start(`r-repeat-${i}`, 'repeat'));
    expect(ok(await cli(['bench-count-today'], { purpose: 'repeat' }))).toEqual({ count: 4 });
    expect(ok(await cli(['bench-count-today'], { purpose: 'rejudge' }))).toEqual({ count: 1 });
    // a done repeat run is never the cached one
    ok(await cli(['bench-end'], { runId: 'r-repeat', state: 'done', solved: 1, total: 2, engineerSeconds: 30 }));
    expect(ok(await cli(['bench-cached'], { strategyVersion: 1, split: 'train', benchBase: BASE })).run).toBeNull();
    // bench-usage answers the base's rejudge seconds
    ok(await cli(['bench-end'], { runId: 'r-rejudge', state: 'stopped', solved: 0, total: 1, engineerSeconds: 40 }));
    expect(ok(await cli(['bench-usage'], { benchBase: BASE }))).toEqual({ weekSeconds: 70, oneOffSeconds: 0, rejudgeSeconds: 40 });
  });
});

describe('strategy-rejudge', () => {
  it('strategy-rejudge: strict schema (unknown key, outcome \'retired\', a 601-character reason → exit 2)', async () => {
    const { v3 } = await fixture();
    expect(readsStdin(['strategy-rejudge'])).toBe(true);
    const bad: Record<string, unknown>[] = [
      { extra: 1 }, { outcome: 'retired' }, { reason: 'x'.repeat(601) }, { reason: '' }, { reason: 'a\u0000b' }, { bench: null }, { bench: { ...BENCH, extra: 1 } },
      { bench: { ...BENCH, runs: 4 } }, { againstVersion: undefined }, { againstVersion: 0 }, { benchBase: 'abc' }, { version: 0 }, { outcome: undefined },
    ];
    for (const patch of bad) {
      const r = await cli(['strategy-rejudge'], body(v3, patch));
      expect(r.code, JSON.stringify(patch).slice(0, 80)).toBe(2);
      expect(r.out.error).toBe('bad_input');
    }
    expect((await runCli(['strategy-rejudge'], { pool: t.pool })).code).toBe(2);
    expect((await cli(['strategy-rejudge'], 'not json')).code).toBe(2);
    expect((await listPopulation(t.pool, TENANT, BASE)).every((m) => m.rejudgedAt === null)).toBe(true);
    // 600 characters is the edge, accepted
    expect(await cli(['strategy-rejudge'], body(v3, { outcome: 'refused', reason: 'x'.repeat(600) }))).toEqual({ code: 0, out: { ok: true, version: v3, outcome: 'refused', retired: null } });
    expect((await listPopulation(t.pool, TENANT, BASE)).find((m) => m.version === v3)!.rejudgeReason).toBe('x'.repeat(600));
  });

  it('strategy-rejudge promotes, and refusals are exit 1 with the reason', async () => {
    const { v2, v3 } = await fixture();
    expect(await cli(['strategy-rejudge'], body(v2))).toMatchObject({ code: 1, out: { error: 'not_rejudgeable', reason: expect.any(String) } });
    expect(await cli(['strategy-rejudge'], body(99))).toMatchObject({ code: 1, out: { error: 'no_such_strategy' } });
    expect(await cli(['strategy-rejudge'], body(v3, { againstVersion: 1 }))).toMatchObject({ code: 1, out: { error: 'active_changed' } });
    expect(await cli(['strategy-rejudge'], body(v3))).toEqual({ code: 0, out: { ok: true, version: v3, outcome: 'active', retired: v2 } });
    expect(await cli(['strategy-rejudge'], body(v3, { outcome: 'refused' }))).toMatchObject({ code: 1, out: { error: 'already_rejudged' } });
    expect((await t.pool.query('select version, state from evolve_strategies order by version')).rows.map((r) => `v${r.version}:${r.state}`)).toEqual(['v1:retired', 'v2:retired', 'v3:active']);
    // refusals are not audited
    expect((await t.pool.query(`select count(*)::int as n from audit_events where action = 'evolve.strategy.rejudge'`)).rows[0].n).toBe(1);
  });

  it('strategy-rejudge audits the previous state and decision reason', async () => {
    const { v2, v3 } = await fixture();
    ok(await cli(['strategy-rejudge'], body(v3)));
    ok(await cli(['strategy-rejudge'], body(1, { outcome: 'refused', againstVersion: v3, reason: 'mean 5 over 3 runs: not above the active' })));
    const rows = (await t.pool.query(`select actor, subject, detail from audit_events where action = 'evolve.strategy.rejudge' order by seq`)).rows;
    expect(rows).toEqual([
      { actor: 'axion-evolve', subject: `strategy-v${v3}`, detail: { outcome: 'active', retired: v2, previousState: 'refused', previousReason: 'train +1 (one run)', bench: BENCH } },
      { actor: 'axion-evolve', subject: 'strategy-v1', detail: { outcome: 'refused', retired: null, previousState: 'retired', previousReason: 'seed', bench: BENCH } },
    ]);
    // the strategy row's reason is the re-judge's now; the audit kept the old one
    expect((await t.pool.query('select decision_reason from evolve_strategies where version = $1', [v3])).rows[0].decision_reason).toBe('mean 7 over 3 runs; +2 over the active');
  });
});

describe('the new bench and population fields', () => {
  it('strategy-decide takes runs, meanSolved and againstMean; runs 4 is exit 2', async () => {
    const v2 = await candidate('Guidance v2.');
    const decide = (bench: Record<string, unknown>) => cli(['strategy-decide'], { version: v2, state: 'refused', reason: 'no', bench });
    for (const bad of [{ runs: 4 }, { runs: 0 }, { runs: 1.5 }, { meanSolved: -1 }, { meanSolved: 100_001 }, { againstMean: -0.5 }, { againstMean: 100_001 }]) {
      expect((await decide({ ...BENCH, ...bad })).code, JSON.stringify(bad)).toBe(2);
    }
    ok(await decide({ ...BENCH, runs: 1, meanSolved: 19 / 3, againstMean: 5.5 }));
    expect((await t.pool.query('select bench from evolve_strategies where version = $1', [v2])).rows[0].bench).toMatchObject({ runs: 1, meanSolved: 19 / 3, againstMean: 5.5 });
    // all three stay optional (a step 7 body still decides)
    const v3 = await candidate('Guidance v3.');
    const { runs: _r, meanSolved: _m, againstMean: _a, ...step7 } = BENCH;
    ok(await cli(['strategy-decide'], { version: v3, state: 'refused', reason: 'no', bench: step7 }));
  });

  it('population-set takes runs and meanSolved', async () => {
    const set = (o: Record<string, unknown>) => cli(['population-set'], { benchBase: BASE, version: 1, inPool: true, reason: 'joined', ...o });
    expect(await set({ trainSolved: 7, trainTotal: 14, runs: 3, meanSolved: 22 / 3 })).toEqual({ code: 0, out: { ok: true } });
    expect((await cli(['population-list'], { benchBase: BASE })).out.members).toMatchObject([{ version: 1, runs: 3, meanSolved: 22 / 3, rejudgedAt: null, rejudgeReason: null }]);
    ok(await set({ runs: 1000, meanSolved: 0 }));
    ok(await set({ meanSolved: 14, trainTotal: 14 }));
    for (const bad of [{ runs: 0 }, { runs: 1001 }, { runs: 2.5 }, { meanSolved: -1 }, { meanSolved: 100_001 }, { meanSolved: 14.5, trainTotal: 14 }, { rejudgedAt: new Date().toISOString() }, { rejudgeReason: 'x' }]) {
      const r = await set(bad);
      expect(r.code, JSON.stringify(bad)).toBe(2);
      expect(r.out.error).toBe('bad_input');
    }
    expect((await listPopulation(t.pool, TENANT, BASE))[0]).toMatchObject({ runs: 1000, meanSolved: 14 });
  });

  it('config reports population: true and sequential: true', async () => {
    const c = ok(await cli(['config']));
    expect(c.population).toBe(true);
    expect(c.sequential).toBe(true);
    expect(Object.keys(c).sort()).toEqual(['population', 'queuedIdeas', 'revertRequests', 'screening', 'sequential', 'settings', 'steps']);
  });
});
