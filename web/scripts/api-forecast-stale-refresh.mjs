// api mode: "Your forecast" in the task drawer (TaskForecast) when a re-read of GET /me/forecasts fails after a good load.
// useLedger keeps the earlier ledger, so the recorded forecast stays shown, and a role=alert says
// "Your forecasts may be out of date: <error>" with a Retry button. Retry reads again; on success the alert is gone.
// The re-read is triggered the way the app does it: recording a forecast bumps the ledger (api/forecasts.ts). Two missions
// of our own, one task each (_mission.mjs): task 1 gets a forecast through the API and its drawer shows it; the drawer of
// task 2, opened on top, records a forecast while GET /me/forecasts fails (the failure holds until just before Retry).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-forecast-stale-refresh.mjs"  (the base URL comes from _base.mjs)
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
  const f1 = await missionWithTask(p, base, 'forecast-stale-refresh-1');
  const f2 = await missionWithTask(p, base, 'forecast-stale-refresh-2');
  check('two missions of our own have a task each', !!f1?.task && !!f2?.task, `${f1?.task ?? 'none'} ${f2?.task ?? 'none'}`);
  if (f1?.task && f2?.task) {
    // one forecast through the page session, so the drawer of task 1 shows a recorded forecast
    const me = await (await p.request.get(base + '/api/v1/me')).json();
    const rec = await p.request.post(base + `/api/v1/tasks/${encodeURIComponent(f1.task)}/forecasts`, { data: { probability: 0.6 }, headers: { 'x-csrf': me.me.csrf, 'idempotency-key': `forecast-stale-refresh-${Date.now()}` } });
    check('a forecast was recorded on task 1 through the API', rec.status() === 201 || rec.status() === 200, String(rec.status()));

    // every GET /me/forecasts answers 500 while failing is set, until just before the Retry click
    const re = /\/api\/v1\/me\/forecasts(\?|$)/;
    let failing = false, failed = 0, through = 0;
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      if (failed > 0) through++;
      return route.continue().catch(() => {});
    });

    await p.goto(`${base}/missions/${f1.mission}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
    await p.evaluate(() => window.__axion.closeAll());
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [f1.mission, f1.task]);
    const shown = p.locator('[data-forecast="open"]');
    check('the drawer of task 1 shows the recorded forecast', await until(async () => (await shown.count()) === 1, 20000), String(await p.locator('[data-forecast]').first().getAttribute('data-forecast').catch(() => 'none')));
    check('the forecast reads 60%', (await shown.locator('[data-forecast-pct="60"]').count()) === 1);
    const stale = shown.locator('[data-forecast-stale]');
    check('no stale alert after a good load', (await stale.count()) === 0);

    // the drawer of task 2 on top: recording its forecast re-reads the ledger, and that read fails
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [f2.mission, f2.task]);
    const form = p.locator('[data-forecast="form"]');
    check('the drawer of task 2 offers the forecast form', await until(async () => (await form.count()) === 1, 20000));
    await form.locator('[data-forecast-input]').fill('70');
    failing = true;
    await form.locator('[data-forecast-submit]').click();
    check('the re-read was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));

    check('task 1: a "may be out of date" alert appears', await until(async () => (await stale.count()) === 1, 10000));
    const text = (await stale.count()) ? await stale.innerText() : '';
    check('task 1: the alert says the forecasts may be out of date, with the error', /Your forecasts may be out of date:\s*\S/.test(text), text.slice(0, 160));
    check('task 1: the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
    check('task 1: the alert holds a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
    check('task 1: the recorded forecast stays shown', (await shown.count()) === 1 && (await shown.locator('[data-forecast-pct="60"]').count()) === 1);
    check('task 1: no fall back to the load error', (await p.getByText('Your forecasts were not loaded').count()) === 0);
    check('no successful read before the Retry click', through === 0, `through ${through}`);

    // close the top drawer (Escape closes the top-most modal), so the Retry of task 1 is the one clicked
    await p.keyboard.press('Escape');
    const topClosed = await until(async () => (await form.count()) === 0, 5000);
    const retry = topClosed ? stale.getByRole('button', { name: 'Retry' }) : form.locator('[data-forecast-stale]').getByRole('button', { name: 'Retry' });
    failing = false;
    await retry.click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await p.locator('[data-forecast-stale]').count()) === 0, 10000));
    check('after Retry task 1 still shows its forecast', (await shown.locator('[data-forecast-pct="60"]').count()) === 1);
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
