import { describe, it, expect, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli } from '../src/cli/evolve-missions.ts';
import { seedStrategy, insertCandidate, decideStrategy, setPopulationMember, raiseMargin, recordSelection } from '../src/evolve-loop/store.ts';
import { populationBody } from './contracts/validators.ts';

// Evolution step 7, task 2: GET /evolve/population.
let t: TestApp;
afterEach(async () => { await t?.close(); t = undefined as never; });
const TENANT = 't-1';
const BASE = 'a'.repeat(40), OLD = 'b'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const errors = (body: unknown) => { const e: string[] = []; populationBody(body, '$', e); return e; };
const cli = (argv: string[], stdin?: unknown) => runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : JSON.stringify(stdin)) });

async function setup() {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  const A = await withAdmin(t.app);
  const mina = await A.member('Mina');
  return { A, mina: mina.b };
}
async function fixture() {
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
  const cand = async (parent: number, text: string) => (await tx(t.pool, (c) => insertCandidate(c, TENANT, { parentVersion: parent, engineerGuidance: text, ideaGuidance: G.ideaGuidance, rationale: 'r', proposedBy: 'gm' })))!;
  const v2 = await cand(1, 'v2'), v3 = await cand(1, 'v3'), v4 = await cand(v2, 'v4');
  await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v2, state: 'active', reason: 'better', bench: null, againstVersion: 1, now: Date.now() }));
  await tx(t.pool, (c) => decideStrategy(c, TENANT, { version: v3, state: 'refused', reason: 'worse', bench: null, now: Date.now() }));
  // bench runs: an old base, then the newest run on BASE
  await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, purpose, started_at, ended_at) values
    ($1, 'r-old', 1, 'train', $2, 'done', 1, 2, 'cycle', now() - interval '3 days', now() - interval '3 days'),
    ($1, 'r-new', 2, 'train', $3, 'raced-out', 1, 4, 'cycle', now() - interval '1 hour', now() - interval '1 hour')`, [TENANT, OLD, BASE]);
  await tx(t.pool, async (c) => {
    await setPopulationMember(c, TENANT, { benchBase: BASE, version: 1, inPool: true, reason: 'seed', fitness: 0.5, novelty: 0.8, trainSolved: 5, trainTotal: 10, engineerSeconds: 900 });
    await setPopulationMember(c, TENANT, { benchBase: BASE, version: v2, inPool: true, reason: 'active', fitness: 0.7, novelty: 0.2, trainSolved: 7, trainTotal: 10, engineerSeconds: 800 });
    await setPopulationMember(c, TENANT, { benchBase: OLD, version: 1, inPool: true, reason: 'old base', fitness: 0.1 });
    await raiseMargin(c, TENANT, BASE, { raiseTo: 3, flips: 3 });
    await raiseMargin(c, TENANT, OLD, { raiseTo: 2, flips: 0 });
    for (let i = 0; i < 12; i++) await recordSelection(c, TENANT, { id: `sel-${i}`, benchBase: BASE, cycleId: `cyc-${i}`, seed: `cyc-${i}`, weights: [{ version: 1, fitness: 0.5, novelty: 0.8, weight: 0.4 }, { version: v2, fitness: 0.7, novelty: 0.2, weight: 0.6 }], chosenVersion: v2, neighbours: [1] });
  });
  await t.pool.query(`update evolve_selections set at = now() - make_interval(mins => 100 - (regexp_replace(id, '\\D', '', 'g'))::int)`);
  return { v2, v3, v4 };
}

describe('GET /evolve/population', () => {
  it('is admin-only: a member gets 403', async () => {
    const { mina } = await setup();
    await fixture();
    const r = await mina.req('GET', '/evolve/population');
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('FORBIDDEN');
  });

  it('answers empty before anything ran', async () => {
    const { A } = await setup();
    const r = await A.admin.req('GET', '/evolve/population');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ benchBase: null, margin: null, flips: 0, members: [], lineage: [], selections: [], live: [] });
    expect(errors(r.body)).toEqual([]);
  });

  it('returns the shape with fixture rows: the newest bench run\'s base, its margin, members, lineage, last ten draws, live counts', async () => {
    const { A } = await setup();
    const { v2, v3, v4 } = await fixture();
    // live counts: two changes built with v2 (one kept), one with v1 (reverted)
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(((await cli(['file', '--owner', 'Luca', '--text', `Change ${i}.`])).out as { id: string }).id);
    const at = new Date().toISOString();
    const verdicts = ['kept', 'skipped', 'reverted'];
    for (let i = 0; i < 3; i++) {
      await t.pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb) where id = $1`, [ids[i], JSON.stringify({ state: 'live', attempt: 1, updatedAt: at, commit: String(i + 1).repeat(40), outcome: { verdict: verdicts[i], reason: 'r', at } })]);
      await t.pool.query(`insert into evolve_changes (tenant_id, commit, outcome_at, outcome, mission_id, strategy_version) values ($1, $2, now(), 'live', $3, $4)`, [TENANT, String(i + 1).repeat(40), ids[i], i === 2 ? 1 : v2]);
    }
    const r = await A.admin.req('GET', '/evolve/population');
    expect(r.status).toBe(200);
    expect(errors(r.body)).toEqual([]);
    expect(r.body.benchBase).toBe(BASE);
    expect(r.body.margin).toBe(3);
    expect(r.body.flips).toBe(3);
    expect(r.body.members).toHaveLength(2); // only the base of the newest run
    expect(r.body.members[0]).toMatchObject({ version: 1, inPool: true, fitness: 0.5, novelty: 0.8, trainSolved: 5, trainTotal: 10, engineerSeconds: 900, leftAt: null, leftReason: null });
    expect(r.body.members[1]).toMatchObject({ version: v2, fitness: 0.7 });
    expect(r.body.lineage).toEqual([{ version: 1, parent: null, state: 'retired' }, { version: v2, parent: 1, state: 'active' }, { version: v3, parent: 1, state: 'refused' }, { version: v4, parent: v2, state: 'candidate' }]);
    expect(r.body.selections).toHaveLength(10);
    expect(r.body.selections[0]).toMatchObject({ id: 'sel-11', benchBase: BASE, cycleId: 'cyc-11', seed: 'cyc-11', chosenVersion: v2, neighbours: [1] });
    expect(r.body.selections[0].weights).toEqual([{ version: 1, fitness: 0.5, novelty: 0.8, weight: 0.4 }, { version: v2, fitness: 0.7, novelty: 0.2, weight: 0.6 }]);
    expect(r.body.selections[9].id).toBe('sel-2');
    expect(r.body.live).toEqual([{ version: 1, built: 1, kept: 0, reverted: 1 }, { version: v2, built: 2, kept: 1, reverted: 0 }]);
    // no per-task data or descriptor anywhere in the answer (anti-gaming)
    expect(Object.keys(r.body).sort()).toEqual(['benchBase', 'flips', 'lineage', 'live', 'margin', 'members', 'selections']);
  });

  it('a base without a margin row answers margin null and flips 0; the route is read only', async () => {
    const { A } = await setup();
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    await t.pool.query(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, purpose) values ($1, 'r-1', 1, 'train', $2, 'running', 'aa')`, [TENANT, BASE]);
    const r = await A.admin.req('GET', '/evolve/population');
    expect(r.body).toMatchObject({ benchBase: BASE, margin: null, flips: 0, members: [] });
    expect((await A.admin.req('POST', '/evolve/population', {})).status).toBe(404);
    expect((await A.admin.req('PUT', '/evolve/population', {})).status).toBe(404);
  });
});
