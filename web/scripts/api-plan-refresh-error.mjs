// api mode: a failed change-plan refresh keeps the plan shown. A failed first read says "The change plan was not loaded";
// a failed refresh with a plan already shown keeps the plan facts and adds a role=alert [data-plan-stale] line saying the
// plan may be out of date, with the error and Retry.
// 1. Luca (administrator) creates a pending org proposal with a change plan through the page session; Agents > Proposals
//    shows its Change plan section.
// 2. GET .../proposals/<id>/plan answers 500 while a flag is set; a second proposal (a real org.* event) bumps a refresh.
//    The plan facts and sha stay, the "out of date" alert with Retry shows, and no "not loaded" alert.
// 3. The flag is cleared just before the Retry click; the alert goes and the plan is still shown.
// Mocked failures hold until the Retry click (StrictMode runs effects twice). Only Luca signs in (through _session.mjs),
// and the writes go through that page session.
// Run: ./scripts/api-e2e.sh api-plan-refresh-error.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // a pending proposal with a change plan (through the signed-in page session)
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  let k = 0;
  const write = async (method, path, data) => {
    const r = await p.request.fetch(base + '/api/v1' + path, { method, data, headers: { 'x-csrf': csrf, 'idempotency-key': `plan-refresh-${Date.now()}-${k++}` } });
    return { status: r.status(), body: await r.json().catch(() => ({})) };
  };
  const g = await (await p.request.get(base + '/api/v1/organization/graph')).json();
  const moved = (sub, sup) => g.edges.map((e) => (e.subordinateId === sub ? { ...e, supervisorId: sup } : e));
  const mk = async (title, edges) => (await write('POST', '/organization/proposals', { title, why: '', baseRevision: g.revision.seq, edges, baseline: 'No change: keep today\'s reporting lines as they are.', expectedCost: 'One extra hop for escalations from the moved agent.' })).body.proposal;
  const P1 = await mk('Tester under Ops (plan refresh)', moved('tester-01', 'ops-01'));
  check('a pending proposal was created', !!P1?.id, JSON.stringify(P1 ?? null).slice(0, 160));
  if (!P1?.id) throw new Error('no proposal to test with');
  const PLAN = { primary: { metric: 'scorecard.tasks_verified_by_review', direction: 'up', margin: 5 }, minN: 3, windowDays: 14, guardrails: [], why: 'Plan refresh check: count reviews before and after the move.' };
  const put = await write('PUT', `/organization/proposals/${P1.id}/plan`, PLAN);
  const sha = put.body.sha;
  check('a change plan was set on it', put.status === 200 && /^[0-9a-f]{64}$/.test(sha ?? ''), String(put.status));

  let failing = false;
  const served = { fail: 0, ok: 0 };
  await p.route(new RegExp(`/api/v1/organization/proposals/${P1.id}/plan(\\?|$)`), (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { served.fail++; return route.fulfill(FAIL); }
    served.ok++; return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const card = p.locator(`[data-proposal="${P1.id}"]`);
  const section = card.locator('[data-plan-state="plan"]');
  const shaEl = card.locator(`[data-plan-sha="${sha}"]`);
  const why = card.locator('[data-plan-why]');
  const stale = card.locator('[data-plan-stale]');
  const notLoaded = card.locator('[data-plan-state="error"]');
  check('the proposal card shows', await until(async () => (await card.count()) === 1, 15000));
  check('the change plan loads (section, sha, why)', await until(async () => (await section.count()) === 1 && (await shaEl.count()) === 1 && (await why.count()) === 1, 10000));
  check('no stale alert before a failure', (await stale.count()) === 0);

  // fail the plan read, then trigger a refresh with a real org.* event (a second proposal)
  failing = true;
  const before = served.fail;
  const P2 = await mk('Coder under Ops (refresh trigger)', moved('coder-01', 'ops-01'));
  check('a second proposal was created (refresh trigger)', !!P2?.id);
  check('the refresh got the mocked failure', await until(async () => served.fail > before, 10000), String(served.fail));
  check('an "out of date" alert appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.innerText()).trim();
  check('the alert has role=alert', (await stale.getAttribute('role')) === 'alert');
  check('the alert says the plan may be out of date, with the error', /out of date/.test(text) && /could not do that right now/.test(text), text);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has Retry', (await retry.count()) === 1);
  check('no "change plan was not loaded" alert', (await notLoaded.count()) === 0);
  check('the plan facts stay shown (section, sha, why)', (await section.count()) === 1 && (await shaEl.count()) === 1 && (await why.count()) === 1);

  failing = false;
  const okBefore = served.ok;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served.ok > okBefore, 5000, 25), String(served.ok));
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry no plan alert is left', (await notLoaded.count()) === 0);
  check('after Retry the plan is shown', (await section.count()) === 1 && (await shaEl.count()) === 1);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
