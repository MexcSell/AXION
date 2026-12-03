// api mode: Settings › Forecasts when a re-read of GET /me/forecasts fails after a good load. The forecast items of the
// earlier load stay, and a role=alert above the KPI board says "Forecasts may be out of date: <error>" with a Retry button.
// Retry reads again; on success the alert is gone. The re-read is triggered the way the app does it: recording a forecast
// (the task drawer's "Your forecast" form, opened over the Settings page) bumps the ledger (api/forecasts.ts).
// Two missions of our own, one task each (_mission.mjs): task 1 gets a forecast through the API so the record is not
// empty; task 2 takes the forecast recorded through the drawer while GET /me/forecasts fails.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-forecasts-stale-alert.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { missionWithTask } from './_mission.mjs';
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
  const f1 = await missionWithTask(p, base, 'forecasts-stale-1');
  const f2 = await missionWithTask(p, base, 'forecasts-stale-2');
  check('two missions of our own have a task each', !!f1?.task && !!f2?.task, `${f1?.task ?? 'none'} ${f2?.task ?? 'none'}`);
  if (f1?.task && f2?.task) {
    // one forecast through the page session, so the record has an item before the failure
    const me = await (await p.request.get(base + '/api/v1/me')).json();
    const rec = await p.request.post(base + `/api/v1/tasks/${encodeURIComponent(f1.task)}/forecasts`, { data: { probability: 0.6 }, headers: { 'x-csrf': me.me.csrf, 'idempotency-key': `forecasts-stale-${Date.now()}` } });
    check('a forecast was recorded on task 1 through the API', rec.status() === 201 || rec.status() === 200, String(rec.status()));

    // every GET /me/forecasts answers 500 while failing is set, until just before the Retry click (StrictMode runs the
    // effect twice in dev, so the failure holds instead of failing once)
    let failing = false, failed = 0, through = 0;
    await p.route(/\/api\/v1\/me\/forecasts(\?|$)/, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      if (failed > 0) through++;
      return route.continue().catch(() => {});
    });

    // the mission's page first (the drawer finds the mission in the store), then Settings › Forecasts inside the app
    await p.goto(`${base}/missions/${f2.mission}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    await p.evaluate(() => { history.pushState({}, '', '/settings?tab=forecasts'); dispatchEvent(new PopStateEvent('popstate')); });
    const ledger = p.locator('[data-forecasts]');
    const items = ledger.locator('[data-fc-item]');
    const alert = ledger.locator('[role=alert]');
    check('Settings › Forecasts shows the record', await until(async () => (await ledger.count()) === 1, 20000));
    check('the record lists the forecast on task 1', await until(async () => (await ledger.locator(`[data-fc-item="${f1.task}"]`).count()) === 1, 10000));
    const before = await items.count();
    check('no alert after a good load', (await alert.count()) === 0);

    // the drawer of task 2, over the Settings page: its form records a forecast, which re-reads the ledger
    await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [f2.mission, f2.task]);
    const form = p.locator('[role=dialog] [data-forecast="form"]').first();
    check('the task drawer offers the forecast form', await until(async () => (await form.count()) === 1, 20000));
    await form.locator('[data-forecast-input]').fill('70');
    failing = true;
    await form.locator('[data-forecast-submit]').click();
    check('the re-read was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
    await p.evaluate(() => window.__axion.closeAll());

    check('a role=alert appears above the record', await until(async () => (await alert.count()) === 1, 10000));
    const text = (await alert.count()) ? await alert.innerText() : '';
    check('the alert says the forecasts may be out of date', /Forecasts may be out of date:/.test(text), text);
    check('the alert sits above the KPI board', await p.evaluate(() => { const a = document.querySelector('[data-forecasts] [data-forecasts-stale]'); const k = document.querySelector('[data-forecasts] [data-fc-counts]'); return !!a && !!k && !!(a.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING); }));
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('the alert holds a Retry button', (await retry.count()) === 1);
    check('the forecast items of the earlier load are still shown', before > 0 && (await items.count()) === before, `${await items.count()} of ${before}`);
    check('the page does not fall back to the load error', (await p.getByText('Forecasts were not loaded').count()) === 0);

    // the route works again; Retry reads again and the alert clears
    check('no successful read before the Retry click', through === 0, `through ${through}`);
    failing = false;
    await retry.click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
    check('after Retry the record lists both forecasts', await until(async () => (await ledger.locator(`[data-fc-item="${f2.task}"]`).count()) === 1 && (await ledger.locator(`[data-fc-item="${f1.task}"]`).count()) === 1, 10000));
    await p.unroute(/\/api\/v1\/me\/forecasts(\?|$)/).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
