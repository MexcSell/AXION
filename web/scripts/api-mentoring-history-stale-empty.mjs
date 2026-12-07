// api mode: the Mentoring tab's History panel says "No closed plans yet." only when the plans loaded and the last read
// succeeded. Agent profile > Mentoring for coder-01, which has no closed plans:
// 1. the first read of GET /agents/coder-01/mentoring is held: while the tab loads, "No closed plans yet." is absent;
// 2. once loaded, "No closed plans yet." shows;
// 3. the tab's reads answer 500 while a flag is set, and a real plan recorded for another agent (mentee mentor-01, through
//    the page session) sends a mentoring.* event that re-reads the tab: the stale alert [data-mentoring-stale] (role=alert)
//    shows, "No closed plans yet." is absent and "Could not confirm closed plans." shows instead;
// 4. the flag is cleared just before the Retry click: "No closed plans yet." is back.
// Mocked failures hold until the Retry click (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-mentoring-history-stale-empty.mjs  (the base URL comes from _base.mjs)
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
const A = 'coder-01';     // the agent whose tab is shown: no closed plans
const OTHER = 'mentor-01'; // a plan recorded for this agent only triggers the re-read
const NONE = /No closed plans yet\./;
const UNCONFIRMED = /Could not confirm closed plans/;

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const before = (await (await p.request.get(base + `/api/v1/agents/${A}/mentoring`)).json()).plans ?? [];
  check('the agent has no closed mentoring plans', !before.some((x) => x.status !== 'active'), JSON.stringify(before.map((x) => x.status)));

  const flags = { hold: true, fail: false };
  const held = [];
  const served = { held: 0, fail: 0, ok: 0 };
  await p.route(new RegExp(`/api/v1/agents/${A}/mentoring(\\?|$)`), (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (flags.hold) { served.held++; held.push(route); return; }
    if (flags.fail) { served.fail++; return route.fulfill(FAIL); }
    served.ok++; return route.continue();
  });

  await p.goto(base + `/agents/${A}?tab=mentoring`, { waitUntil: 'domcontentloaded' });
  const tab = p.locator('[data-mentoring]');
  const history = tab.locator('[data-history]');
  const none = () => tab.getByText(NONE).count();
  const unconfirmed = () => tab.getByText(UNCONFIRMED).count();
  const stale = tab.locator('[data-mentoring-stale]');

  // 1. the first read is held: loading, and no "none" line
  check('the first read is held', await until(async () => served.held > 0, 15000), String(served.held));
  check('the tab is loading', await until(async () => (await tab.getAttribute('data-mentoring')) === 'loading', 10000));
  await new Promise((r) => setTimeout(r, 400));
  check('"No closed plans yet." is absent while loading', (await none()) === 0);
  check('"Could not confirm closed plans" is absent while loading', (await unconfirmed()) === 0);

  // 2. release the held reads: the real empty state shows
  flags.hold = false;
  for (const r of held.splice(0)) await r.continue().catch(() => { /* page may have re-requested */ });
  await settle(p);
  check('the tab is ready', await until(async () => (await tab.getAttribute('data-mentoring')) === 'ready', 15000));
  check('"No closed plans yet." shows once loaded', await until(async () => (await none()) === 1, 10000));
  check('no stale alert before a failure', (await stale.count()) === 0);

  // 3. fail the tab's reads from now on, then record a real plan for another agent: its mentoring.* event re-reads the tab
  flags.fail = true;
  const failedBefore = served.fail;
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  const reevalOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const made = await p.request.post(base + `/api/v1/agents/${OTHER}/mentoring`, {
    headers: { 'x-csrf': csrf, 'idempotency-key': `history-stale-empty-${Date.now()}` },
    data: { mentorId: A, skill: 'History stale-empty skill', milestones: ['First milestone'], reevalOn },
  });
  check('a plan for another agent was recorded (it triggers the re-read)', made.ok(), String(made.status()));
  check('the re-read got the mocked failure', await until(async () => served.fail > failedBefore, 15000), String(served.fail));
  check('the stale alert shows', await until(async () => (await stale.count()) === 1, 10000));
  check('the stale alert has role=alert', (await stale.getAttribute('role')) === 'alert');
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has Retry', (await retry.count()) === 1);
  check('"No closed plans yet." is absent beside the stale alert', await until(async () => (await none()) === 0, 5000));
  check('"Could not confirm closed plans" shows instead', await until(async () => (await unconfirmed()) === 1, 5000));
  check('the history marker is not "empty"', (await history.getAttribute('data-history')) !== 'empty', String(await history.getAttribute('data-history')));

  // 4. clear the flag just before Retry: the real state is back
  flags.fail = false;
  const okBefore = served.ok;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served.ok > okBefore, 5000, 25), String(served.ok));
  check('after Retry the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry "No closed plans yet." shows', await until(async () => (await none()) === 1, 10000));
  check('after Retry "Could not confirm closed plans" is gone', (await unconfirmed()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
