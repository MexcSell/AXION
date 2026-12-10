import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli, readsStdin, MANUAL_BENCH_PER_DAY } from '../src/cli/evolve-missions.ts';
import { seedStrategy } from '../src/evolve-loop/store.ts';

// Evolution step 4, task 1: the mission CLI's strategy, bench, evidence and claimable commands (in-process, as evolve3-missions-cli.test.ts).
let t: TestApp;
let A: Awaited<ReturnType<typeof withAdmin>>;
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };

beforeEach(async () => { t = await makeTestApp({ staffingStepMs: 100_000 }); A = await withAdmin(t.app); });
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const fileOne = async (text = 'Make the missions list denser.') => ok<{ id: string }>(await cli(['file', '--owner', 'Luca', '--text', text])).id;
const seed = () => cli(['strategy-seed'], G);

describe('strategy-seed, strategy-active, strategy-list, strategy-candidate', () => {
  it('seed writes v1 active once; active and list read it', async () => {
    expect(ok(await cli(['strategy-active']))).toEqual({ strategy: null });
    expect(ok(await seed())).toEqual({ ok: true, seeded: true });
    expect(ok(await cli(['strategy-seed'], { engineerGuidance: 'other', ideaGuidance: 'other' }))).toEqual({ ok: true, seeded: false });
    const a = ok(await cli(['strategy-active'])).strategy;
    expect(a).toMatchObject({ version: 1, state: 'active', proposedBy: 'seed', ...G });
    expect(ok(await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'x', ideaGuidance: G.ideaGuidance, rationale: 'y' }))).toEqual({ version: 2 });
    expect(ok(await cli(['strategy-list'])).strategies.map((s: { version: number; state: string }) => `v${s.version}:${s.state}`)).toEqual(['v2:candidate', 'v1:active']);
  });

  it('strategy-candidate cuts each slot (and the rationale) to 4,000 characters and refuses NUL; redaction is the runner\'s (C2), so the text is kept as given', async () => {
    await seed();
    const long = 'a'.repeat(3999) + '\u{1F600}' + 'b'.repeat(100); // the cut falls inside a surrogate pair: it never splits one
    const secretShaped = 'Use token sk-ant-api03-EXAMPLE only in tests.';
    const v = ok(await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: long, ideaGuidance: 'i'.repeat(5000), rationale: secretShaped + 'r'.repeat(5000) })).version;
    const r = (await t.pool.query('select engineer_guidance, idea_guidance, rationale, proposed_by, state, parent_version from evolve_strategies where version = $1', [v])).rows[0];
    expect(r.engineer_guidance).toBe('a'.repeat(3999));
    expect(r.idea_guidance).toHaveLength(4000);
    expect(r.rationale).toHaveLength(4000);
    expect(r.rationale.startsWith(secretShaped)).toBe(true);
    expect(r).toMatchObject({ proposed_by: 'gm', state: 'candidate', parent_version: 1 });
    expect((await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'a\u0000b', ideaGuidance: 'x', rationale: '' })).code).toBe(2);
    expect((await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'a', ideaGuidance: 'x', rationale: '', proposedBy: 'seed' })).code).toBe(2);
    expect(await cli(['strategy-candidate'], { parentVersion: 7, engineerGuidance: 'a', ideaGuidance: 'x', rationale: '' })).toEqual({ code: 1, out: { error: 'no_such_parent' } });
  });

  it('strategy-activate: the route\'s rule from the host, as the first admin or --by; audited with the host note', async () => {
    await seed();
    const v2 = ok(await cli(['strategy-candidate'], { parentVersion: 1, engineerGuidance: 'x', ideaGuidance: G.ideaGuidance, rationale: '' })).version;
    expect(await cli(['strategy-activate'], { version: v2 })).toEqual({ code: 1, out: { error: 'never_active' } });
    expect(await cli(['strategy-activate'], { version: 1 })).toEqual({ code: 1, out: { error: 'already_active' } });
    expect(await cli(['strategy-activate'], { version: 9 })).toEqual({ code: 1, out: { error: 'no_such_strategy' } });
    ok(await cli(['strategy-decide'], { version: v2, state: 'active', reason: 'better', bench: { benchBase: BASE, trainSolved: 1, trainTotal: 2, holdoutSolved: null, holdoutTotal: null, engineerSeconds: 0, runIds: [], againstVersion: 1 } }));
    expect((await cli(['strategy-activate'], { version: 1, by: 'Nobody' })).code).toBe(2);
    const r = ok(await cli(['strategy-activate'], { version: 1, by: 'Luca' }));
    expect(r).toMatchObject({ ok: true, retired: v2, strategy: { version: 1, state: 'active' } });
    expect((await t.pool.query(`select actor, detail from audit_events where action = 'evolve.strategy.activate'`)).rows)
      .toEqual([{ actor: A.adminId, detail: { version: 1, retired: v2, note: 'set from the host by Claude Code' } }]);
    expect(ok(await cli(['config'])).settings.lastRollbackAt).not.toBeNull();
  });
});

