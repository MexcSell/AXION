import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { makeTestApp, withAdmin, type TestApp } from './helpers.ts';
import { tx } from '../src/db.ts';
import { runCli, readsStdin } from '../src/cli/evolve-missions.ts';
import { seedStrategy } from '../src/evolve-loop/store.ts';

// Evolution step 15, task 10 (ruling R9 and the read-only step-events command): step-state also answers the claimed requests (id, fn, the claim's
// time; no params), and step-events answers a step's event summaries newest first (at most 500), by kind and since, with the first event's time.
// Fixtures are synthetic (9xx step numbers, made-up ids); nothing real is named.
const TENANT = 't-1';
const G = { engineerGuidance: 'Read the nearest tests before you edit.', ideaGuidance: 'Prefer one small change.' };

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
const create = (n: number) => cli(['step-create'], { number: n, title: 'A step', goal: 'A goal', designMd: '# Design' });
const request = (id: string, n: number, fn: string, params: Record<string, unknown>, at = '2026-12-10T10:00:00Z') =>
  q(`insert into evolve_step_requests (id, tenant_id, step_number, fn, params, requested_by, created_at) values ($1, $2, $3, $4, $5::jsonb, $6, $7)`, [id, TENANT, n, fn, JSON.stringify(params), A.adminId, at]);
/** an event with an explicit time (the table is append-only: rows are only ever inserted) */
const event = (n: number, fn: string, at: string, summary: Record<string, unknown> = {}, textMd: string | null = null, actor = 'runner') =>
  q(`insert into evolve_step_events (tenant_id, step_number, at, fn, actor, summary, text_md) values ($1, $2, $3, $4, $5, $6::jsonb, $7)`, [TENANT, n, at, fn, actor, JSON.stringify(summary), textMd]);

describe('step-state: the claimed requests (ruling R9)', () => {
  it('answers the claimed requests of the step, oldest claim first, with the claim time and no params; pending ones stay in requests', async () => {
    await create(901);
    await request('r-1', 901, 'F5', {});
    await request('r-2', 901, 'F3', { base: 'a'.repeat(40), n: 16 });
    await request('r-3', 901, 'F4', { model: false });
    await request('r-4', 901, 'F6', {});
    ok(await cli(['step-request'], { id: 'r-1', state: 'claimed' }));
    ok(await cli(['step-request'], { id: 'r-2', state: 'claimed' }));
    ok(await cli(['step-request'], { id: 'r-4', state: 'claimed' }));
    ok(await cli(['step-request'], { id: 'r-4', state: 'done' }));
    await q(`update evolve_step_requests set updated_at = '2026-12-10T08:00:00Z' where id = 'r-2'`);
    await q(`update evolve_step_requests set updated_at = '2026-12-10T09:30:00Z' where id = 'r-1'`);
    const s = ok(await cli(['step-state']));
    expect(s.claimed).toEqual([
      { id: 'r-2', fn: 'F3', claimedAt: '2026-12-10T08:00:00.000Z', phase: null, attempt: null },
      { id: 'r-1', fn: 'F5', claimedAt: '2026-12-10T09:30:00.000Z', phase: null, attempt: null },
    ]);
    expect(s.requests.map((x: { id: string }) => x.id)).toEqual(['r-3']);
    // a claimed request of another step is not answered
    await create(902);
    expect(ok(await cli(['step-state'])).claimed).toEqual([]);
  });

  it('a claimed request can be refused with the restart reason (claimed → refused)', async () => {
    await create(901);
    await request('r-1', 901, 'F5', {});
    ok(await cli(['step-request'], { id: 'r-1', state: 'claimed' }));
    ok(await cli(['step-request'], { id: 'r-1', state: 'refused', reason: 'the runner restarted while serving it' }));
    expect((await q(`select state, reason from evolve_step_requests where id = 'r-1'`)).rows[0]).toEqual({ state: 'refused', reason: 'the runner restarted while serving it' });
    expect(ok(await cli(['step-state'])).claimed).toEqual([]);
  });
});

