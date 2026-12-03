// api mode: a failed first read is never shown as "there are none". When the version-proposals or mentoring-plans read
// fails and no data was loaded, the panel shows only its "not loaded" alert with Retry, not the empty state beside it.
// 1. Agents > Development: GET /version-proposals and GET /mentoring answer 500 while their flag is set. Each panel shows
//    its alert with Retry and none of 'No version proposals…' / 'No active mentoring plan'. Each flag is cleared just
//    before its Retry click; the real list then shows (the plan this script created, and the server's proposals).
// 2. Agent profile > Mentoring: GET /agents/coder-01/mentoring answers 500 while its flag is set: the alert with Retry
//    shows, no 'No active mentoring plan' and no 'No closed plans yet'. After Retry the real plan shows.
// Mocked failures hold until the Retry click (StrictMode runs effects twice). Only Luca signs in (through _session.mjs),
// and the one write goes through that page session.
// Run: ./scripts/api-e2e.sh api-proposals-mentoring-empty-on-error.mjs  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };
const A = 'coder-01';
const DEV = '/operations?tab=agents&sub=development';
const NO_PROPOSALS = /No version proposals/;
const NO_PLAN = /No active mentoring plan/;

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // a real active plan for A, so "the real content" after Retry is a plan card (through the signed-in page session)
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  const reevalOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  await p.request.post(base + `/api/v1/agents/${A}/mentoring`, {
    headers: { 'x-csrf': csrf, 'idempotency-key': `empty-on-error-${Date.now()}` },
    data: { mentorId: 'mentor-01', skill: 'Empty-on-error skill', milestones: ['First milestone'], reevalOn },
  });
  const plans = (await (await p.request.get(base + `/api/v1/agents/${A}/mentoring`)).json()).plans ?? [];
  const plan = plans.find((x) => x.status === 'active');
  check('an active mentoring plan exists for the agent', !!plan, JSON.stringify(plans.map((x) => x.status)));

  const flags = { vp: true, mp: true, agentMp: true };
  const served = { vp: 0, mp: 0, agentMp: 0 };
  const failWhile = (key) => (route) => {
    if (route.request().method() !== 'GET' || !flags[key]) return route.continue();
    served[key]++; return route.fulfill(FAIL);
  };
  await p.route(/\/api\/v1\/version-proposals(\?|$)/, failWhile('vp'));
  await p.route(/\/api\/v1\/mentoring(\?|$)/, failWhile('mp'));
  await p.route(new RegExp(`/api/v1/agents/${A}/mentoring(\\?|$)`), failWhile('agentMp'));

  // ---- 1. Agents > Development ----
  await p.goto(base + DEV, { waitUntil: 'domcontentloaded' });
  await settle(p);
  const vpPanel = p.locator('[data-dev-proposals]');
  const vpList = vpPanel.locator('[data-version-proposals]');
  const vpAlert = vpPanel.locator('[role=alert]').filter({ hasText: 'Version proposals not loaded' });
  const mpPanel = p.locator('[data-dev-mentoring]');
  const mpAlert = mpPanel.locator('[role=alert]').filter({ hasText: 'Mentoring plans not loaded' });

  check('Development: the "Version proposals not loaded" alert shows', await until(async () => (await vpAlert.count()) === 1, 15000));
  check('Development: the proposals alert has Retry', (await vpAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('Development: the proposals list says error', (await vpList.getAttribute('data-version-proposals')) === 'error');
  check('Development: no "No version proposals…" text while the read failed', (await vpPanel.getByText(NO_PROPOSALS).count()) === 0);
  check('Development: the "Mentoring plans not loaded" alert shows', await until(async () => (await mpAlert.count()) === 1, 15000));
  check('Development: the mentoring alert has Retry', (await mpAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('Development: the mentoring panel says error', (await mpPanel.getAttribute('data-dev-mentoring')) === 'error');
  check('Development: no "No active mentoring plan" text while the read failed', (await mpPanel.getByText(NO_PLAN).count()) === 0);
  check('Development: the mocked failures were served', served.vp > 0 && served.mp > 0, JSON.stringify(served));

  flags.vp = false;
  await vpAlert.getByRole('button', { name: 'Retry' }).click();
  check('Development: after Retry the proposals list is ready', await until(async () => (await vpList.getAttribute('data-version-proposals')) === 'ready', 10000));
  check('Development: the proposals alert is gone', (await vpAlert.count()) === 0);
  const real = (await (await p.request.get(base + '/api/v1/version-proposals')).json()).proposals ?? [];
  const pending = real.filter((x) => x.status === 'pending').length;
  check('Development: the server\'s proposals show (pending filter)', await until(async () => (pending
    ? (await vpPanel.locator('[data-version-proposal]').count()) === pending
    : (await vpPanel.getByText('No version proposals waiting').count()) === 1), 10000), `${pending} pending`);

  flags.mp = false;
  await mpAlert.getByRole('button', { name: 'Retry' }).click();
  check('Development: after Retry the mentoring panel is ready', await until(async () => (await mpPanel.getAttribute('data-dev-mentoring')) === 'ready', 10000));
  check('Development: the mentoring alert is gone', (await mpAlert.count()) === 0);
  check('Development: the real plan shows after Retry', !!plan && await until(async () => (await mpPanel.locator(`[data-mentoring-plan="${plan.id}"]`).count()) === 1, 10000));
  check('Development: no "No active mentoring plan" text beside the plan', (await mpPanel.getByText(NO_PLAN).count()) === 0);

  // ---- 2. Agent profile > Mentoring ----
  await p.goto(base + `/agents/${A}?tab=mentoring`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  const tab = p.locator('[data-mentoring]');
  const tabAlert = tab.locator('[role=alert]').filter({ hasText: 'Mentoring plans not loaded' });
  check('Agent tab: the "Mentoring plans not loaded" alert shows', await until(async () => (await tabAlert.count()) === 1, 15000));
  check('Agent tab: the alert has Retry', (await tabAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('Agent tab: the tab says error', (await tab.getAttribute('data-mentoring')) === 'error');
  check('Agent tab: no "No active mentoring plan" text while the read failed', (await tab.getByText(NO_PLAN).count()) === 0);
  check('Agent tab: no "No closed plans yet" text while the read failed', (await tab.getByText('No closed plans yet.').count()) === 0);
  check('Agent tab: the mocked failure was served', served.agentMp > 0, `${served.agentMp} served`);

  flags.agentMp = false;
  await tabAlert.getByRole('button', { name: 'Retry' }).click();
  check('Agent tab: after Retry the tab is ready', await until(async () => (await tab.getAttribute('data-mentoring')) === 'ready', 10000));
  check('Agent tab: the alert is gone', (await tabAlert.count()) === 0);
  check('Agent tab: the real plan shows after Retry', !!plan && await until(async () => (await tab.locator(`[data-mentoring-plan="${plan.id}"]`).count()) === 1, 10000));
  check('Agent tab: no "No active mentoring plan" text beside the plan', (await tab.getByText(NO_PLAN).count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
