// api mode: a failed mentoring refresh does not show "No active mentoring plan" and turns off "Start a plan".
// Agent profile > Mentoring for coder-01, which has no active plan: the tab first shows the empty state and an enabled
// "Start a plan". Then GET /agents/coder-01/mentoring answers 500 while a flag is set, and a real plan recorded for
// another agent (mentee mentor-01, through the page session) sends a mentoring.* event that re-reads the tab. The stale
// alert [data-mentoring-stale] with Retry shows, "No active mentoring plan" is gone and "Start a plan" is disabled with a
// title saying the plans may be out of date. The flag is cleared just before the Retry click: the empty state is back and
// the button is enabled again.
// Mocked failures hold until the Retry click (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-mentoring-stale-empty.mjs  (the base URL comes from _base.mjs)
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
const A = 'coder-01';     // the agent whose tab is shown: no active plan
const OTHER = 'mentor-01'; // a plan recorded for this agent only triggers the re-read
const NO_PLAN = /No active mentoring plan/;

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const before = (await (await p.request.get(base + `/api/v1/agents/${A}/mentoring`)).json()).plans ?? [];
  check('the agent has no active mentoring plan', !before.some((x) => x.status === 'active'), JSON.stringify(before.map((x) => x.status)));

  const flags = { agentMp: false };
  const served = { agentMp: 0, ok: 0 };
  await p.route(new RegExp(`/api/v1/agents/${A}/mentoring(\\?|$)`), (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (flags.agentMp) { served.agentMp++; return route.fulfill(FAIL); }
    served.ok++; return route.continue();
  });

  await p.goto(base + `/agents/${A}?tab=mentoring`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  const tab = p.locator('[data-mentoring]');
  const start = tab.getByRole('button', { name: 'Start a plan', exact: true });
  const stale = tab.locator('[data-mentoring-stale]');
  const empty = () => tab.getByText(NO_PLAN).count();

  check('the tab is ready', await until(async () => (await tab.getAttribute('data-mentoring')) === 'ready', 15000));
  check('"No active mentoring plan" shows', await until(async () => (await empty()) >= 1, 10000));
  check('"Start a plan" starts enabled', await until(async () => await start.isEnabled(), 5000));
  check('no stale alert before a failure', (await stale.count()) === 0);

  // fail the tab's reads from now on, then record a real plan for another agent: its mentoring.* event re-reads the tab
  flags.agentMp = true;
  const failedBefore = served.agentMp;
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  const reevalOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const made = await p.request.post(base + `/api/v1/agents/${OTHER}/mentoring`, {
    headers: { 'x-csrf': csrf, 'idempotency-key': `stale-empty-${Date.now()}` },
    data: { mentorId: A, skill: 'Stale-empty skill', milestones: ['First milestone'], reevalOn },
  });
  check('a plan for another agent was recorded (it triggers the re-read)', made.ok(), String(made.status()));
  check('the re-read got the mocked failure', await until(async () => served.agentMp > failedBefore, 15000), String(served.agentMp));
  check('the stale alert shows', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.innerText()).trim();
  check('the alert has role=alert and says the plans may be out of date', (await stale.getAttribute('role')) === 'alert' && /may be out of date/.test(text), text);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has Retry', (await retry.count()) === 1);
  check('the tab stays ready (plans were loaded)', (await tab.getAttribute('data-mentoring')) === 'ready');
  check('"No active mentoring plan" is not shown beside the stale alert', await until(async () => (await empty()) === 0, 5000));
  check('"Start a plan" is disabled', await until(async () => await start.isDisabled(), 5000));
  check('"Start a plan" says the plans may be out of date', /may be out of date/.test((await start.getAttribute('title')) ?? ''), String(await start.getAttribute('title')));

  flags.agentMp = false;
  const okBefore = served.ok;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served.ok > okBefore, 5000, 25), String(served.ok));
  check('after Retry the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry "No active mentoring plan" is back', await until(async () => (await empty()) >= 1, 10000));
  check('after Retry "Start a plan" is enabled', await until(async () => await start.isEnabled(), 5000));
  check('after Retry no alert is left in the tab', (await tab.getByRole('alert').count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
