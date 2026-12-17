import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli, readsStdin } from '../src/cli/evolve-missions.ts';
import { seedStrategy } from '../src/evolve-loop/store.ts';
import { rulesSha256 } from '../src/evolve-loop/steps.ts';
import { STEP_REQUEST_STATES, STEP_REQUEST_FNS, STEP_EVENT_FNS, STEP_PHASES, STEP_ATTEMPTS, type StepRules } from '../../shared/contracts/src/evolve-steps.ts';
import { STEP_REQUEST_STATE_NAMES, STEP_REQUEST_FN_NAMES, STEP_EVENT_FN_NAMES, STEP_PHASES as HOST_PHASES, STEP_ATTEMPTS as HOST_ATTEMPTS } from '../../evolve/runner/stepcli.ts';

// Evolution step 16, task 3 (S16-R1, R3, R4, R6; S16-R10 items 9, 10, 12): the mission CLI's step-file, step-pin and the step 16 additions of step-state,
// step-event, step-freeze, step-close and bench-task-counts (the runner's wrappers are pinned in evolve/runner/effects16.test.ts). Fixtures are synthetic:
// made-up shas, step numbers 9xx and 9xx task ids; no real task id, name or result.
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const PINS = { 'evolve/runner/screen.ts': '1'.repeat(40), 'evolve/runner/steps/plan.ts': '2'.repeat(40) };
const POOL_PINS = { poolSha256: 'c'.repeat(64), poolCount: 38, poolFileSha256: 'd'.repeat(64) };
const buildRules = (): Record<string, any> => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: BASE, missionFrom: 901, missionTo: 950, excludeCommitted: true, maxCandidates: 200 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 720, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 5, base: 'b'.repeat(40) } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 0 },
});
const pinned = (): Record<string, any> => { const r = buildRules(); Object.assign(r.pool, POOL_PINS); return r; };
const reserve2 = (): Record<string, any> => ({
  ...buildRules(), plan: { kind: 'measure', phases: ['batchA', 'select'] },
  pool: { source: 'reserve', reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'e'.repeat(64), poolCount: 26 },
});
const RULES1: StepRules = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'b'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};
const SHA1 = rulesSha256(RULES1 as never);

let t: TestApp;
let A: Awaited<ReturnType<typeof withAdmin>>;
beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  A = await withAdmin(t.app);
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown, now?: number) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)), ...(now === undefined ? {} : { now: () => now }) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const q = (sql: string, args: unknown[] = []) => t.pool.query(sql, args);
const create = (n: number) => cli(['step-create'], { number: n, title: 'A step', goal: 'A goal', designMd: '# Design' });
const freeze = (n: number, rules: unknown, o: Record<string, unknown> = {}) => cli(['step-freeze'], { number: n, rules, codePins: PINS, ...o });
const pin = (n: number, rules: unknown = pinned()) => cli(['step-pin'], { number: n, rules });
const file = (n: number, fn: string, params: Record<string, unknown>) => cli(['step-file'], { number: n, fn, params });
/** a build step: created and frozen with the build rules (no pool pin yet) */
async function buildStep(n: number) { ok(await create(n)); ok(await freeze(n, buildRules())); }
const BUILD = { phase: 'build', attempt: 1 };

describe('registration', () => {
  it('step-file and step-pin read stdin and are listed in the usage text; config still answers steps: true', async () => {
    expect(readsStdin(['step-file'])).toBe(true);
    expect(readsStdin(['step-pin'])).toBe(true);
    expect((await cli(['no-such-command'])).out.detail).toMatch(/step-file \| step-pin/);
    expect(ok(await cli(['config'])).steps).toBe(true);
  });
});

describe('the runner\'s host copies of the names the wrappers check', () => {
  it('equal the contract: request states, request functions, event functions, phases and attempts', () => {
    expect([...STEP_REQUEST_STATE_NAMES]).toEqual([...STEP_REQUEST_STATES]);
    expect([...STEP_REQUEST_FN_NAMES]).toEqual([...STEP_REQUEST_FNS]);
    expect([...STEP_EVENT_FN_NAMES]).toEqual([...STEP_EVENT_FNS]);
    expect([...HOST_PHASES]).toEqual([...STEP_PHASES]);
    expect(HOST_ATTEMPTS).toEqual(STEP_ATTEMPTS);
  });
});

