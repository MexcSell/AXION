// api mode: the Grant a site dialog (DL-90) when the missions snapshot load fails. GET /missions answers 500 until just before
// the Retry click (the dev server's StrictMode may run effects twice, so a fail-once mock is not enough): the Mission dropdown
// has no "No missions yet" option, a role=alert "Missions not loaded" with Retry is shown and "Grant site" stays disabled.
// Retry loads again: the alert is gone and the dropdown lists the script's own mission.
// The origin check (GET /site-grants/validate) is answered by the route, so no origin address is typed or stored.
// The script creates its own mission first (_mission.mjs): the seeded DEMO missions are hidden by the web client.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-site-grant-missions-error.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const id = await newMission(p, base, 'site-grant-missions');
  check('a mission of our own exists', !!id, String(id));

  // the origin check answers "accepted" for any input: the dialog then waits only on the mission
  await p.route(/\/api\/v1\/site-grants\/validate(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, origin: 'example.test' }) });
  });
  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let failing = true, served = 0, through = 0;
  await p.route(LIST, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    through++;
    return route.continue();
  });

  await p.goto(base + '/settings?tab=browser', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the mocked missions failure was served', await until(async () => served > 0, 15000), `served ${served}`);
  const open = p.getByRole('button', { name: 'Grant a site' });
  check('"Grant a site" becomes enabled (the site grants loaded)', await until(async () => (await open.count()) === 1 && !(await open.isDisabled()), 15000));
  await open.click();
  const dlg = p.locator('[role=dialog]', { hasText: 'Grant a site' });
  check('the Grant a site dialog opens', await until(async () => (await dlg.count()) === 1, 5000));

  const select = dlg.locator('#sg-mission');
  const alert = dlg.locator('[role=alert]', { hasText: 'Missions not loaded' });
  const grantBtn = dlg.getByRole('button', { name: 'Grant site', exact: true });
  check('a role=alert "Missions not loaded" is shown', await until(async () => (await alert.count()) === 1, 10000));
  check('the alert names the error', /Missions not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
  check('there is no "No missions yet" option', (await select.locator('option', { hasText: 'No missions yet' }).count()) === 0);
  check('"Grant site" is disabled', (await grantBtn.count()) === 1 && await grantBtn.isDisabled());
  // an origin that passes the (mocked) check still does not enable it while no mission can be chosen
  await dlg.locator('#sg-origin').fill('example.test');
  check('the origin is accepted', await until(async () => (await dlg.locator('[data-origin-check="ok"]').count()) === 1, 5000));
  check('"Grant site" stays disabled with an accepted origin', await grantBtn.isDisabled());
  const reason = (await grantBtn.getAttribute('title')) ?? '';
  check('"Grant site" says why it is off', /Missions not loaded/.test(reason), reason);

  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert offers Retry', (await retry.count()) === 1);
  check('no missions read got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click reads the missions', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the dropdown lists our mission', await until(async () => (await select.locator(`option[value="${id}"]`).count()) === 1, 10000));
  check('after Retry there is no "No missions yet" option', (await select.locator('option', { hasText: 'No missions yet' }).count()) === 0);
  check('after Retry "Grant site" is enabled', await until(async () => !(await grantBtn.isDisabled()), 5000));
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
