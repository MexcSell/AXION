// api mode: a mission opened by its link (/missions/:id) while the missions snapshot has not loaded. GET /missions answers 500
// until just before the Retry click (the dev server's StrictMode may run effects twice, so a fail-once mock is not enough):
// the main pane shows a role=alert "Missions not loaded" with Retry, and no "Mission … not found". After Retry the load
// succeeds; a link to a mission that really does not exist then says "Mission … not found".
// The script creates its own mission first (_mission.mjs): the seeded DEMO missions are hidden by the web client.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-deeplink-unloaded.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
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
  const id = await newMission(p, base, 'deeplink-unloaded');
  check('a mission of our own exists', !!id, String(id));

  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let failing = true, served = 0, through = 0;
  await p.route(LIST, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    through++;
    return route.continue();
  });

  await p.goto(base + '/missions/M-1', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const main = p.locator('.mw-main');
  const alert = main.locator('[role=alert]', { hasText: 'not loaded' });
  check('Link: the failed snapshot load shows a role=alert "not loaded" in the main pane', await until(async () => (await alert.count()) === 1, 15000));
  check('Link: the mocked failure was served', served > 0, `served ${served}`);
  check('Link: the alert names the error', /Missions not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
  check('Link: no "not found" text while the load failed', !/not found/i.test((await main.textContent().catch(() => '')) ?? ''));
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Link: the alert offers Retry', (await retry.count()) === 1);
  check('Link: no list read got through before the Retry click', through === 0, `through ${through}`);

  failing = false;
  await retry.click();
  check('Link: the Retry click reads the missions', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('Link: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));

  const missing = 'M-987654321';
  await p.goto(base + `/missions/${missing}`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  const nf = main.getByText(`Mission ${missing} not found`);
  check('Missing id after a good load: "Mission … not found" is shown', await until(async () => (await nf.count()) === 1, 15000));
  check('Missing id after a good load: no "not loaded" alert', (await main.locator('[role=alert]', { hasText: 'not loaded' }).count()) === 0);
  check('Missing id after a good load: our own mission is listed', (await p.locator(`aside.mw-list [data-mission="${id}"]`).count()) === 1);
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