describe('step-file (S16-R1, R4)', () => {
  it('files the plan\'s request as the runner (pending, with its phase and attempt); the same phase and attempt again answers existed and writes nothing', async () => {
    await buildStep(901);
    const r = ok<{ ok: true; id: string }>(await file(901, 'F2', BUILD));
    expect(r.id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await q(`select fn, params, state, requested_by, phase, attempt, reason from evolve_step_requests where step_number = 901`)).rows)
      .toEqual([{ fn: 'F2', params: BUILD, state: 'pending', requested_by: 'runner', phase: 'build', attempt: 1, reason: null }]);
    expect(ok(await file(901, 'F2', BUILD))).toEqual({ ok: true, existed: true });
    expect(ok(await file(901, 'F2', BUILD))).toEqual({ ok: true, existed: true });
    expect((await q(`select count(*)::int as n from evolve_step_requests where step_number = 901`)).rows[0].n).toBe(1);
    // the key is the phase and the attempt, whatever the request's state: a claimed and a refused one are still there
    ok(await cli(['step-request'], { id: r.id, state: 'claimed' }));
    expect(ok(await file(901, 'F2', BUILD))).toEqual({ ok: true, existed: true });
    ok(await cli(['step-request'], { id: r.id, state: 'refused', reason: 'the build stopped without finishing' }));
    expect(ok(await file(901, 'F2', BUILD))).toEqual({ ok: true, existed: true });
    // the next attempt, another phase and another step are other keys
    expect(ok(await file(901, 'F2', { phase: 'build', attempt: 2 })).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(ok(await file(901, 'F3', { mode: 'select', phase: 'select', attempt: 1 })).id).toBeTruthy();
    expect(ok(await file(901, 'F6', { kind: 'result', phase: 'report', attempt: 1 })).id).toBeTruthy();
    await buildStep(902);
    expect(ok(await file(902, 'F2', BUILD)).id).toBeTruthy();
    expect((await q(`select count(*)::int as n from evolve_step_requests`)).rows[0].n).toBe(5);
  });

  it('two concurrent filings of one key leave one request: one id, one existed', async () => {
    await buildStep(901);
    const [a, b] = await Promise.all([file(901, 'F2', BUILD), file(901, 'F2', BUILD)]);
    expect([a.code, b.code]).toEqual([0, 0]);
    expect([a.out.existed === true, b.out.existed === true].sort()).toEqual([false, true]);
    expect((await q(`select count(*)::int as n from evolve_step_requests where step_number = 901`)).rows[0].n).toBe(1);
  });

  it('step-state answers the filed requests: pending ones with phase and attempt, planRequests in every state, oldest first', async () => {
    await buildStep(901);
    const a = ok(await file(901, 'F2', BUILD)).id as string;
    const b = ok(await file(901, 'F2', { phase: 'build', attempt: 2 })).id as string;
    ok(await cli(['step-request'], { id: a, state: 'claimed' }));
    ok(await cli(['step-request'], { id: a, state: 'refused', reason: 'the build stopped without finishing' }));
    await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by) values ('r-site', $1, 901, 'F5', '{}'::jsonb, $2)`, [TENANT, A.adminId]); // no phase: not a plan request
    ok(await cli(['step-request'], { id: b, state: 'claimed' }));
    const s = ok(await cli(['step-state']));
    expect(s.planRequests.map((x: Record<string, unknown>) => [x.id, x.fn, x.phase, x.attempt, x.state, x.reason])).toEqual([
      [a, 'F2', 'build', 1, 'refused', 'the build stopped without finishing'], [b, 'F2', 'build', 2, 'claimed', null],
    ]);
    for (const x of s.planRequests) expect(Object.keys(x).sort()).toEqual(['at', 'attempt', 'fn', 'id', 'phase', 'reason', 'state']);
    expect(s.claimed).toEqual([{ id: b, fn: 'F2', claimedAt: expect.any(String), phase: 'build', attempt: 2 }]);
    expect(s.requests).toEqual([{ id: 'r-site', fn: 'F5', params: {}, requestedBy: A.adminId, at: expect.any(String), phase: null, attempt: null }]);
    // the plan requests of the governing step only: step 902 (the newer frozen one) governs now and has its own
    await buildStep(902);
    const c = ok(await file(902, 'F2', BUILD)).id as string;
    const s2 = ok(await cli(['step-state']));
    expect(s2.step.number).toBe(902);
    expect(s2.planRequests.map((x: Record<string, unknown>) => [x.id, x.state])).toEqual([[c, 'pending']]);
  });

  it('parameters are contract words, integers and 40-hex only: anything else, and a request without a phase, is exit 2 and writes nothing', async () => {
    await buildStep(901);
    const bads: [string, unknown, unknown?][] = [
      ['F2', { phase: 'build', attempt: 4 }], ['F2', { phase: 'build', attempt: 0 }], ['F2', { phase: 'build', attempt: 1.5 }], ['F2', { phase: 'build', attempt: '1' }], ['F2', { phase: 'batchA', attempt: 1 }],
      ['F2', { phase: 'build', attempt: 1, root: '/var/lib/x' }], ['F2', { phase: 'build' }], ['F2', {}], ['F2', { phase: 'build', attempt: 1, fn: 'F2' }],
      ['F3', { mode: 'select', phase: 'select', attempt: 1, base: BASE }], ['F3', { mode: 'select', phase: 'build', attempt: 1 }], ['F3', { base: BASE, n: 16 }], // F3's calibration has no phase
      ['F6', { kind: 'result' }], ['F6', { kind: 'result', phase: 'build', attempt: 1 }], ['F5', {}], ['F4', { model: false }], ['stop', {}], ['F1', { rules: buildRules() }],
      ['plan', { phase: 'build', attempt: 1 }], ['plan', { phase: 'batchA', attempt: 1, x: 1 }],
      ['F9', BUILD], ['', BUILD], ['F2', 'x'], ['F2', null], ['F2', [1]], ['F2', undefined],
    ];
    for (const [fn, params] of bads) {
      const r = await cli(['step-file'], { number: 901, fn, ...(params === undefined ? {} : { params }) });
      expect([r.code, r.out.error], `${fn} ${JSON.stringify(params)}`).toEqual([2, 'bad_input']);
    }
    for (const body of [{ fn: 'F2', params: BUILD }, { number: 901, fn: 'F2', params: BUILD, by: 'u-1' }, { number: 0, fn: 'F2', params: BUILD }, { number: 901, params: BUILD }, 'nope']) {
      expect((await cli(['step-file'], body)).code, JSON.stringify(body)).toBe(2);
    }
    expect((await runCli(['step-file'], { pool: t.pool })).code).toBe(2);
    expect((await q(`select count(*)::int as n from evolve_step_requests`)).rows[0].n).toBe(0);
    // no error text names a value of the input
    const r = await file(901, 'F2', { phase: 'build', attempt: 1, secret: 'leak-marker' });
    expect(JSON.stringify(r.out)).not.toMatch(/leak-marker/);
  });

  it('refuses an unknown step and a closed or abandoned one (S16-R10 item 12); the idempotent answer still holds there; a full queue is busy', async () => {
    expect(await file(950, 'F2', BUILD)).toMatchObject({ code: 1, out: { error: 'no_such_step' } });
    await buildStep(901);
    ok(await file(901, 'F2', BUILD));
    await q(`update evolve_steps set state = 'closed' where number = 901`);
    expect(await file(901, 'F2', { phase: 'build', attempt: 2 })).toMatchObject({ code: 1, out: { error: 'step_closed' } });
    // the key that exists is still answered on the ended step (the existing-key check comes before the closed check, so a restart replays safely)
    expect(ok(await file(901, 'F2', BUILD))).toEqual({ ok: true, existed: true });
    // a closed step never moves to abandoned (the state guard), so an abandoned one is another step: frozen -> abandoned
    await buildStep(903);
    await q(`update evolve_steps set state = 'abandoned' where number = 903`);
    expect(await file(903, 'F2', BUILD)).toMatchObject({ code: 1, out: { error: 'step_closed' } });
    await buildStep(902);
    for (let i = 0; i < 10; i++) await q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by) values ($1, $2, 902, 'F5', '{}'::jsonb, $3)`, [`open-${i}`, TENANT, A.adminId]);
    expect(await file(902, 'F2', BUILD)).toMatchObject({ code: 1, out: { error: 'busy' } });
    expect((await q(`select count(*)::int as n from evolve_step_requests where step_number = 902 and phase is not null`)).rows[0].n).toBe(0);
  });
});

