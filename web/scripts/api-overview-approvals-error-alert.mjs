// api mode: the Overview Pulse "Approval Queue" panel while the missions snapshot loads and after it failed.
// 1. GET /missions is held: the panel shows a "Loading approvals…" status, not "Nothing waiting".
// 2. The held reads then answer 500, and keep failing until just before the Retry click (the dev server's StrictMode may
//    run effects twice, so a fail-once mock is not enough): a role=alert "Approvals not loaded" with Retry is shown
//    and there is no "Nothing waiting" text.
// 3. Retry with the read now succeeding: the alert is gone and, with no pending approvals, "Nothing waiting" is shown.
// The script creates its own mission first (_mission.mjs): the seeded DEMO missions are hidden by the web client.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-overview-approvals-error-alert.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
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
  const id = await newMission(p, base, 'overview-approvals');
  check('a mission of our own exists', !!id, String(id));

  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let mode = 'delay', held = 0, served = 0, through = 0;
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (mode === 'delay') { held++; await gate; }
    if (mode === 'fail') { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    through++;
    return route.continue();
  });

  await p.goto(base + '/overview?tab=pulse', { waitUntil: 'domcontentloaded' });
  // not settle(): the live badge may wait on the held snapshot; the app shell is enough here
  await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
  const panel = p.locator('.panel', { has: p.locator('h2.panel-title', { hasText: 'Approval Queue' }) });
  const empty = panel.getByText('Nothing waiting', { exact: false });
  const status = panel.locator('[role=status]', { hasText: 'Loading approvals…' });
  const alert = panel.locator('[role=alert]', { hasText: 'Approvals not loaded' });

  // 1. loading
  check('Loading: the missions read is held', await until(async () => held > 0, 15000), `held ${held}`);
  check('Loading: a "Loading approvals…" status is shown', await until(async () => (await status.count()) === 1, 15000));
  check('Loading: no "Nothing waiting" while loading', (await empty.count()) === 0);
  check('Loading: no failure alert while loading', (await alert.count()) === 0);

  // 2. failed first load
  mode = 'fail';
  release();
  check('Failed: the mocked failure was served', await until(async () => served > 0, 10000), `served ${served}`);
  check('Failed: a role=alert "Approvals not loaded" is shown', await until(async () => (await alert.count()) === 1, 10000));
  check('Failed: the alert names the error', /Approvals not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
  check('Failed: the loading status is gone', (await status.count()) === 0);
  check('Failed: no "Nothing waiting" after the failed load', (await empty.count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Failed: the alert offers Retry', (await retry.count()) === 1);
  check('Failed: no missions read got through before the Retry click', through === 0, `through ${through}`);

  // 3. Retry succeeds
  mode = 'ok';
  await retry.click();
  check('Retry: the click reads the missions', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('Retry: the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  const rows = panel.locator('.oa-appr');
  check('Retry: approval rows or "Nothing waiting" appear', await until(async () => (await rows.count()) > 0 || (await empty.count()) === 1, 10000),
    `rows ${await rows.count()}`);
  const nRows = await rows.count();
  check('Retry: with no pending approvals, "Nothing waiting" is shown', nRows > 0 || (await empty.count()) === 1, `rows ${nRows}`);
  check('Retry: no loading status remains', (await status.count()) === 0);
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
