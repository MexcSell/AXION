import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { makeTestApp, withAdmin, type TestApp, type Browser } from './helpers.ts';
import type { SourceRef } from '../../shared/contracts/src/index.ts';

// The ACTIVE_CAP_REACHED refusal on lesson accept counts the active items with correct wording for one and for many.
let t: TestApp;
let A: Browser, B: Browser, M: Browser;
let n = 0;
const key = () => ({ 'idempotency-key': 'pbplural' + n++ });
const SRC: SourceRef[] = [{ kind: 'review', id: 'REV-7' }];
const topics = ['linters', 'screenshots', 'retries', 'timeouts', 'selectors', 'headings'];
const propose = async (agent: string, i: number) => (await M.req('POST', `/agents/${agent}/lessons`, { text: `Always check ${topics[i]} number ${n++} first`, sources: SRC }, key())).body.lesson.id as string;
const book = async (agent: string) => (await A.req('GET', `/agents/${agent}/playbook`)).body.playbook as { version: number; items: unknown[] };
const accept = async (by: Browser, id: string, agent: string) => by.req('POST', `/lessons/${id}/decision`, { decision: 'accept', baseVersion: (await book(agent)).version });

beforeAll(async () => {
  t = await makeTestApp({ staffingStepMs: 3_600_000, conversationSimMs: 3_600_000, playbookActiveCap: 1, writeLimits: { proposals: { max: 1000, windowMs: 60_000 } } } as any);
  const w = await withAdmin(t.app);
  A = w.admin;
  const b = await w.member('Bea'); B = b.b;
  expect((await A.req('PATCH', `/users/${b.id}`, { role: 'admin' })).status).toBe(200);
  M = (await w.member('Mia')).b;
});
afterAll(async () => { await t.close(); });

describe('ACTIVE_CAP_REACHED wording', () => {
  it('with cap 1 and one active item the refusal says "1 active item"', async () => {
    t.app.cfg.playbookActiveCap = 1;
    expect((await accept(B, await propose('coder-01', 0), 'coder-01')).status).toBe(200);
    const r = await accept(B, await propose('coder-01', 1), 'coder-01');
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ACTIVE_CAP_REACHED');
    expect(r.body.message).toContain('holds 1 active item and');
    expect(r.body.message).not.toContain('1 active items');
    expect(r.body.message).toContain('the cap is 1');
  });

  it('with cap 2 and two active items the refusal still says "2 active items"', async () => {
    t.app.cfg.playbookActiveCap = 2;
    for (let i = 0; i < 2; i++) expect((await accept(B, await propose('writer-01', i), 'writer-01')).status).toBe(200);
    const r = await accept(B, await propose('writer-01', 2), 'writer-01');
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('ACTIVE_CAP_REACHED');
    expect(r.body.message).toContain('holds 2 active items and the cap is 2');
  });
});
