// api mode: a failed change-plan refresh on a proposal whose last good read had no plan must not say "No change plan recorded".
// It shows only the role=alert [data-plan-stale] line with Retry and a neutral line saying the plan could not be confirmed.
// 1. Luca (administrator) creates a pending org proposal without a change plan through the page session; Agents > Proposals
//    shows "No change plan recorded" ([data-plan-state="none"]).
// 2. GET .../proposals/<id>/plan answers 500 while a flag is set; a second proposal (a real org.* event) bumps a refresh.
//    The stale alert with Retry shows, [data-plan-state="none"] is gone, a neutral "could not be confirmed" line shows.
// 3. The flag is cleared just before the Retry click; the alert goes and [data-plan-state="none"] is back.
// Mocked failures hold until the Retry click (StrictMode runs effects twice). Only Luca signs in (through _session.mjs),
// and the writes go through that page session.
// Run: ./scripts/api-e2e.sh api-plan-stale-none.mjs  (the base URL comes from _base.mjs)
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

  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  let k = 0;
  const write = async (method, path, data) => {
    const r = await p.request.fetch(base + '/api/v1' + path, { method, data, headers: { 'x-csrf': csrf, 'idempotency-key': `plan-stale-none-${Date.now()}-${k++}` } });
    return { status: r.status(), body: await r.json().catch(() => ({})) };
  };
  const g = await (await p.request.get(base + '/api/v1/organization/graph')).json();
  const moved = (sub, sup) => g.edges.map((e) => (e.subordinateId === sub ? { ...e, supervisorId: sup } : e));
  const mk = async (title, edges) => (await write('POST', '/organization/proposals', { title, why: '', baseRevision: g.revision.seq, edges, baseline: 'No change: keep today\'s reporting lines as they are.', expectedCost: 'One extra hop for escalations from the moved agent.' })).body.proposal;
  const P1 = await mk('Tester under Ops (no plan, stale)', moved('tester-01', 'ops-01'));
  check('a pending proposal without a plan was created', !!P1?.id, JSON.stringify(P1 ?? null).slice(0, 160));
  if (!P1?.id) throw new Error('no proposal to test with');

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
  const none = card.locator('[data-plan-state="none"]');
  const unconfirmed = card.locator('[data-plan-state="unconfirmed"]');
  const stale = card.locator('[data-plan-stale]');
  const notLoaded = card.locator('[data-plan-state="error"]');
  check('the proposal card shows', await until(async () => (await card.count()) === 1, 15000));
  check('"No change plan recorded" shows before a failure', await until(async () => (await none.count()) === 1, 10000));
  check('no stale alert before a failure', (await stale.count()) === 0);

  // fail the plan read, then trigger a refresh with a real org.* event (a second proposal)
  failing = true;
  const before = served.fail;
  const P2 = await mk('Coder under Ops (refresh trigger)', moved('coder-01', 'ops-01'));
  check('a second proposal was created (refresh trigger)', !!P2?.id);
  check('the refresh got the mocked failure', await until(async () => served.fail > before, 10000), String(served.fail));
  check('the stale alert is visible', await until(async () => (await stale.count()) === 1 && (await stale.isVisible()), 10000));
  check('the alert has role=alert', (await stale.getAttribute('role')) === 'alert');
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has Retry', (await retry.count()) === 1);
  check('[data-plan-state=none] is absent', (await none.count()) === 0);
  check('no "No change plan recorded" text in the card', !/No change plan recorded/.test(await card.innerText()));
  check('a neutral "could not be confirmed" line shows', (await unconfirmed.count()) === 1 && /could not be confirmed/.test(await unconfirmed.innerText()));
  check('no "change plan was not loaded" alert', (await notLoaded.count()) === 0);

  failing = false;
  const okBefore = served.ok;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served.ok > okBefore, 5000, 25), String(served.ok));
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry [data-plan-state=none] is back', await until(async () => (await none.count()) === 1, 10000));
  check('after Retry the neutral line is gone', (await unconfirmed.count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
