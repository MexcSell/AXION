// api mode: Operations › Models (Providers) when 'Reload models' fails after a good load of an empty list.
// GET /cloud-models first answers a mocked empty list, so 'No configured models' shows. Then every GET answers 500
// until just before the Retry click, and 'Reload models' is clicked: [data-cloud-models-stale] shows with Retry and
// 'No configured models' is gone (the empty list could not be confirmed). After Retry succeeds with an empty list,
// the alert goes and 'No configured models' is back. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-models-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const list = { models: [], maxInFlight: 1, canPrompt: false };

try {
  // fail while the flag is set (StrictMode runs effects twice in the dev server, so a fail-once mock would be used up early)
  let failing = false, failed = 0, served = 0;
  await p.route(/\/api\/v1\/cloud-models(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    served++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(list) });
  });

  await p.goto(base + '/operations?tab=models&sub=providers', { waitUntil: 'domcontentloaded' });
  const none = p.getByText('No configured models');
  check('the first load shows "No configured models"', await until(async () => (await none.count()) >= 1 && await none.first().isVisible(), 15000));
  check('the mocked empty list was served', served > 0, String(served));
  await settle(p);

  const stale = p.locator('[data-cloud-models-stale]');
  check('no stale alert before the reload fails', (await stale.count()) === 0);

  failing = true;
  const reload = p.getByRole('button', { name: 'Reload models' });
  check('the Reload models button is there', await until(async () => (await reload.count()) >= 1, 5000));
  await reload.first().click();
  check('the reload read fails', await until(async () => failed > 0, 5000), String(failed));
  check('[data-cloud-models-stale] is visible', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  check('the stale element is a role=alert', (await stale.getAttribute('role')) === 'alert');
  check('"No configured models" is not shown beside the stale alert', (await none.count()) === 0);
  check('[data-testid=live-cloud-none] is not shown', (await p.locator('[data-testid="live-cloud-none"]').count()) === 0);
  check('a line says it could not be confirmed whether any models are configured',
    (await p.getByText('Could not confirm whether any models are configured').count()) === 1);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has a Retry button', (await retry.count()) === 1);
  check('the first-load error view is not shown', (await p.locator('[data-cloud-models-error]').count()) === 0);

  failing = false;
  const before = served;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served > before, 3000, 25), `served ${served}`);
  await settle(p);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 5000));
  check('after Retry "No configured models" is back', await until(async () => (await none.count()) >= 1 && await none.first().isVisible(), 5000));
  check('after Retry the could-not-confirm line is gone', (await p.getByText('Could not confirm whether any models are configured').count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