describe('step-pin (S16-R3)', () => {
  it('stores the pinned rules as the next version for the runner: the code pins of the version before, an F1 event by the runner, an audit row; the step stays frozen', async () => {
    await buildStep(901);
    const v1 = (await q(`select rules_sha256, frozen_at from evolve_step_rules where step_number = 901 and version = 1`)).rows[0];
    const r = ok(await pin(901));
    expect(r).toEqual({ ok: true, version: 2, sha256: rulesSha256(pinned() as never), previous: v1.rules_sha256 });
    expect((await q(`select version, rules, rules_sha256, code_pins, frozen_by from evolve_step_rules where step_number = 901 order by version`)).rows).toEqual([
      expect.objectContaining({ version: 1, rules: buildRules(), code_pins: PINS, frozen_by: A.adminId }),
      { version: 2, rules: pinned(), rules_sha256: rulesSha256(pinned() as never), code_pins: PINS, frozen_by: 'runner' },
    ]);
    expect((await q(`select state from evolve_steps where number = 901`)).rows[0].state).toBe('frozen');
    expect((await q(`select fn, actor, summary from evolve_step_events where step_number = 901 order by id`)).rows).toEqual([
      { fn: 'F1', actor: 'controller', summary: expect.objectContaining({ version: 1 }) },
      { fn: 'F1', actor: 'runner', summary: { version: 2, rulesSha256: rulesSha256(pinned() as never), pins: 2, previousSha256: v1.rules_sha256, pinned: true, poolCount: 38 } },
    ]);
    expect((await q(`select subject, detail->>'version' as v from audit_events where action = 'evolve.step.pin'`)).rows).toEqual([{ subject: 'step-901', v: '2' }]);
    // step-state: the highest version, with the pins, and frozenAt of version 1
    const s = ok(await cli(['step-state']));
    expect(s.rules).toEqual({ version: 2, rules: pinned(), sha256: rulesSha256(pinned() as never), codePins: PINS, frozenAt: new Date(v1.frozen_at).toISOString() });
  });

  it('refuses a second pin (already_pinned, before anything else), and any version after the pin: a freeze is rules_final', async () => {
    await buildStep(901);
    ok(await pin(901));
    expect(await pin(901)).toMatchObject({ code: 1, out: { error: 'already_pinned' } });
    const other = pinned(); other.reviews.perDay = 2;
    expect(await pin(901, other)).toMatchObject({ code: 1, out: { error: 'already_pinned' } }); // not `differs`: the pin check comes first
    expect(await freeze(901, { ...buildRules(), reviews: { perDay: 3 } })).toMatchObject({ code: 1, out: { error: 'rules_final' } });
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(2);
  });

  it('refuses rules that differ from the version before in anything but the three pin fields (differs); nothing is written', async () => {
    await buildStep(901);
    const edits: ((r: Record<string, any>) => void)[] = [
      (r) => { r.reviews.perDay = 1; }, (r) => { r.pool.build.maxCandidates = 100; }, (r) => { r.pool.build.base = 'f'.repeat(40); }, (r) => { r.plan.phases = ['build', 'batchA']; },
      (r) => { r.screening.capMin = 721; }, (r) => { r.select.currentSet.version = 6; }, (r) => { r.pool.build.missionTo = 951; },
    ];
    for (const edit of edits) {
      const r = pinned(); edit(r);
      expect(await pin(901, r), JSON.stringify(r).slice(0, 60)).toMatchObject({ code: 1, out: { error: 'differs' } });
    }
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(1);
    expect((await q(`select count(*)::int as n from evolve_step_events where step_number = 901`)).rows[0].n).toBe(1);
  });

  it('a step whose pool is not built is not_build: a reserve step (schema 1 or 2), a draft without rules; the pin never reaches a reserve pool', async () => {
    ok(await create(901)); ok(await freeze(901, RULES1));
    expect(await pin(901)).toMatchObject({ code: 1, out: { error: 'not_build' } });
    ok(await create(902)); ok(await freeze(902, reserve2()));
    expect(await pin(902)).toMatchObject({ code: 1, out: { error: 'not_build' } });
    ok(await create(903));
    expect(await pin(903)).toMatchObject({ code: 1, out: { error: 'not_build' } });
    expect((await q(`select count(*)::int as n from evolve_step_rules where frozen_by = 'runner'`)).rows[0].n).toBe(0);
  });

  it('refuses an unknown or ended step; and a step a bench run already carries (rules_final)', async () => {
    expect(await pin(950)).toMatchObject({ code: 1, out: { error: 'no_such_step' } });
    await buildStep(901);
    await q(`update evolve_steps set state = 'abandoned' where number = 901`);
    expect(await pin(901)).toMatchObject({ code: 1, out: { error: 'step_closed' } });
    await buildStep(902);
    ok(await cli(['bench-start'], { id: 'sr-1', strategyVersion: 1, split: 'train', benchBase: BASE, purpose: 'screen', step: { number: 902, rulesSha256: rulesSha256(buildRules() as never), batch: 'A' } }));
    expect(await pin(902)).toMatchObject({ code: 1, out: { error: 'rules_final' } });
  });

  it('only a build pool with all three pins is a pin: another shape is exit 2 and writes nothing', async () => {
    await buildStep(901);
    const partial = (drop: string) => { const r = pinned(); delete r.pool[drop]; return r; };
    const bads = [buildRules(), partial('poolFileSha256'), partial('poolSha256'), partial('poolCount'), RULES1, reserve2(), { ...pinned(), extra: 1 },
      (() => { const r = pinned(); r.pool.poolCount = 0; return r; })(), (() => { const r = pinned(); r.pool.poolSha256 = 'xyz'; return r; })(), {}, null, 'x'];
    for (const rules of bads) expect((await pin(901, rules)).code, JSON.stringify(rules)?.slice(0, 60)).toBe(2);
    expect((await cli(['step-pin'], { number: 901, rules: pinned(), by: 'runner' })).code).toBe(2);
    expect((await cli(['step-pin'], { number: 901 })).code).toBe(2);
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(1);
  });

  it('separation (S16-R9): a pin that carries a mission list or a 9xx id anywhere is exit 2 and writes nothing; the pin\'s F1 event has its fixed keys and no text', async () => {
    await buildStep(901);
    const withBuild = (extra: Record<string, unknown>) => { const r = pinned(); Object.assign(r.pool.build, extra); return r; };
    const withPool = (extra: Record<string, unknown>) => { const r = pinned(); Object.assign(r.pool, extra); return r; };
    for (const rules of [withBuild({ missions: ['M-901', 'M-902'] }), withBuild({ ids: ['t901'] }), withPool({ tasks: ['t901'] }), { ...pinned(), note: 't901' }]) {
      expect((await pin(901, rules)).code, JSON.stringify(rules).slice(0, 60)).toBe(2);
    }
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(1);
    expect((await q(`select count(*)::int as n from evolve_step_events where step_number = 901 and actor = 'runner'`)).rows[0].n).toBe(0);
    ok(await pin(901));
    const ev = (await q(`select summary, text_md from evolve_step_events where step_number = 901 and actor = 'runner' and fn = 'F1'`)).rows;
    expect(ev).toHaveLength(1);
    expect(Object.keys(ev[0].summary).sort()).toEqual(['pinned', 'pins', 'poolCount', 'previousSha256', 'rulesSha256', 'version']);
    expect(ev[0].text_md).toBeNull();
    const stored = [(await q(`select rules from evolve_step_rules where step_number = 901`)).rows, (await q(`select summary, text_md from evolve_step_events where step_number = 901`)).rows];
    expect(JSON.stringify(stored)).not.toMatch(/t9\d\d|M-9\d\d/);
  });

  it('the DB holds the same rules without the CLI: a runner version that differs, or a pin not by the runner, is refused by the trigger', async () => {
    await buildStep(901);
    const ins = (rules: Record<string, any>, by: string) => q(`insert into evolve_step_rules (tenant_id, step_number, version, rules, rules_sha256, code_pins, frozen_by) values ($1, 901, 2, $2::jsonb, $3, $4::jsonb, $5)`,
      [TENANT, JSON.stringify(rules), rulesSha256(rules as never), JSON.stringify(PINS), by]);
    const other = pinned(); other.reviews.perDay = 2;
    await expect(ins(other, 'runner')).rejects.toThrow();
    await expect(ins(pinned(), A.adminId)).rejects.toThrow();
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(1);
    await ins(pinned(), 'runner'); // the one shape the trigger accepts
  });
});

