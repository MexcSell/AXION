// api mode: a failed mentoring refresh keeps the plans shown. A failed first read says "Mentoring plans not loaded"; a
// failed refresh with plans already shown says they may be out of date, with Retry, and blocks milestone ticks,
// Complete and Cancel until a read succeeds.
// 1. Agent profile > Mentoring: the tab loads an active plan; then GET /agents/:id/mentoring answers 500 while a flag is
//    set and a milestone tick (POST mocked to succeed) bumps a refresh. The plan card stays, a role=alert
//    [data-mentoring-stale] "may be out of date" with Retry shows (not "not loaded"), the milestone, Complete and Cancel
//    buttons are disabled. The flag is cleared just before the Retry click; the alert goes and the buttons are enabled.
// 2. Agents > Development: the same for GET /mentoring and the list of active plans.
// Mocked failures hold until the Retry click (StrictMode runs effects twice). Only Luca signs in (through _session.mjs),
// and the one real write goes through that page session.
// Run: ./scripts/api-e2e.sh api-mentoring-refresh-error.mjs  (the base URL comes from _base.mjs)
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
const A = 'coder-01';

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // a real active plan for A with open milestones (through the signed-in page session)
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  const reevalOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  await p.request.post(base + `/api/v1/agents/${A}/mentoring`, {
    headers: { 'x-csrf': csrf, 'idempotency-key': `refresh-error-${Date.now()}` },
    data: { mentorId: 'mentor-01', skill: 'Refresh-error skill', milestones: ['First milestone', 'Second milestone'], reevalOn },
  });
  const plans = (await (await p.request.get(base + `/api/v1/agents/${A}/mentoring`)).json()).plans ?? [];
  const plan = plans.find((x) => x.status === 'active');
  const open = plan?.milestones?.find((m) => !m.doneAt);
  check('an active mentoring plan with an open milestone exists for the agent', !!plan && !!open, JSON.stringify(plans.map((x) => x.status)));
  if (!plan || !open) throw new Error('no plan to test with');

  const flags = { agentMp: false, mp: false };
  const served = { agentMp: 0, mp: 0, ok: 0, ticks: 0 };
  const failWhile = (key) => (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (flags[key]) { served[key]++; return route.fulfill(FAIL); }
    served.ok++; return route.continue();
  };
  await p.route(new RegExp(`/api/v1/agents/${A}/mentoring(\\?|$)`), failWhile('agentMp'));
  await p.route(/\/api\/v1\/mentoring(\?|$)/, failWhile('mp'));
  // the tick is mocked to succeed without changing the record: it only bumps the refresh
  await p.route(/\/api\/v1\/mentoring\/[^/]+\/milestones\/[^/]+\/done(\?|$)/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    served.ticks++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plan }) });
  });

  const exercise = async (label, scope, readyAttr, key) => {
    const card = scope.locator(`[data-mentoring-plan="${plan.id}"]`);
    const tick = card.getByRole('button', { name: new RegExp(`^Mark milestone ${open.seq} done`) });
    const complete = card.getByRole('button', { name: 'Complete', exact: true });
    const cancel = card.getByRole('button', { name: 'Cancel plan', exact: true });
    const stale = scope.locator('[data-mentoring-stale]');
    const notLoaded = scope.locator('[role=alert]').filter({ hasText: 'Mentoring plans not loaded' });

    check(`${label}: the plan card shows`, await until(async () => (await card.count()) === 1, 15000));
    check(`${label}: milestone and Complete start enabled`, await until(async () => (await tick.isEnabled()) && (await complete.isEnabled()), 5000));
    check(`${label}: no stale alert before a failure`, (await stale.count()) === 0);

    flags[key] = true;
    const before = served[key];
    await tick.click();
    check(`${label}: the tick write was sent`, await until(async () => served.ticks > 0, 5000), String(served.ticks));
    check(`${label}: the bumped refresh got the mocked failure`, await until(async () => served[key] > before, 10000), String(served[key]));
    check(`${label}: a "may be out of date" alert appears`, await until(async () => (await stale.count()) === 1, 10000));
    const text = (await stale.innerText()).trim();
    check(`${label}: the alert has role=alert`, (await stale.getAttribute('role')) === 'alert');
    check(`${label}: the alert says the plans may be out of date, with the error`, /may be out of date/.test(text) && text.includes('mocked failure'), text);
    const retry = stale.getByRole('button', { name: 'Retry' });
    check(`${label}: the alert has Retry`, (await retry.count()) === 1);
    check(`${label}: no "Mentoring plans not loaded" alert`, (await notLoaded.count()) === 0);
    check(`${label}: the plan card stays`, (await card.count()) === 1);
    check(`${label}: the panel is not in the error state`, (await scope.getAttribute(readyAttr)) === 'ready', String(await scope.getAttribute(readyAttr)));
    check(`${label}: the milestone button is disabled`, await until(async () => await tick.isDisabled(), 5000));
    check(`${label}: Complete is disabled`, await complete.isDisabled());
    check(`${label}: Cancel plan is disabled`, await cancel.isDisabled());

    flags[key] = false;
    const okBefore = served.ok;
    await retry.click();
    check(`${label}: the Retry click sends the read`, await until(async () => served.ok > okBefore, 5000, 25), String(served.ok));
    check(`${label}: after Retry the alert is gone`, await until(async () => (await stale.count()) === 0, 10000));
    check(`${label}: after Retry no alert is left`, (await scope.getByRole('alert').count()) === 0);
    check(`${label}: after Retry the plan card is shown`, (await card.count()) === 1);
    check(`${label}: after Retry milestone, Complete and Cancel are enabled`, await until(async () => (await tick.isEnabled()) && (await complete.isEnabled()) && (await cancel.isEnabled()), 5000));
  };

  // ---- 1. Agent profile > Mentoring ----
  await p.goto(base + `/agents/${A}?tab=mentoring`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  await exercise('Agent tab', p.locator('[data-mentoring]'), 'data-mentoring', 'agentMp');

  // ---- 2. Agents > Development ----
  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await exercise('Development', p.locator('[data-dev-mentoring]'), 'data-dev-mentoring', 'mp');

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
