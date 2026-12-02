// api mode: Operations › Models (Providers) when GET /cloud-models fails (until Retry).
// The view shows a role=alert message ([data-cloud-models-error]) with a Retry button ([data-cloud-models-retry]);
// clicking it reads again, the model grid ([data-testid=live-cloud-models]) or the empty state ([data-testid=live-cloud-none])
// appears and the alert is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-models-error-retry.mjs"  (the base URL comes from _base.mjs)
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
  // every GET /cloud-models answers 500 until just before the Retry click (StrictMode runs effects twice in the dev
  // server, so a fail-once mock would be used up early)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/cloud-models(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=models&sub=providers', { waitUntil: 'domcontentloaded' });
  const alert = p.locator('[data-cloud-models-error]');
  check('the failed load shows [data-cloud-models-error]', await until(async () => (await alert.count()) === 1, 15000));
  check('the error has role=alert', (await alert.getAttribute('role')) === 'alert');
  const retry = p.locator('[data-cloud-models-error] [data-cloud-models-retry]');
  check('the alert has a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
  check('the mocked failure was served', failed > 0, String(failed));
  const loaded = p.locator('[data-testid="live-cloud-models"], [data-testid="live-cloud-none"]');
  check('no models and no empty state while the read fails', (await loaded.count()) === 0);

  failing = false;
  const before = through;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > before, 2000, 25), `through ${through}`);
  await settle(p);
  check('after Retry live-cloud-models or the "No configured models" state appears', await until(async () => (await loaded.count()) === 1, 15000));
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