describe('step-freeze (S16-R3, schema 2)', () => {
  it('stores schema 2 rules (a build pool without a pin; a reserve pool with its two) and returns the hash; the name `runner` is never a freeze\'s', async () => {
    ok(await create(901));
    expect(ok(await freeze(901, buildRules()))).toEqual({ ok: true, version: 1, sha256: rulesSha256(buildRules() as never), previous: null });
    ok(await create(902));
    expect(ok(await freeze(902, reserve2())).version).toBe(1);
    expect((await q(`select rules from evolve_step_rules where step_number = 902`)).rows[0].rules).toEqual(reserve2());
    // as runner: refused, whatever the step; nothing is written
    expect(await freeze(901, { ...buildRules(), reviews: { perDay: 2 } }, { by: 'runner' })).toMatchObject({ code: 1 });
    ok(await create(903));
    expect(await freeze(903, RULES1, { by: 'runner' })).toMatchObject({ code: 1 });
    expect((await q(`select count(*)::int as n from evolve_step_rules where frozen_by = 'runner'`)).rows[0].n).toBe(0);
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number in (901, 903)`)).rows[0].n).toBe(1);
  });

  it('final review I-3: once a build start mark exists, a freeze whose pool differs is build_started (nothing written); other changes are stored; the owner\'s freeze through the runner too', async () => {
    await buildStep(901);
    const poolEdit = () => { const r = buildRules(); r.pool.build.missionTo = 940; return r; };
    // before the start the pool may still change (amendments are open until the pin)
    ok(await freeze(901, poolEdit()));
    ok(await cli(['step-event'], { number: 901, fn: 'plan', actor: 'runner', summary: { phase: 'build', attempt: 1, mark: 'start', waitingOn: 'runner' }, textMd: null }));
    const back = await freeze(901, buildRules());
    expect(back.code).toBe(1);
    expect(back.out).toMatchObject({ error: 'build_started' });
    const asOwner = await freeze(901, buildRules(), { by: A.adminId });
    expect(asOwner.out).toMatchObject({ error: 'build_started' });
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(2);
    const tail = poolEdit(); tail.reviews.perDay = 2;
    expect(ok(await freeze(901, tail)).version).toBe(3);
  });

  it('a human freeze never carries a pin field of a build pool (exit 2); a reserve pool needs its two', async () => {
    ok(await create(901));
    expect((await freeze(901, pinned())).code).toBe(2);
    const r = reserve2(); delete r.pool.poolSha256;
    expect((await freeze(901, r)).code).toBe(2);
    expect((await q(`select count(*)::int as n from evolve_step_rules`)).rows[0].n).toBe(0);
  });
});

describe('step-event: plan events (S16-R1)', () => {
  const ev = (o: Record<string, unknown> = {}, summary: Record<string, unknown> = {}) =>
    cli(['step-event'], { number: 901, fn: 'plan', actor: 'runner', summary: { phase: 'batchA', attempt: 1, mark: 'start', waitingOn: 'runner', ...summary }, textMd: null, ...o });

  it('accepts fn plan by the runner; the same phase, attempt and mark again answers existed and writes nothing; another mark or attempt is written', async () => {
    await buildStep(901);
    expect(ok(await ev())).toEqual({ ok: true, number: 901 });
    expect(ok(await ev())).toEqual({ ok: true, number: 901, existed: true });
    expect(ok(await ev({}, { waitingOn: 'owner-retry' }))).toMatchObject({ existed: true }); // the key is the phase, attempt and mark
    expect(ok(await ev({}, { mark: 'done' }))).toEqual({ ok: true, number: 901 });
    expect(ok(await ev({}, { attempt: 2 }))).toEqual({ ok: true, number: 901 });
    expect(ok(await ev({}, { phase: 'batchB' }))).toEqual({ ok: true, number: 901 });
    expect((await q(`select count(*)::int as n from evolve_step_events where step_number = 901 and fn = 'plan'`)).rows[0].n).toBe(4);
    // the transaction stays usable after the idempotent answer: a note written right after is stored
    expect(ok(await cli(['step-event'], { number: 901, fn: 'note', actor: 'runner', summary: {}, textMd: null })).ok).toBe(true);
  });

  it('refuses a mark, phase or attempt outside the contract (exit 2, nothing stored); an unknown step is exit 1; other kinds are not idempotent', async () => {
    await buildStep(901);
    const n = (await q(`select count(*)::int as n from evolve_step_events`)).rows[0].n;
    for (const summary of [{ mark: 'begun' }, { mark: 3 }, { phase: 'later' }, { phase: 5 }, { attempt: 0 }, { attempt: 4 }, { attempt: 1.5 }, { attempt: '1' }, { nested: { a: 1 } }]) {
      const r = await ev({}, summary);
      expect([r.code, r.out.error], JSON.stringify(summary)).toEqual([2, 'bad_input']);
    }
    expect((await q(`select count(*)::int as n from evolve_step_events`)).rows[0].n).toBe(n);
    expect(await ev({ number: 950 })).toMatchObject({ code: 1, out: { error: 'no_such_step' } });
    expect(ok(await ev({ fn: 'F3' }))).toEqual({ ok: true, number: 901 });
    expect(ok(await ev({ fn: 'F3' }))).toEqual({ ok: true, number: 901 }); // F3 events repeat: no key
    expect(ok(await ev({ actor: 'owner' })).ok).toBe(true);
  });
});

describe('step-close (ruling A)', () => {
  it('ends every pending and claimed request of the step as refused, with the fixed reason; done and refused ones and other steps\' requests are left', async () => {
    ok(await create(901)); ok(await freeze(901, RULES1)); ok(await create(902)); ok(await freeze(902, RULES1));
    const req = (id: string, n: number, fn: string, params: Record<string, unknown> = {}) =>
      q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by) values ($1, $2, $3, $4, $5::jsonb, $6)`, [id, TENANT, n, fn, JSON.stringify(params), A.adminId]);
    await req('p-1', 901, 'F5'); await req('p-2', 901, 'F4', { model: false }); await req('p-3', 901, 'F6', { kind: 'result' }); await req('p-4', 901, 'F5'); await req('p-5', 902, 'F5');
    ok(await cli(['step-request'], { id: 'p-2', state: 'claimed' }));
    ok(await cli(['step-request'], { id: 'p-3', state: 'claimed' })); ok(await cli(['step-request'], { id: 'p-3', state: 'done' }));
    ok(await cli(['step-request'], { id: 'p-4', state: 'refused', reason: 'out of range' }));
    expect(ok(await cli(['step-close'], { number: 901, outcome: 'closed' }))).toEqual({ ok: true, number: 901, state: 'closed', from: 'frozen' });
    expect((await q(`select id, state, reason from evolve_step_requests order by id`)).rows).toEqual([
      { id: 'p-1', state: 'refused', reason: 'the step ended' }, { id: 'p-2', state: 'refused', reason: 'the step ended' }, { id: 'p-3', state: 'done', reason: null },
      { id: 'p-4', state: 'refused', reason: 'out of range' }, { id: 'p-5', state: 'pending', reason: null },
    ]);
    expect(ok(await cli(['step-state'])).ended).toEqual([901]);
    // an abandoned draft's requests end the same way; closing again changes nothing
    ok(await create(903)); await req('p-6', 903, 'F5');
    ok(await cli(['step-close'], { number: 903, outcome: 'abandoned' }));
    expect((await q(`select state, reason from evolve_step_requests where id = 'p-6'`)).rows[0]).toEqual({ state: 'refused', reason: 'the step ended' });
    expect(await cli(['step-close'], { number: 903, outcome: 'abandoned' })).toMatchObject({ code: 1, out: { error: 'bad_transition' } });
  });

  it('does not wait for the plan to be ready (that check is the owner route\'s): a frozen step with an unfinished plan closes', async () => {
    await buildStep(901);
    ok(await file(901, 'F2', BUILD));
    expect(ok(await cli(['step-close'], { number: 901, outcome: 'closed' })).state).toBe('closed');
    expect((await q(`select state, reason, phase, attempt from evolve_step_requests where step_number = 901`)).rows).toEqual([{ state: 'refused', reason: 'the step ended', phase: 'build', attempt: 1 }]);
    expect(ok(await cli(['step-state']))).toEqual({ step: null, rules: null, requests: [], claimed: [], ended: [901], planRequests: [] }); // ended is answered when nothing governs
  });
});