describe('bench-start, bench-result, bench-end, bench-cached, bench-count-today', () => {
  const start = (id: string, o: Record<string, unknown> = {}, now?: number) => cli(['bench-start'], { id, strategyVersion: 1, split: 'train', benchBase: BASE, purpose: 'cycle', ...o }, now);
  const result = (runId: string, taskId: string, solved: boolean) => cli(['bench-result'], { runId, taskId, solved, failedStep: solved ? null : 'judge', engineerSeconds: 60, filesChanged: 2 });
  const end = (runId: string, state = 'done', solved = 1, total = 2) => cli(['bench-end'], { runId, state, solved, total, engineerSeconds: 120 });

  it('a run from start to done; the cache gives the newest done run within maxAgeDays with every result; stopped runs are never cached', async () => {
    await seed();
    expect(ok(await start('r-1'))).toEqual({ ok: true, id: 'r-1' });
    expect(await start('r-1')).toEqual({ code: 1, out: { error: 'run_exists' } });
    expect(await start('r-2', { strategyVersion: 5 })).toEqual({ code: 1, out: { error: 'no_such_strategy' } });
    for (const bad of [{ id: 'r 3' }, { benchBase: 'abc' }, { split: 'test' }, { purpose: 'other' }]) expect((await start('r-3', bad)).code, JSON.stringify(bad)).toBe(2);
    ok(await result('r-1', 'T-1', true));
    ok(await result('r-1', 'T-2', false));
    expect((await cli(['bench-end'], { runId: 'r-1', state: 'done', solved: 3, total: 2, engineerSeconds: 0 })).code).toBe(2); // solved > total
    expect(ok(await end('r-1'))).toEqual({ ok: true });
    expect(await end('r-1')).toEqual({ code: 1, out: { error: 'run_not_running' } });
    expect(await result('r-1', 'T-3', true)).toEqual({ code: 1, out: { error: 'run_not_running' } });
    expect(await result('r-9', 'T-3', true)).toEqual({ code: 1, out: { error: 'no_such_run' } });
    // a later stopped run of the same version is never the cached one
    ok(await start('r-4')); ok(await result('r-4', 'T-1', true)); ok(await end('r-4', 'stopped', 1, 1));
    const q = { strategyVersion: 1, split: 'train', benchBase: BASE, maxAgeDays: 7 };
    const c = ok(await cli(['bench-cached'], q)).run;
    expect(c).toMatchObject({ id: 'r-1', state: 'done', solved: 1, total: 2, engineerSeconds: 120, split: 'train', strategyVersion: 1 });
    expect(c.results).toEqual([
      { taskId: 'T-1', solved: true, failedStep: null, engineerSeconds: 60, filesChanged: 2 },
      { taskId: 'T-2', solved: false, failedStep: 'judge', engineerSeconds: 60, filesChanged: 2 },
    ]);
    expect(ok(await cli(['bench-cached'], { ...q, split: 'holdout' })).run).toBeNull();
    expect(ok(await cli(['bench-cached'], { ...q, benchBase: 'b'.repeat(40) })).run).toBeNull();
    expect(ok(await cli(['bench-cached'], q, Date.now() + 8 * 86_400_000)).run).toBeNull(); // older than 7 days
    expect((await cli(['bench-cached'], { ...q, maxAgeDays: 8 })).code).toBe(2);
  });

  it('bench-count-today counts the UTC day\'s runs of a purpose; a third manual run of the day is refused', async () => {
    await seed();
    expect(ok(await cli(['bench-count-today'], { purpose: 'manual' }))).toEqual({ count: 0 });
    expect(MANUAL_BENCH_PER_DAY).toBe(2);
    ok(await start('m-1', { purpose: 'manual' })); ok(await end('m-1', 'stopped', 0, 0));
    ok(await start('m-2', { purpose: 'manual' }));
    expect(await start('m-3', { purpose: 'manual' })).toEqual({ code: 1, out: { error: 'cap', count: 2 } });
    ok(await start('c-1')); ok(await start('c-2')); ok(await start('c-3')); // cycle runs are capped by cycles in the runner (P7), not here
    expect(ok(await cli(['bench-count-today'], { purpose: 'manual' }))).toEqual({ count: 2 });
    expect(ok(await cli(['bench-count-today'], { purpose: 'cycle' }))).toEqual({ count: 3 });
    // yesterday's runs do not count
    await t.pool.query(`update evolve_bench_runs set started_at = started_at - interval '1 day'`);
    expect(ok(await cli(['bench-count-today'], { purpose: 'manual' }))).toEqual({ count: 0 });
    ok(await start('m-3', { purpose: 'manual' }));
  });
});