describe('step-events (read only)', () => {
  it('reads stdin and is listed', async () => {
    expect(readsStdin(['step-events'])).toBe(true);
    expect((await cli(['no-such-command'])).out.detail).toMatch(/step-events/);
  });

  it('answers the step\'s events newest first with id, kind, at, actor and summary (no text body), and the first event\'s time', async () => {
    await create(901); await create(902);
    await event(901, 'F4', '2026-12-10T10:00:00Z', { model: true, ok: true, part: 1 }, '## a review text body');
    await event(901, 'F5', '2026-12-10T09:00:00Z', { stale: false, changed: true }, 'a line');
    await event(901, 'note', '2026-12-09T09:00:00Z', {}, 'a note', 'owner');
    await event(902, 'F4', '2026-12-10T11:00:00Z', { model: true });
    const r = ok(await cli(['step-events'], { number: 901 }));
    expect(r.firstAt).toBe('2026-12-09T09:00:00.000Z');
    expect(r.events.map((e: Record<string, unknown>) => [e.kind, e.at, e.actor, e.summary])).toEqual([
      ['F4', '2026-12-10T10:00:00.000Z', 'runner', { model: true, ok: true, part: 1 }],
      ['F5', '2026-12-10T09:00:00.000Z', 'runner', { stale: false, changed: true }],
      ['note', '2026-12-09T09:00:00.000Z', 'owner', {}],
    ]);
    for (const e of r.events as Record<string, unknown>[]) {
      expect(Object.keys(e).sort()).toEqual(['actor', 'at', 'id', 'kind', 'summary']);
      expect(typeof e.id).toBe('string');
      expect(e.id).toMatch(/^\d+$/);
    }
    expect(JSON.stringify(r)).not.toMatch(/review text body|a line|a note/);
  });

  it('filters by kind and since (at or after); the first event\'s time ignores both filters', async () => {
    await create(901);
    await event(901, 'F4', '2026-12-09T23:59:59Z', { model: true });
    await event(901, 'F4', '2026-12-10T00:00:00Z', { model: true });
    await event(901, 'F4', '2026-12-10T05:00:00Z', { model: false, refused: 'perDay' });
    await event(901, 'F5', '2026-12-10T06:00:00Z', {});
    const r = ok(await cli(['step-events'], { number: 901, kind: 'F4', since: '2026-12-10T00:00:00.000Z' }));
    expect(r.events.map((e: Record<string, unknown>) => [e.kind, e.at])).toEqual([['F4', '2026-12-10T05:00:00.000Z'], ['F4', '2026-12-10T00:00:00.000Z']]);
    expect(r.firstAt).toBe('2026-12-09T23:59:59.000Z');
    expect(ok(await cli(['step-events'], { number: 901, kind: 'F2' }))).toEqual({ events: [], firstAt: '2026-12-09T23:59:59.000Z' });
  });

  it('answers at most 500 events, the newest', async () => {
    await create(901);
    await q(`insert into evolve_step_events (tenant_id, step_number, at, fn, actor, summary)
      select $1, 901, timestamptz '2026-12-01T00:00:00Z' + (g * interval '1 minute'), 'F5', 'runner', '{}'::jsonb from generate_series(1, 510) g`, [TENANT]);
    const r = ok(await cli(['step-events'], { number: 901 }));
    expect(r.events).toHaveLength(500);
    expect(r.events[0].at).toBe(new Date(Date.parse('2026-12-01T00:00:00Z') + 510 * 60_000).toISOString());
    expect(r.events[499].at).toBe(new Date(Date.parse('2026-12-01T00:00:00Z') + 11 * 60_000).toISOString());
    expect(r.firstAt).toBe(new Date(Date.parse('2026-12-01T00:00:00Z') + 60_000).toISOString());
  });

  it('no events: an empty list and firstAt null; an unknown step is exit 1 no_such_step; bad input is exit 2', async () => {
    await create(901);
    expect(ok(await cli(['step-events'], { number: 901 }))).toEqual({ events: [], firstAt: null });
    expect(await cli(['step-events'], { number: 950 })).toEqual({ code: 1, out: { error: 'no_such_step' } });
    for (const bad of [{ number: 0 }, { number: 901, kind: 'F9' }, { number: 901, since: 'yesterday' }, { number: 901, since: '2026-12-10T00:00:00Z' }, { number: 901, since: '2026-12-10' },
      { number: 901, since: '2026-12-10T00:00:00.000+01:00' }, { number: 901, since: '2026-02-30T00:00:00.000Z' }, { number: 901, since: 'Thu, 10 Dec 2026 00:00:00 GMT' }, { number: 901, extra: 1 }, { number: '901' }, {}]) {
      expect((await cli(['step-events'], bad)).code, JSON.stringify(bad)).toBe(2);
    }
    // review M10: the strict form is accepted
    expect(ok(await cli(['step-events'], { number: 901, since: '2026-12-10T00:00:00.000Z' }))).toEqual({ events: [], firstAt: null });
    // a refusal text never quotes the input
    const r = await cli(['step-events'], { number: 901, kind: 'M-9001 t901' });
    expect(JSON.stringify(r.out)).not.toMatch(/t901|M-9001/);
  });
});