describe('bench-task-counts: what counts (S16-R6; S16-R10 items 9 and 10)', () => {
  const sha = rulesSha256(RULES1 as never);
  /** one run started at `at` (ISO), stamped when `step` is given, with per-task results [task id, solved, engineer seconds] */
  async function run(id: string, o: { at: string; step?: { n: number; batch: 'A' | 'B' }; secs?: number; purpose?: string; tasks?: [string, boolean, number?][] }) {
    await q(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose, step_number, rules_sha256, step_batch)
      values ($1, $2, 1, 'train', $3, 'done', 1, 2, $4, $5::timestamptz, $5::timestamptz, $6, $7, $8, $9)`,
    [TENANT, id, BASE, o.secs ?? 100, o.at, o.purpose ?? 'screen', o.step?.n ?? null, o.step ? sha : null, o.step?.batch ?? null]);
    for (const [task, solved, es = 0] of o.tasks ?? []) await q(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step, engineer_seconds) values ($1, $2, $3, $4, null, $5)`, [TENANT, id, task, solved, es]);
  }
  const counts = (o: Record<string, unknown> = {}) => cli(['bench-task-counts'], { benchBase: BASE, purpose: 'screen', ...o });
  const hour = 3_600_000;

  it('item 9: batch A counts an unstamped screen run only if it started before version 1\'s freeze; a run after it, and a step with no version, count none', async () => {
    ok(await create(901)); ok(await freeze(901, RULES1));
    const frozenAt = new Date((await q(`select frozen_at from evolve_step_rules where step_number = 901 and version = 1`)).rows[0].frozen_at).getTime();
    await run('u-before', { at: new Date(frozenAt - hour).toISOString(), secs: 40, tasks: [['T-901', true], ['T-902', false]] });
    await run('u-after', { at: new Date(frozenAt + hour).toISOString(), secs: 50, tasks: [['T-901', false], ['T-903', true]] });
    await run('a-1', { at: new Date(frozenAt + hour).toISOString(), step: { n: 901, batch: 'A' }, secs: 100, tasks: [['T-901', true]] });
    expect(ok(await counts({ step: { number: 901, batch: 'A', includeUnstamped: true } })).tasks).toEqual([{ taskId: 'T-901', solved: 2, of: 2 }, { taskId: 'T-902', solved: 0, of: 1 }]);
    expect(ok(await counts({ step: { number: 901, batch: 'A', includeUnstamped: false } })).tasks).toEqual([{ taskId: 'T-901', solved: 1, of: 1 }]);
    // a draft that was never frozen has no version 1: no unstamped run counts for it
    ok(await create(902));
    expect(ok(await counts({ step: { number: 902, batch: 'A', includeUnstamped: true } })).tasks).toEqual([]);
  });

  it('item 10: without a step filter the stamped runs are left out, their seconds too; step 13\'s answer for an unstamped base is unchanged', async () => {
    ok(await create(901)); ok(await freeze(901, RULES1));
    await run('u-1', { at: '2026-11-30T08:00:00Z', secs: 40, tasks: [['T-901', true]] });
    await run('a-1', { at: '2026-12-10T08:00:00Z', step: { n: 901, batch: 'A' }, secs: 100, tasks: [['T-901', false], ['T-902', true]] });
    await run('b-1', { at: '2026-12-10T09:00:00Z', step: { n: 901, batch: 'B' }, secs: 300, tasks: [['T-902', true]] });
    expect(ok(await counts())).toEqual({ tasks: [{ taskId: 'T-901', solved: 1, of: 1 }], seconds: 40 });
    expect(Object.keys(ok(await counts())).sort()).toEqual(['seconds', 'tasks']);
    // with the step filter the stamped runs still count
    expect(ok(await counts({ step: { number: 901, batch: 'A', includeUnstamped: false } })).tasks).toEqual([{ taskId: 'T-901', solved: 0, of: 1 }, { taskId: 'T-902', solved: 1, of: 1 }]);
  });
});