describe('strategy-evidence', () => {
  it('excludes the listed missions and the older ones; gives outcomes and feedback lines, not the engineer\'s own lines; clipped', async () => {
    const old = await fileOne('An old change from before the bench base.');
    const task = await fileOne('A mission of the task set.');
    const a = await fileOne('A change after go-live.');
    const b = await fileOne('Another change after go-live.');
    const never = await fileOne('Filed but never claimed.');
    const since = new Date(Date.now() - 3_600_000).toISOString();
    await t.pool.query(`update missions set created_at = now() - interval '2 days' where id = $1`, [old]);
    const log = [
      { at: 1, by: 'web-dev-01', text: 'ENGINEER REPORT: changed the list' },
      { at: 2, by: 'gm', text: 'Gates: a protected path. Back to web-dev-01.' },
      { at: 3, by: 'tester-01', text: 'The reviewer (tester-01) did not accept attempt 1:\n- no test' + 'x'.repeat(900) },
      { at: 4, by: 'axion-evolve', text: 'The runner picked up this change.' },
      { at: 5, by: 'release-01', text: 'The Guard rejected the change at checks.' },
    ];
    for (const id of [old, task, a, b]) {
      await t.pool.query(`update missions set presentation = jsonb_set(presentation || jsonb_build_object('evolve', $2::jsonb), '{staffing,log}', $3::jsonb) where id = $1`, [id,
        JSON.stringify({ state: 'rejected', attempt: 2, updatedAt: new Date().toISOString(), guard: { outcome: 'rejected', failedStep: 'checks', reason: 'e2e failed' }, history: [{ state: 'failed', attempt: 1, updatedAt: 'x' }] }),
        JSON.stringify(log)]);
    }
    const r = ok<{ missions: any[] }>(await cli(['strategy-evidence'], { since, excludeMissions: [task], limit: 30 }));
    expect(r.missions.map((m) => m.id)).toEqual([b, a]);
    expect(r.missions.map((m) => m.id)).not.toContain(never);
    const m = r.missions[1];
    expect(m).toMatchObject({ id: a, origin: 'owner', status: 'running', state: 'rejected', attempts: 2, failedStep: 'checks', guardReason: 'e2e failed', earlier: ['failed'] });
    expect(m.feedback.map((f: { by: string }) => f.by)).toEqual(['gm', 'tester-01', 'release-01']);
    expect(m.feedback[1].text).toHaveLength(500);
    expect(JSON.stringify(r)).not.toContain('ENGINEER REPORT');
    expect(Object.keys(m).sort()).toEqual(['attempts', 'createdAt', 'earlier', 'failedStep', 'feedback', 'guardReason', 'id', 'origin', 'outcome', 'state', 'status', 'title']); // no request text; step 6: the outcome check's verdict (null here)
    expect(ok<{ missions: any[] }>(await cli(['strategy-evidence'], { since, excludeMissions: [], limit: 1 })).missions.map((x) => x.id)).toEqual([b]);
    for (const bad of [{ since: 'yesterday', excludeMissions: [] }, { since, excludeMissions: ['x'] }, { since, excludeMissions: [], limit: 31 }]) {
      expect((await cli(['strategy-evidence'], bad)).code, JSON.stringify(bad)).toBe(2);
    }
  });

  it('step 4.1 (F1): never an injected demo run: evolve.injected on the current change or on an earlier one (a re-claim) leaves the mission out', async () => {
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const now = await fileOne('An injected demo run.');
    const earlier = await fileOne('Injected once, claimed again later.');
    const plain = await fileOne('A real change.');
    const odd = await fileOne('A history that is not an array.');
    const ev = (o: Record<string, unknown>) => JSON.stringify({ state: 'failed', attempt: 1, updatedAt: new Date().toISOString(), ...o });
    const set = (id: string, e: string) => t.pool.query(`update missions set presentation = presentation || jsonb_build_object('evolve', $2::jsonb) where id = $1`, [id, e]);
    await set(now, ev({ injected: true }));
    await set(earlier, ev({ state: 'live', history: [{ state: 'rolled_back', attempt: 1, updatedAt: 'x', injected: true }] }));
    await set(plain, ev({ history: [{ state: 'failed', attempt: 1, updatedAt: 'x' }, 'junk'] }));
    await set(odd, ev({ history: { injected: true } }));
    const r = ok<{ missions: any[] }>(await cli(['strategy-evidence'], { since, excludeMissions: [], limit: 30 }));
    expect(r.missions.map((m) => m.id).sort()).toEqual([odd, plain].sort());
  });

  it('step 4.1 (F1): progress takes evolve.injected: true (the runner sends it on an inject run only); any other value is refused', async () => {
    const id = await fileOne('An injected demo run.');
    expect(ok<{ mission: { id: string } }>(await cli(['next'])).mission.id).toBe(id);
    expect((await cli(['progress', id], { by: 'gm', text: 'Attempt 1.', evolve: { state: 'working', attempt: 1, injected: false } })).code).toBe(2);
    expect((await cli(['progress', id], { by: 'gm', text: 'Attempt 1.', evolve: { state: 'working', attempt: 1, injected: 'yes' } })).code).toBe(2);
    ok(await cli(['progress', id], { by: 'gm', text: 'Attempt 1.', evolve: { state: 'working', attempt: 1, injected: true } }));
    expect((await t.pool.query('select presentation from missions where id = $1', [id])).rows[0].presentation.evolve).toMatchObject({ state: 'working', injected: true });
  });
});

