// api mode: the Goodhart guard when GET /company/metric-guard fails (until Retry). The Company Scorecard (Overview) shows a
// role=alert "metric guard not loaded" line with a Retry button ([data-guard-retry]) and no guard buttons; clicking Retry
// reads again, the alert is gone and the guard buttons ([data-guard-key]) are back on the scorecard rows. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-metric-guard-retry.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /company/metric-guard answers 500 until just before the Retry click (StrictMode runs the effect twice in
  // the dev server, and events may re-read, so a fail-once mock would be used up by a discarded run)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/company\/metric-guard(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  const panel = p.locator('section[data-scorecard]');
  check('the scorecard rows render', await until(async () => (await panel.locator('[data-row]').count()) > 0, 15000));
  const alert = panel.locator('[role=alert]', { hasText: 'metric guard not loaded' });
  check('the panel shows a role=alert "metric guard not loaded"', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  check('the alert carries the error text', (await alert.textContent() ?? '').includes('mocked failure'), (await alert.textContent()) ?? '');
  const retry = alert.locator('[data-guard-retry]');
  check('the alert offers a Retry button [data-guard-retry]', (await retry.count()) === 1 && /Retry/.test((await retry.textContent()) ?? ''));
  check('no guard buttons while the read fails', (await panel.locator('[data-row] [data-guard-key]').count()) === 0);

  check('no metric-guard request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  await settle(p);
  const rows = await panel.locator('[data-row]').count();
  check('after Retry every scorecard row has its guard button', await until(async () => (await panel.locator('[data-row] [data-guard-key]').count()) === rows && rows > 0, 15000), `rows ${rows}`);
  check('after Retry the guard buttons are visible', await panel.locator('[data-row] [data-guard-key]').first().isVisible());
  check('after Retry the metric-guard alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('after Retry no [data-guard-retry] remains', (await p.locator('[data-guard-retry]').count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
