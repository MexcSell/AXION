// api mode: the Missions list when the snapshot load (missions, approvals, notifications) fails. GET /missions answers 500
// until just before the Retry click (the dev server's StrictMode may run effects twice, so a fail-once mock is not enough):
// the list shows a role=alert "Missions not loaded" banner with Retry, and not the "No … missions" empty state. Retry loads
// again: the banner is gone and the script's own mission is listed.
// The script creates its own mission first (_mission.mjs): the seeded DEMO missions are hidden by the web client.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-missions-snapshot-retry.mjs"  (the base URL comes from _base.mjs)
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
  const id = await newMission(p, base, 'snapshot-retry');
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

  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const list = p.locator('aside.mw-list');
  const alert = list.locator('[role=alert]', { hasText: 'not loaded' });
  const empty = list.locator('.empty h4', { hasText: /^No .*missions$/ });
  check('List: the failed snapshot load shows a role=alert "not loaded" banner', await until(async () => (await alert.count()) === 1, 15000));
  check('List: the mocked failure was served', served > 0, `served ${served}`);
  check('List: the banner names the error', /Missions not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
  check('List: no "No … missions" empty state while the load failed', (await empty.count()) === 0);

  const retry = alert.getByRole('button', { name: 'Retry' });
  check('List: the banner offers Retry', (await retry.count()) === 1);
  check('List: no list read got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('List: the Retry click reads the missions within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('List: after Retry the banner is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('List: after Retry our mission is listed', await until(async () => (await list.locator(`[data-mission="${id}"]`).count()) === 1, 10000));
  check('List: after Retry no "No … missions" empty state', (await empty.count()) === 0);
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
