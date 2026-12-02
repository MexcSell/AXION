// api mode: "Your forecast" in the task drawer (TaskForecast, 'task-criteria') when the task's reviews fail to load.
// GET /tasks/:id/reviews answers 500 while the failure flag is set (a dev StrictMode double effect may send the first
// load twice): the forecast section says "Reviews not loaded: <error>" (role=alert) with a Retry button, and never
// "Reading the reviews…". The flag is cleared just before the Retry click; the next read goes through and the forecast
// control appears. The script creates its own mission with one task (_mission.mjs).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-task-forecast-reviews-error.mjs"  (the base URL comes from _base.mjs)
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
  const fx = await missionWithTask(p, base, 'task-forecast-reviews-error');
  check('a mission of our own has a task', !!fx?.task, `mission ${fx?.mission ?? 'none'}`);
  if (fx?.task) {
    const re = /\/api\/v1\/tasks\/[^/]+\/reviews(\?|$)/;
    let failing = true, failed = 0, passed = 0;
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }).catch(() => {}); }
      passed++;
      return route.continue().catch(() => {});
    });
    // the mission's own page, so the drawer finds the mission in the store
    await p.goto(`${base}/missions/${fx.mission}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
    await p.evaluate(() => window.__axion.closeAll());
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [fx.mission, fx.task]);
    const fc = p.locator('[data-forecast]').first();
    check('the task drawer shows "Your forecast"', await until(async () => (await fc.count()) === 1, 20000));
    check('Forecast: the mocked reviews failure was served', await until(async () => failed > 0, 10000), String(failed));
    const alert = fc.locator('[role=alert]');
    check('Forecast: the failed reviews read is announced (role=alert)', await until(async () => (await alert.count()) === 1, 15000), String(await fc.getAttribute('data-forecast')));
    const text = (await alert.count()) ? await alert.innerText() : '';
    check('Forecast: the alert says the reviews were not loaded, with the error', /Reviews not loaded:\s*\S/.test(text), text.slice(0, 160));
    const retry = fc.getByRole('button', { name: 'Retry' });
    check('Forecast: the error offers Retry', (await retry.count()) === 1);
    check('Forecast: no "Reading the reviews…" while the read has failed', !/Reading the reviews/.test(await fc.innerText()));
    check('Forecast: the forecast control is hidden while the reviews are not loaded', (await fc.locator('[data-forecast-range]').count()) === 0);
    check('Forecast: no read was let through before the Retry click', passed === 0, String(passed));

    failing = false;
    await retry.click();
    check('Forecast: the Retry click re-reads the reviews', await until(async () => passed > 0, 5000, 25), String(passed));
    check('Forecast: after Retry the forecast control appears', await until(async () => (await p.locator('[data-forecast="form"] [data-forecast-range]').count()) === 1, 10000), String(await fc.getAttribute('data-forecast')));
    check('Forecast: after Retry the alert and Retry button are gone', (await p.locator('[data-forecast] [role=alert]').count()) === 0 && (await p.locator('[data-forecast]').getByRole('button', { name: 'Retry' }).count()) === 0);
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
