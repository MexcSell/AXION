import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli, readsStdin } from '../src/cli/evolve-missions.ts';
import { seedStrategy } from '../src/evolve-loop/store.ts';
import { rulesSha256 } from '../src/evolve-loop/steps.ts';
import { parseStepSummary, STEP_FUNCTIONS, STEP_STATES, STEP_DESIGN_STATES, STEP_SUMMARY_LIMITS, type StepRules } from '../../shared/contracts/src/evolve-steps.ts';
import { checkStepSummary, STEP_FUNCTION_NAMES, STEP_STATE_NAMES, STEP_DESIGN_STATE_NAMES, STEP_SUMMARY_BOUNDS } from '../../evolve/runner/stepcli.ts';

// Evolution step 15, task 2 (S15-R1, R2, R11): the mission CLI's step-* commands and bench-start's stamp (the runner's wrappers are pinned in
// evolve/runner/effects.test.ts). Fixtures are synthetic: made-up shas and 9xx task ids; nothing real is named.
const TENANT = 't-1';
const BASE = 'a'.repeat(40);
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };
const RULES: StepRules = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: BASE, excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'b'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 },
  reviews: { perDay: 3 },
};
const RULES2: StepRules = { ...structuredClone(RULES), pool: { ...structuredClone(RULES.pool), poolCount: 25 } };
const PINS = { 'evolve/runner/screen.ts': '1'.repeat(40), 'evolve/runner/steps/rules.ts': '2'.repeat(40) };
const SHA1 = rulesSha256(RULES);

let t: TestApp;
let A: Awaited<ReturnType<typeof withAdmin>>;
beforeEach(async () => {
  t = await makeTestApp({ staffingStepMs: 100_000 });
  A = await withAdmin(t.app);
  await tx(t.pool, (c) => seedStrategy(c, TENANT, G));
});
afterEach(async () => { await t?.close(); t = undefined as never; });

const cli = (argv: string[], stdin?: unknown) =>
  runCli(argv, { pool: t.pool, stdin: async () => (stdin === undefined ? '' : typeof stdin === 'string' ? stdin : JSON.stringify(stdin)) });