describe('claimable, config, settings-set, sync', () => {
  it('claimable says whether next would claim now and writes nothing; the Settings pause makes it false with the reason', async () => {
    expect(ok(await cli(['claimable']))).toEqual({ claimable: false });
    const id = await fileOne();
    const before = (await t.pool.query('select row_version, presentation from missions where id = $1', [id])).rows[0];
    expect(ok(await cli(['claimable']))).toEqual({ claimable: true });
    expect((await t.pool.query('select row_version, presentation from missions where id = $1', [id])).rows[0]).toEqual(before);
    expect((await A.admin.req('POST', '/evolve/pause', { paused: true, reason: 'checking' })).status).toBe(200);
    expect(ok(await cli(['claimable']))).toEqual({ claimable: false, halted: true, reason: 'paused in Settings › Evolution by Luca: checking' });
    expect((await A.admin.req('POST', '/evolve/pause', { paused: false })).status).toBe(200);
    expect(ok(await cli(['next'])).mission.id).toBe(id);
    expect(ok(await cli(['claimable']))).toEqual({ claimable: false }); // claimed: in flight
  });

  it('config carries the step 4 settings; settings-set takes them within 0..20', async () => {
    expect(ok(await cli(['config'])).settings).toBeNull();
    expect((await cli(['settings-set'], { benchCyclesPerDay: 21 })).code).toBe(2);
    expect((await cli(['settings-set'], { lastRollbackAt: null })).code).toBe(2);
    ok(await cli(['settings-set'], { selfImproveEnabled: true, benchCyclesPerDay: 2 }));
    const c = ok(await cli(['config']));
    expect(Object.keys(c).sort()).toEqual(['population', 'queuedIdeas', 'revertRequests', 'screening', 'sequential', 'settings', 'steps']); // step 7 added population: true, step 8 sequential: true, step 13 screening: true, step 15 steps: true
    expect(c.settings).toMatchObject({ selfImproveEnabled: true, benchCyclesPerDay: 2, lastRollbackAt: null });
  });

  it('sync stores a row\'s strategyVersion; a bad one skips the row', async () => {
    const runner = { at: new Date().toISOString(), paused: null, quotaUntil: null, streak: 0, changesToday: 0,
      limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: false }, blockedAreas: [], lastIdeaAt: null };
    const at = new Date().toISOString();
    const r = ok(await cli(['sync'], { changes: [{ commit: 'c'.repeat(40), at, outcome: 'live', strategyVersion: 2 }, { commit: 'd'.repeat(40), at, outcome: 'live', strategyVersion: 0 }], runner }));
    expect(r).toEqual({ ok: true, upserted: 1, skipped: 1 });
    expect((await t.pool.query('select commit, strategy_version from evolve_changes')).rows).toEqual([{ commit: 'c'.repeat(40), strategy_version: 2 }]);
  });

  it('readsStdin: every step 4 command with a JSON body reads stdin; claimable, strategy-active and strategy-list do not', async () => {
    for (const c of ['strategy-seed', 'strategy-candidate', 'strategy-decide', 'strategy-activate', 'bench-start', 'bench-result', 'bench-end', 'bench-cached', 'bench-count-today', 'strategy-evidence', 'bench-results', 'bench-usage', 'population-list', 'population-set', 'selection-record', 'bench-margin']) {
      expect(readsStdin([c]), c).toBe(true);
    }
    for (const c of ['claimable', 'strategy-active', 'strategy-list', 'config', 'halted']) expect(readsStdin([c]), c).toBe(false);
    await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
    // without stdin a body command is bad input, never a hang or a crash
    expect((await runCli(['bench-count-today'], { pool: t.pool })).code).toBe(2);
  });
});
