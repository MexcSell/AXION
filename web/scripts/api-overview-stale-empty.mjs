// api mode: the Overview Approval Queue (Pulse) and "Latest mission activity" (Activity) with zero missions, when a later
// missions snapshot reload (GET /missions) fails after a good load. Both panels then show their "may be out of date" alert
// ([data-approvals-stale], [data-activity-stale]) with Retry, and must NOT show "Nothing waiting" or
// "No mission activity has been recorded." beside it. Retry with the read restored brings both empty messages back.
// GET /missions is answered by the script with an empty list, so "zero missions" does not depend on the seed. The reload is
// started with loadSnapshot from the test hook (as the event stream does on a reconnect); the failure holds until just
// before the Retry click (StrictMode runs effects twice in dev). Tabs are switched by clicking, so the loaded data is kept.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-overview-stale-empty.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let phase = 'ok', failed = 0, through = 0;
  await p.route(LIST, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    if (phase === 'again') through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ missions: [] }) }).catch(() => {});
  });

  await p.goto(base + '/overview?tab=pulse', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the snapshot loads', await until(async () => p.evaluate(() => !!window.__axion?.data?.getState().loaded && typeof window.__axion?.loadSnapshot === 'function'), 15000));

  const panelOf = (title) => p.locator('.panel', { has: p.locator('h2.panel-title', { hasText: title }) });
  const apprPanel = panelOf('Approval Queue');
  const actPanel = panelOf('Latest mission activity');
  const nothing = apprPanel.getByText('Nothing waiting', { exact: true });
  const noActivity = actPanel.getByText('No mission activity has been recorded.', { exact: true });
  const apprStale = p.locator('[data-approvals-stale]');
  const actStale = p.locator('[data-activity-stale]');
  const tab = (key) => p.locator(`[role=tab][data-tab="${key}"]`);

  // good load, zero missions: both empty messages are shown
  check('Pulse: "Nothing waiting" after the good load', await until(async () => (await nothing.count()) === 1 && await nothing.isVisible(), 15000));
  await tab('Activity').click();
  check('Activity: "No mission activity has been recorded." after the good load', await until(async () => (await noActivity.count()) === 1 && await noActivity.isVisible(), 10000));

  // a reload that fails: the older (empty) data is kept, the state is stale
  phase = 'fail';
  await p.evaluate(() => window.__axion.loadSnapshot().catch(() => undefined));
  check('the reload was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('Activity: the stale alert is visible', await until(async () => (await actStale.count()) === 1 && await actStale.isVisible(), 10000));
  check('Activity: the stale alert offers Retry', (await actStale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('Activity: no "No mission activity has been recorded." beside it', (await p.getByText('No mission activity has been recorded.').count()) === 0);

  await tab('Pulse').click();
  check('Pulse: the stale alert is visible', await until(async () => (await apprStale.count()) === 1 && await apprStale.isVisible(), 10000));
  const retry = apprStale.getByRole('button', { name: 'Retry' });
  check('Pulse: the stale alert offers Retry', (await retry.count()) === 1);
  check('Pulse: no "Nothing waiting" beside it', (await nothing.count()) === 0);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  // Retry succeeds: the alerts are gone and both empty messages are back
  phase = 'again';
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('Pulse: after Retry the stale alert is gone', await until(async () => (await apprStale.count()) === 0, 10000));
  check('Pulse: after Retry "Nothing waiting" is back', await until(async () => (await nothing.count()) === 1 && await nothing.isVisible(), 10000));
  await tab('Activity').click();
  check('Activity: after Retry the stale alert is gone', await until(async () => (await actStale.count()) === 0, 10000));
  check('Activity: after Retry "No mission activity has been recorded." is back', await until(async () => (await noActivity.count()) === 1 && await noActivity.isVisible(), 10000));
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