const ok = <T = Record<string, any>>(r: { code: number; out: Record<string, unknown> }) => { expect(r.code, JSON.stringify(r.out)).toBe(0); return r.out as T; };
const q = (sql: string, args: unknown[] = []) => t.pool.query(sql, args);
const create = (n: number, o: Record<string, unknown> = {}) => cli(['step-create'], { number: n, title: 'A step', goal: 'A goal', designMd: '# Design', ...o });
const freeze = (n: number, rules: StepRules = RULES, o: Record<string, unknown> = {}) => cli(['step-freeze'], { number: n, rules, codePins: PINS, ...o });
/** an F3 request as the route stores it (the function apart, the typed params) */
const request = (id: string, n: number, fn: string, params: Record<string, unknown>, by = A.adminId, at = '2026-12-10T10:00:00Z') =>
  q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by, created_at) values ($1, $2, $3, $4, $5::jsonb, $6, $7)`, [id, TENANT, n, fn, JSON.stringify(params), by, at]);

// the no-value-import-from-shared/ guard for the whole evolve/ tree lives in evolve15-runner-imports.test.ts (no DB)
describe('the runner\'s host copies (the installed runner has no shared/ next to it)', () => {
  it('the host copies equal the contract: the names, the summary bounds and the summary check (same copies, same refusals)', () => {
    expect([...STEP_FUNCTION_NAMES]).toEqual([...STEP_FUNCTIONS]);
    expect([...STEP_STATE_NAMES]).toEqual([...STEP_STATES]);
    expect([...STEP_DESIGN_STATE_NAMES]).toEqual([...STEP_DESIGN_STATES]);
    expect(STEP_SUMMARY_BOUNDS).toEqual(STEP_SUMMARY_LIMITS);
    const samples: unknown[] = [{}, { a: 1, b: true, c: 'x', d: [1, 2] }, { s: 'x'.repeat(80) }, { s: 'x'.repeat(81) }, { o: { a: 1 } }, { n: null }, { m: [1, 'a'] }, { u: undefined }, { 'bad key': 1 }, { '1a': 1 },
      { k: Number.NaN }, { k: Infinity }, { l: Array.from({ length: 500 }, () => 1) }, { l: Array.from({ length: 501 }, () => 1) }, Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, i])),
      Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, i])), { ['k'.repeat(40)]: 1 }, { ['k'.repeat(41)]: 1 }, [], null, 'text', 5];
    for (const x of samples) {
      const a = (() => { try { return { ok: parseStepSummary(x) }; } catch { return null; } })();
      const b = (() => { try { return { ok: checkStepSummary(x) }; } catch { return null; } })();
      expect(b, JSON.stringify(x)?.slice(0, 60)).toEqual(a);
    }
  });
});

describe('config and stdin', () => {
  it('config answers steps: true; the step commands (except step-state) read stdin', async () => {
    expect(ok(await cli(['config'])).steps).toBe(true);
    for (const c of ['step-create', 'step-freeze', 'step-publish', 'step-golive', 'step-event', 'step-request', 'step-train-runs', 'step-requests-text', 'step-notify', 'step-events', 'step-close']) expect(readsStdin([c]), c).toBe(true);
    expect(readsStdin(['step-state'])).toBe(false);
    expect((await cli(['no-such-command'])).out.detail).toMatch(/step-state \| step-create \| step-freeze/);
    expect((await cli(['no-such-command'])).out.detail).toMatch(/\| step-close/);
  });
});

describe('step-create and step-state', () => {
  it('no step: {step: null, rules: null, requests: [], claimed: [], ended: [], planRequests: []}', async () => {
    expect(ok(await cli(['step-state']))).toEqual({ step: null, rules: null, requests: [], claimed: [], ended: [], planRequests: [] }); // step 16: extra keys only
  });

  it('creates a published draft (ruling R7) that step-state returns; a second create is refused; bad input is exit 2', async () => {
    expect(ok(await create(901))).toEqual({ ok: true, number: 901 });
    const row = (await q(`select design_state, design_by, state, title, goal, design_md from evolve_steps where number = 901`)).rows[0];
    expect(row).toMatchObject({ design_state: 'published', state: 'draft', title: 'A step', goal: 'A goal', design_md: '# Design' });
    expect(ok(await cli(['step-state']))).toEqual({
      step: { number: 901, state: 'draft', title: 'A step', goal: 'A goal', designMd: '# Design', designState: 'published', golive: null }, rules: null, requests: [], claimed: [], ended: [], planRequests: [],
    });
    const again = await create(901, { title: 'Other' });
    expect([again.code, again.out]).toEqual([1, { error: 'step_exists' }]);
    expect((await q(`select title from evolve_steps where number = 901`)).rows[0].title).toBe('A step');
    expect((await q(`select action, actor, subject from audit_events where action = 'evolve.step.create'`)).rows).toEqual([{ action: 'evolve.step.create', actor: 'axion-evolve', subject: 'step-901' }]);
    for (const bad of [{ number: 0 }, { number: 10_000 }, { number: 1.5 }, { title: '' }, { title: 'x'.repeat(121) }, { goal: '' }, { goal: 'x'.repeat(601) }, { designMd: '' }, { designMd: 'a\u0000b' }, { extra: 1 }]) {
      expect((await create(902, bad)).code, JSON.stringify(bad)).toBe(2);
    }
    expect((await q(`select count(*)::int as n from evolve_steps`)).rows[0].n).toBe(1);
  });

  it('answers the newest step that is draft or frozen, its highest rules version with the pins, and its pending requests oldest first (id, fn, params, requestedBy, at)', async () => {
    await create(901); ok(await freeze(901));
    await q(`update evolve_steps set state = 'closed' where number = 901`);
    await create(902); ok(await freeze(902)); ok(await freeze(902, RULES2));
    await request('r-b', 902, 'F3', { base: BASE, n: 16 }, A.adminId, '2026-12-10T11:00:00Z');
    await request('r-a', 902, 'F5', {}, A.adminId, '2026-12-10T10:00:00Z');
    await request('r-done', 902, 'F6', {}); await q(`update evolve_step_requests set state = 'done' where id = 'r-done'`);
    await request('r-other', 901, 'F5', {});
    const s = ok(await cli(['step-state']));
    expect(s.step.number).toBe(902);
    expect(s.step.state).toBe('frozen');
    expect(s.rules).toEqual({ version: 2, rules: RULES2, sha256: rulesSha256(RULES2), codePins: PINS, frozenAt: (await q(`select frozen_at from evolve_step_rules where step_number = 902 and version = 1`)).rows[0].frozen_at.toISOString() });
    expect(s.requests).toEqual([
      { id: 'r-a', fn: 'F5', params: {}, requestedBy: A.adminId, at: '2026-12-10T10:00:00.000Z', phase: null, attempt: null },
      { id: 'r-b', fn: 'F3', params: { base: BASE, n: 16 }, requestedBy: A.adminId, at: '2026-12-10T11:00:00.000Z', phase: null, attempt: null },
    ]);
    expect(s.ended).toEqual([901]); // step 16: the closed step's number
    await q(`update evolve_steps set state = 'abandoned' where number = 902`);
    expect(ok(await cli(['step-state'])).step).toBeNull(); // 901 is closed, 902 abandoned
  });
});

describe('the governing step (review I1) and step-close', () => {
  it('a newer draft does not displace a frozen step: step-state answers the newest frozen step, its requests and claims; the newer draft only as pendingDraft while its design is pending-scrub', async () => {
    await create(915); ok(await freeze(915));
    await request('r-15', 915, 'F5', {});
    await request('r-15c', 915, 'F4', { model: false });
    ok(await cli(['step-request'], { id: 'r-15c', state: 'claimed' }));
    await create(916);
    await request('r-16', 916, 'F5', {});
    let s = ok(await cli(['step-state']));
    expect(s.step).toMatchObject({ number: 915, state: 'frozen' });
    expect(s.rules).toMatchObject({ version: 1, sha256: SHA1 });
    expect(s.requests.map((x: { id: string }) => x.id)).toEqual(['r-15']);
    expect(s.claimed.map((x: { id: string }) => x.id)).toEqual(['r-15c']);
    expect('pendingDraft' in s).toBe(false); // the newer draft is published (step-create)
    // a site draft waiting for the scrub: answered for the publish only
    await q(`update evolve_steps set design_state = 'pending-scrub', design_md = '# Raw' where number = 916`);
    s = ok(await cli(['step-state']));
    expect(s.step.number).toBe(915);
    expect(s.pendingDraft).toEqual({ number: 916, title: 'A step', goal: 'A goal', designMd: '# Raw', designState: 'pending-scrub' });
    ok(await cli(['step-publish'], { number: 916, designMd: '# Scrubbed' }));
    s = ok(await cli(['step-state']));
    expect(s.step.number).toBe(915);
    expect('pendingDraft' in s).toBe(false);
    // the newer draft's request is left pending (not refused) while it does not govern
    expect((await q(`select state from evolve_step_requests where id = 'r-16'`)).rows[0].state).toBe('pending');
    // the governing step's own pending-scrub design is the step's, never a pendingDraft
    await q(`update evolve_steps set state = 'abandoned' where number = 915`);
    await q(`update evolve_steps set design_state = 'pending-scrub' where number = 916`);
    s = ok(await cli(['step-state']));
    expect(s.step).toMatchObject({ number: 916, state: 'draft', designState: 'pending-scrub' });
    expect(s.requests.map((x: { id: string }) => x.id)).toEqual(['r-16']);
    expect('pendingDraft' in s).toBe(false);
    // a newer frozen step governs
    await q(`update evolve_steps set design_state = 'published' where number = 916`);
    await create(917); ok(await freeze(917));
    expect(ok(await cli(['step-state'])).step).toMatchObject({ number: 917, state: 'frozen' });
  });

  it('step-close: frozen → closed, draft or frozen → abandoned, forward only; one note event of aggregates and an audit row; then the next step governs', async () => {
    await create(915); ok(await freeze(915)); await create(916);
    expect(ok(await cli(['step-state'])).step.number).toBe(915);
    expect(ok(await cli(['step-close'], { number: 915, outcome: 'closed' }))).toEqual({ ok: true, number: 915, state: 'closed', from: 'frozen' });
    expect((await q(`select state from evolve_steps where number = 915`)).rows[0].state).toBe('closed');
    expect((await q(`select fn, actor, summary, text_md from evolve_step_events where step_number = 915 and fn = 'note'`)).rows)
      .toEqual([{ fn: 'note', actor: 'controller', summary: { state: 'closed', from: 'frozen' }, text_md: null }]);
    expect((await q(`select subject, detail->>'from' as "from", detail->>'to' as "to" from audit_events where action = 'evolve.step.close'`)).rows)
      .toEqual([{ subject: 'step-915', from: 'frozen', to: 'closed' }]);
    expect(ok(await cli(['step-state'])).step).toMatchObject({ number: 916, state: 'draft' });
    // forward only: a closed step stays closed, a draft is never closed (only abandoned); an unknown step is refused; nothing is written
    expect(await cli(['step-close'], { number: 915, outcome: 'abandoned' })).toMatchObject({ code: 1, out: { error: 'bad_transition' } });
    expect(await cli(['step-close'], { number: 915, outcome: 'closed' })).toMatchObject({ code: 1, out: { error: 'bad_transition' } });
    expect(await cli(['step-close'], { number: 916, outcome: 'closed' })).toMatchObject({ code: 1, out: { error: 'bad_transition' } });
    expect(await cli(['step-close'], { number: 950, outcome: 'closed' })).toMatchObject({ code: 1, out: { error: 'no_such_step' } });
    expect((await q(`select state from evolve_steps where number = 916`)).rows[0].state).toBe('draft');
    expect(ok(await cli(['step-close'], { number: 916, outcome: 'abandoned' }))).toEqual({ ok: true, number: 916, state: 'abandoned', from: 'draft' });
    expect(ok(await cli(['step-state'])).step).toBeNull();
    // a frozen step may be abandoned
    await create(917); ok(await freeze(917));
    expect(ok(await cli(['step-close'], { number: 917, outcome: 'abandoned' }))).toEqual({ ok: true, number: 917, state: 'abandoned', from: 'frozen' });
    // bad input is exit 2 and writes nothing
    for (const bad of [{ number: 917 }, { number: 917, outcome: 'open' }, { number: 0, outcome: 'closed' }, { number: 917, outcome: 'closed', extra: 1 }, { outcome: 'closed' }]) {
      expect((await cli(['step-close'], bad)).code, JSON.stringify(bad)).toBe(2);
    }
    expect((await q(`select step_number, summary from evolve_step_events where fn = 'note' order by id`)).rows).toEqual([
      { step_number: 915, summary: { state: 'closed', from: 'frozen' } }, { step_number: 916, summary: { state: 'abandoned', from: 'draft' } },
      { step_number: 917, summary: { state: 'abandoned', from: 'frozen' } },
    ]);
    expect((await q(`select count(*)::int as n from audit_events where action = 'evolve.step.close'`)).rows[0].n).toBe(3);
  });
});

describe('step-freeze', () => {
  it('freezes with the pins: version 1 then 2, the F1 events, the step frozen, audited; by defaults to the first administrator, or names a user', async () => {
    await create(901);
    const r1 = ok(await freeze(901));
    expect(r1).toEqual({ ok: true, version: 1, sha256: SHA1, previous: null });
    const m = (await A.member('Mina')).id;
    const r2 = ok(await freeze(901, RULES2, { by: A.adminId }));
    expect(r2).toEqual({ ok: true, version: 2, sha256: rulesSha256(RULES2), previous: SHA1 });
    expect((await q(`select version, rules_sha256, frozen_by, code_pins from evolve_step_rules where step_number = 901 order by version`)).rows)
      .toEqual([{ version: 1, rules_sha256: SHA1, frozen_by: A.adminId, code_pins: PINS }, { version: 2, rules_sha256: rulesSha256(RULES2), frozen_by: A.adminId, code_pins: PINS }]);
    expect((await q(`select state from evolve_steps where number = 901`)).rows[0].state).toBe('frozen');
    expect((await q(`select fn, actor, summary from evolve_step_events where step_number = 901 order by id`)).rows).toEqual([
      { fn: 'F1', actor: 'controller', summary: { version: 1, pins: 2, rulesSha256: SHA1 } },
      { fn: 'F1', actor: 'owner', summary: { version: 2, pins: 2, rulesSha256: rulesSha256(RULES2), previousSha256: SHA1 } },
    ]);
    expect((await q(`select detail->>'version' as v from audit_events where action = 'evolve.step.freeze' order by id`)).rows.map((x) => x.v)).toEqual(['1', '2']);
    // a member is not an owner; an unknown user is refused; nothing is written
    expect(await freeze(901, { ...RULES, reviews: { perDay: 2 } }, { by: m })).toMatchObject({ code: 1, out: { error: 'user_not_admin' } });
    expect(await freeze(901, { ...RULES, reviews: { perDay: 2 } }, { by: 'u-nobody' })).toMatchObject({ code: 1, out: { error: 'no_such_user' } });
    expect((await q(`select count(*)::int as n from evolve_step_rules`)).rows[0].n).toBe(2);
  });

  it('refuses empty or malformed pins, bad rules and unknown keys with exit 2 and writes nothing', async () => {
    await create(901);
    for (const codePins of [{}, [], null, { '../x': '1'.repeat(40) }, { 'a/b.ts': 'xyz' }, { 'a b.ts': '1'.repeat(40) }]) {
      const r = await cli(['step-freeze'], { number: 901, rules: RULES, codePins });
      expect([r.code, r.out.error], JSON.stringify(codePins)).toEqual([2, 'bad_input']);
      expect(String(r.out.detail)).toMatch(/code pins/);
    }
    for (const rules of [{}, { ...RULES, schema: 2 }, { ...RULES, extra: 1 }, { ...RULES, calibration: { trainRuns: 99 } }]) {
      expect((await cli(['step-freeze'], { number: 901, rules, codePins: PINS })).code, JSON.stringify(rules).slice(0, 40)).toBe(2);
    }
    expect((await cli(['step-freeze'], { number: 901, rules: RULES })).code).toBe(2); // no codePins at all
    expect((await q(`select count(*)::int as n from evolve_step_rules`)).rows[0].n).toBe(0);
    expect((await q(`select state from evolve_steps where number = 901`)).rows[0].state).toBe('draft');
  });

  it('refuses an unknown, closed or pending-scrub step, equal rules, and (after a stamped run) any new version', async () => {
    expect((await freeze(950)).out).toEqual({ error: 'no_such_step' });
    await create(901);
    await q(`update evolve_steps set design_state = 'pending-scrub' where number = 901`);
    expect((await freeze(901)).out).toEqual({ error: 'design_pending' });
    await q(`update evolve_steps set design_state = 'published' where number = 901`);
    ok(await freeze(901));
    expect((await freeze(901)).out).toEqual({ error: 'unchanged' });
    expect(ok(await cli(['bench-start'], { id: 'sr-1', strategyVersion: 1, split: 'train', benchBase: BASE, purpose: 'screen', step: { number: 901, rulesSha256: SHA1, batch: 'A' } }))).toEqual({ ok: true, id: 'sr-1' });
    expect((await freeze(901, RULES2)).out).toEqual({ error: 'rules_final' });
    await q(`update evolve_steps set state = 'closed' where number = 901`);
    expect((await freeze(901, RULES2)).out).toEqual({ error: 'step_closed' });
    expect((await q(`select count(*)::int as n from evolve_step_rules where step_number = 901`)).rows[0].n).toBe(1);
  });
});

describe('step-publish, step-golive, step-event', () => {
  it('publish replaces a pending-scrub draft (title and goal when given) and marks it published; a published or unknown step is refused', async () => {
    await create(901);
    expect((await cli(['step-publish'], { number: 901, designMd: '# X' })).out).toEqual({ error: 'not_pending' });
    await q(`update evolve_steps set design_state = 'pending-scrub', design_md = '# Unscrubbed', title = 'Raw title', goal = 'Raw goal' where number = 901`);
    expect(ok(await cli(['step-publish'], { number: 901, designMd: '# Scrubbed', title: 'Clean title' }))).toEqual({ ok: true, number: 901 });
    expect((await q(`select design_md, design_state, title, goal from evolve_steps where number = 901`)).rows[0]).toEqual({ design_md: '# Scrubbed', design_state: 'published', title: 'Clean title', goal: 'Raw goal' });
    expect((await cli(['step-publish'], { number: 950, designMd: '# X' })).out).toEqual({ error: 'no_such_step' });
    expect((await cli(['step-publish'], { number: 901, designMd: '' })).code).toBe(2);
    expect((await cli(['step-publish'], { number: 901, designMd: '# X', extra: 1 })).code).toBe(2);
    expect((await q(`select count(*)::int as n from audit_events where action = 'evolve.step.publish'`)).rows[0].n).toBe(1);
  });

  it('golive stores the git dir and incoming ref (CLI only) and step-state returns them; a bad path, another ref or an abandoned step is refused', async () => {
    await create(915);
    const body = { number: 915, gitDir: '/home/user/AXION-s15/.git', incomingRef: 'evolve-step915' };
    expect(ok(await cli(['step-golive'], body))).toEqual({ ok: true, number: 915 });
    expect(ok(await cli(['step-state'])).step.golive).toEqual({ gitDir: body.gitDir, incomingRef: 'evolve-step915' });
    for (const bad of [{ gitDir: 'relative/.git' }, { gitDir: '/a/../b' }, { gitDir: '/a b/.git' }, { gitDir: '/a;rm -rf x' }, { gitDir: '/a/$(x)' }, { gitDir: '/' }, { gitDir: `/${'a'.repeat(200)}` },
      { incomingRef: 'evolve-step916' }, { incomingRef: 'main' }, { incomingRef: 'evolve-step915; x' }, { extra: 1 }]) {
      expect((await cli(['step-golive'], { ...body, ...bad })).code, JSON.stringify(bad)).toBe(2);
    }
    expect((await cli(['step-golive'], { ...body, number: 950, incomingRef: 'evolve-step950' })).out).toEqual({ error: 'no_such_step' });
    await q(`update evolve_steps set state = 'abandoned' where number = 915`);
    expect((await cli(['step-golive'], body)).out).toEqual({ error: 'step_abandoned' });
  });

  it('event appends aggregates; it refuses a summary holding an object, a null, a mixed list or a string over 80 characters (exit 2, nothing stored); an unknown step is exit 1', async () => {
    await create(901);
    const ev = (o: Record<string, unknown>) => cli(['step-event'], { number: 901, fn: 'F3', actor: 'runner', summary: { runs: 16, power: 0.62, passed: true, rates: [0.5, 0.75], reason: 'short' }, textMd: null, ...o });
    expect(ok(await ev({}))).toEqual({ ok: true, number: 901 });
    expect(ok(await ev({ fn: 'note', actor: 'owner', summary: {}, textMd: 'a note' })).ok).toBe(true);
    expect((await q(`select fn, actor, summary, text_md from evolve_step_events where step_number = 901 order by id`)).rows).toEqual([
      { fn: 'F3', actor: 'runner', summary: { runs: 16, power: 0.62, passed: true, rates: [0.5, 0.75], reason: 'short' }, text_md: null },
      { fn: 'note', actor: 'owner', summary: {}, text_md: 'a note' },
    ]);
    const n = (await q(`select count(*)::int as n from evolve_step_events`)).rows[0].n;
    for (const summary of [{ nested: { a: 1 } }, { reason: 'x'.repeat(81) }, { nothing: null }, { mixed: [1, 'a'] }, { 'bad key': 1 }, { list: Array.from({ length: 501 }, () => 1) }, [], 'text', null]) {
      const r = await ev({ summary });
      expect([r.code, r.out.error], JSON.stringify(summary).slice(0, 40)).toEqual([2, 'bad_input']);
      expect(String(r.out.detail)).toMatch(/summary/);
    }
    expect(ok(await ev({ summary: { reason: 'x'.repeat(80) } })).ok).toBe(true); // 80 is allowed
    for (const bad of [{ fn: 'F9' }, { actor: 'anyone' }, { textMd: undefined }, { textMd: 5 }, { number: 0 }]) expect((await ev(bad)).code, JSON.stringify(bad)).toBe(2);
    expect((await q(`select count(*)::int as n from evolve_step_events`)).rows[0].n).toBe(n + 1);
    expect((await ev({ number: 950 })).out).toEqual({ error: 'no_such_step' });
  });
});

describe('step-request', () => {
  it('moves pending → claimed → done and returns the request (requestedBy: the owner of an F1 request); refuses backward moves and unknown ids', async () => {
    await create(901);
    await request('q-1', 901, 'F1', { rules: RULES });
    const claimed = ok(await cli(['step-request'], { id: 'q-1', state: 'claimed' }));
    expect(claimed).toEqual({ ok: true, id: 'q-1', state: 'claimed', fn: 'F1', params: { rules: RULES }, requestedBy: A.adminId });
    expect(ok(await cli(['step-state'])).requests).toEqual([]); // no longer pending
    expect((await cli(['step-request'], { id: 'q-1', state: 'claimed' })).out).toEqual({ error: 'bad_transition' });
    expect(ok(await cli(['step-request'], { id: 'q-1', state: 'done' })).state).toBe('done');
    expect((await cli(['step-request'], { id: 'q-1', state: 'refused' })).out).toEqual({ error: 'bad_transition' });
    expect((await cli(['step-request'], { id: 'nope', state: 'claimed' })).out).toEqual({ error: 'no_such_request' });
    await request('q-2', 901, 'F5', {});
    expect((await cli(['step-request'], { id: 'q-2', state: 'done' })).out).toEqual({ error: 'bad_transition' }); // pending cannot be done unclaimed
    ok(await cli(['step-request'], { id: 'q-2', state: 'refused', reason: 'out of range' }));
    expect((await q(`select state, reason from evolve_step_requests where id = 'q-2'`)).rows[0]).toEqual({ state: 'refused', reason: 'out of range' });
    for (const bad of [{ state: 'pending' }, { state: 'x' }, { reason: 'x'.repeat(301) }, { id: '' }, { extra: 1 }]) expect((await cli(['step-request'], { id: 'q-2', state: 'refused', ...bad })).code, JSON.stringify(bad)).toBe(2);
  });
});

describe('step-train-runs (S15-R5, ruling R5)', () => {
  /** a train run on BASE with results ([task, solved, seconds]); `total` defaults to the number of results */
  async function run(id: string, o: { ageMin: number; tasks: [string, boolean, number][]; state?: string; purpose?: string; total?: number; base?: string; split?: string; v?: number }) {
    await q(`insert into evolve_bench_runs (tenant_id, id, strategy_version, split, bench_base, state, solved, total, engineer_seconds, started_at, ended_at, purpose)
      values ($1, $2, $3, $4, $5, $6, 1, $7, 99999, now() - make_interval(mins => $8), now(), $9)`,
    [TENANT, id, o.v ?? 1, o.split ?? 'train', o.base ?? BASE, o.state ?? 'done', o.total ?? o.tasks.length, o.ageMin, o.purpose ?? 'cycle']);
    for (const [task, solved, secs] of o.tasks) await q(`insert into evolve_bench_results (tenant_id, run_id, task_id, solved, failed_step, engineer_seconds) values ($1, $2, $3, $4, null, $5)`, [TENANT, id, task, solved, secs]);
  }
  const T = (...v: [boolean, number][]): [string, boolean, number][] => v.map(([s, secs], i) => [`S-9${(3 - i) % 10}${i}`, s, secs]); // ids out of order on purpose

  it('returns the first n complete done runs, oldest first, with the sum of the per-task seconds and one fixed 0/1 order; no task id leaves', async () => {
    await run('t-new', { ageMin: 10, tasks: T([true, 30], [false, 40], [true, 50]) });
    await run('t-old', { ageMin: 50, tasks: T([false, 5], [false, 6], [true, 7]), v: 1 });
    await run('t-mid', { ageMin: 30, tasks: T([true, 1], [true, 2], [false, 3]) });
    const r = ok<{ runs: Record<string, any>[] }>(await cli(['step-train-runs'], { base: BASE, n: 2 }));
    expect(r.runs).toEqual([
      { id: 't-old', purpose: 'cycle', strategyVersion: 1, engineerSeconds: 18, solved: expect.any(Array) },
      { id: 't-mid', purpose: 'cycle', strategyVersion: 1, engineerSeconds: 6, solved: expect.any(Array) },
    ]);
    // the run row's own engineer_seconds (99999) is never used; the solved lists follow the sorted task ids
    const ids = T([false, 0], [false, 0], [false, 0]).map((x) => x[0]).sort();
    const want = (tasks: [string, boolean, number][]) => ids.map((id) => (tasks.find((x) => x[0] === id)![1] ? 1 : 0));
    expect(r.runs[0].solved).toEqual(want(T([false, 5], [false, 6], [true, 7])));
    expect(r.runs[1].solved).toEqual(want(T([true, 1], [true, 2], [false, 3])));
    const all = ok<{ runs: unknown[] }>(await cli(['step-train-runs'], { base: BASE, n: 16 }));
    expect(all.runs).toHaveLength(3);
    expect(JSON.stringify(all)).not.toMatch(/S-9/);
  });

  it('skips raced-out, stopped, error and running runs, short runs, holdout runs, other bases and subset purposes', async () => {
    const tasks = T([true, 1], [false, 1]);
    await run('ok-1', { ageMin: 90, tasks });
    for (const state of ['raced-out', 'stopped', 'error', 'running']) await run(`bad-${state}`, { ageMin: 80, tasks, state });
    await run('bad-short', { ageMin: 70, tasks, total: 3 });
    await run('bad-empty', { ageMin: 69, tasks: [], total: 0 });
    await run('bad-holdout', { ageMin: 68, tasks, split: 'holdout' });
    await run('bad-base', { ageMin: 67, tasks, base: 'c'.repeat(40) });
    for (const purpose of ['screen', 'repeat', 'rejudge']) await run(`bad-${purpose}`, { ageMin: 66, tasks, purpose });
    await run('ok-2', { ageMin: 20, tasks, purpose: 'aa', v: 1 });
    expect(ok<{ runs: { id: string; purpose: string }[] }>(await cli(['step-train-runs'], { base: BASE, n: 16 })).runs.map((x) => [x.id, x.purpose])).toEqual([['ok-1', 'cycle'], ['ok-2', 'aa']]);
    expect(ok<{ runs: unknown[] }>(await cli(['step-train-runs'], { base: BASE, n: 1 })).runs).toHaveLength(1);
    expect(ok(await cli(['step-train-runs'], { base: 'd'.repeat(40), n: 4 }))).toEqual({ runs: [] });
  });

  it('refuses runs whose task sets differ (one fixed order is impossible); bad input is exit 2', async () => {
    await run('d-1', { ageMin: 30, tasks: T([true, 1], [false, 1]) });
    await run('d-2', { ageMin: 20, tasks: T([true, 1], [false, 1]).map(([, s, x], i) => [`S-98${i}`, s, x] as [string, boolean, number]) });
    const r = await cli(['step-train-runs'], { base: BASE, n: 4 });
    expect([r.code, r.out]).toEqual([1, { error: 'task_sets_differ' }]);
    for (const bad of [{ base: 'x' }, { n: 0 }, { n: 33 }, { n: 1.5 }, { extra: 1 }]) expect((await cli(['step-train-runs'], { base: BASE, n: 4, ...bad })).code, JSON.stringify(bad)).toBe(2);
  });
});

describe('step-requests-text', () => {
  const live = async (text: string, state = 'live') => {
    const id = ok<{ id: string }>(await cli(['file', '--owner', 'Luca', '--text', text])).id;
    await q(`update missions set status='completed', presentation = presentation || jsonb_build_object('evolve', jsonb_build_object('state', $2::text, 'attempt', 1, 'updatedAt', $3::text)) where id=$1`, [id, state, new Date().toISOString()]);
    return id;
  };

  it('returns the redacted request text of the named missions whose change went live; others are left out', async () => {
    const a = await live('Make the list denser. Contact me at someone@example.com about it.');
    const b = await live('Use the key sk-' + 'A1b2C3d4E5f6G7h8I9j0K1l2' + ' for the demo.');
    const c = await live('Not live yet.', 'rejected');
    const r = ok<{ texts: Record<string, string> }>(await cli(['step-requests-text'], { missions: [a, b, c, 'M-999999', a] }));
    expect(Object.keys(r.texts).sort()).toEqual([a, b].sort());
    expect(r.texts[a]).toContain('Make the list denser.');
    expect(r.texts[a]).not.toContain('someone@example.com');
    expect(r.texts[b]).not.toContain('sk-A1b2C3d4');
    expect(ok(await cli(['step-requests-text'], { missions: [] }))).toEqual({ texts: {} });
    for (const bad of [{ missions: ['x'] }, { missions: [1] }, { missions: 'M-1' }, {}, { missions: [], extra: 1 }]) expect((await cli(['step-requests-text'], bad)).code, JSON.stringify(bad)).toBe(2);
  });
});

describe('step-notify (S15-R11)', () => {
  const notes = async () => (await q(`select audience, audience_user, severity, category, title, body, route from notifications where category = 'evolution' order by created_at, id`)).rows;

  it('creates one owner-only notification for two calls with the same key (route /evolve?tab=steps); another key creates another; audited as evolve.step.notify', async () => {
    const r = ok<{ created: boolean; id: string }>(await cli(['step-notify'], { key: 'step15-ready', title: 'Steps are ready', body: 'Open the Steps tab.' }));
    expect(r.created).toBe(true);
    expect(r.id).toMatch(/^n-\d+$/);
    expect(await notes()).toEqual([{ audience: 'owner', audience_user: A.adminId, severity: 'info', category: 'evolution', title: 'Steps are ready', body: 'Open the Steps tab.', route: '/evolve?tab=steps' }]);
    expect(ok(await cli(['step-notify'], { key: 'step15-ready', title: 'Other', body: 'Other' }))).toEqual({ ok: true, created: false, id: r.id });
    expect(await notes()).toHaveLength(1);
    expect(ok<{ created: boolean }>(await cli(['step-notify'], { key: 'step16-ready', title: 'Again', body: 'Again.' })).created).toBe(true);
    expect(await notes()).toHaveLength(2);
    expect((await q(`select actor, subject, result from audit_events where action = 'evolve.step.notify' order by id`)).rows)
      .toEqual([{ actor: 'axion-evolve', subject: 'step15-ready', result: 'ok' }, { actor: 'axion-evolve', subject: 'step16-ready', result: 'ok' }]);
    // the owner sees it; a member does not
    const mina = (await A.member('Mina')).b;
    expect(((await A.admin.req('GET', '/notifications')).body.notifications as { route?: string }[]).filter((x) => x.route === '/evolve?tab=steps')).toHaveLength(2);
    expect(((await mina.req('GET', '/notifications')).body.notifications as { route?: string }[]).filter((x) => x.route === '/evolve?tab=steps')).toHaveLength(0);
  });

  it('bad input is exit 2 and creates nothing', async () => {
    for (const bad of [{ key: '' }, { key: 'has space' }, { key: 'x'.repeat(81) }, { title: '' }, { title: 'x'.repeat(121) }, { body: '' }, { body: 'x'.repeat(601) }, { extra: 1 }]) {
      expect((await cli(['step-notify'], { key: 'k1', title: 'T', body: 'B', ...bad })).code, JSON.stringify(bad)).toBe(2);
    }
    expect(await notes()).toHaveLength(0);
  });
});

describe('bench-start stamps a step run', () => {
  const start = (id: string, step?: unknown) => cli(['bench-start'], { id, strategyVersion: 1, split: 'train', benchBase: BASE, purpose: 'screen', ...(step === undefined ? {} : { step }) });
  const stamp = async (id: string) => (await q(`select step_number, rules_sha256, step_batch from evolve_bench_runs where id = $1`, [id])).rows;

  it('writes the three columns in the insert; a run without step leaves them null', async () => {
    await create(901); ok(await freeze(901));
    expect(ok(await start('st-a', { number: 901, rulesSha256: SHA1, batch: 'A' }))).toEqual({ ok: true, id: 'st-a' });
    expect(await stamp('st-a')).toEqual([{ step_number: 901, rules_sha256: SHA1, step_batch: 'A' }]);
    ok(await start('st-b', { number: 901, rulesSha256: SHA1, batch: 'B' }));
    ok(await start('st-none'));
    expect(await stamp('st-none')).toEqual([{ step_number: null, rules_sha256: null, step_batch: null }]);
    expect((await start('st-a', { number: 901, rulesSha256: SHA1, batch: 'A' })).out).toEqual({ error: 'run_exists' });
  });

  it('a wrong hash, an unfrozen or unknown step fails with the fixed refusal and no run row; a malformed step is exit 2', async () => {
    await create(901);
    for (const [id, step] of [['w-1', { number: 901, rulesSha256: SHA1, batch: 'A' }], ['w-2', { number: 950, rulesSha256: SHA1, batch: 'A' }]] as const) {
      const r = await start(id, step);
      expect([r.code, r.out], id).toEqual([1, { error: 'bad_stamp' }]); // 901 has no rules version yet, 950 does not exist
    }
    ok(await freeze(901));
    const wrong = await start('w-3', { number: 901, rulesSha256: 'f'.repeat(64), batch: 'A' });
    expect([wrong.code, wrong.out]).toEqual([1, { error: 'bad_stamp' }]);
    expect((await q(`select count(*)::int as n from evolve_bench_runs where id like 'w-%'`)).rows[0].n).toBe(0);
    for (const step of [{ number: 901, rulesSha256: 'xyz', batch: 'A' }, { number: 901, rulesSha256: SHA1, batch: 'C' }, { number: 0, rulesSha256: SHA1, batch: 'A' }, { number: 901, rulesSha256: SHA1 }, { number: 901, rulesSha256: SHA1, batch: 'A', extra: 1 }]) {
      expect((await start('w-4', step)).code, JSON.stringify(step)).toBe(2);
    }
    // after a stamped run the rules are final; the run cannot be deleted (stamped runs stay)
    ok(await start('w-5', { number: 901, rulesSha256: SHA1, batch: 'A' }));
    expect((await freeze(901, RULES2)).out).toEqual({ error: 'rules_final' });
  });
});
