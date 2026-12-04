// api mode: Operations › Models (Providers) when 'Reload models' fails after a good load.
// GET /cloud-models first answers a mocked list with one model, so the grid ([data-testid=live-cloud-models]) shows.
// Then every GET answers 500 until just before the Retry click, and 'Reload models' is clicked: the grid stays,
// a role=alert says the models 'may be out of date' and has a Retry button; after Retry succeeds the alert goes and
// the grid stays. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-models-reload-stale.mjs"  (the base URL comes from _base.mjs)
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

// The e2e server has no model configured, so a good read is mocked with one model (canPrompt false: no card actions).
const list = {
  models: [{ id: 'mock-1', label: 'Mock model', provider: 'anthropic', transport: 'claude-code-cli', tokenVar: 'SLOT_A', model: 'mock-model', enabled: true, check: null, inFlight: 0, lastCall: null }],
  maxInFlight: 1,
  canPrompt: false,
};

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
  const grid = p.locator('[data-testid="live-cloud-models"]');
  check('the first load shows [data-testid=live-cloud-models]', await until(async () => (await grid.count()) === 1 && await grid.isVisible(), 15000));
  check('the mocked list was served', served > 0, String(served));
  await settle(p);

  const stale = p.locator('[role="alert"]', { hasText: 'may be out of date' });
  check('no stale alert before the reload fails', (await stale.count()) === 0);

  failing = true;
  const reload = p.getByRole('button', { name: 'Reload models' });
  check('the Reload models button is there', await until(async () => (await reload.count()) >= 1, 5000));
  await reload.first().click();
  check('the reload read fails', await until(async () => failed > 0, 5000), String(failed));
  check('a role=alert says the models may be out of date', await until(async () => (await stale.count()) === 1, 10000));
  check('the alert says the models were not reloaded', (await stale.innerText()).includes('Models not reloaded'));
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has a Retry button', (await retry.count()) === 1);
  check('the grid stays visible after the failed reload', (await grid.count()) === 1 && await grid.isVisible());
  check('the cards stay visible after the failed reload', (await p.locator('[data-testid="live-cloud-model"]').count()) === 1);
  check('the first-load error view is not shown', (await p.locator('[data-cloud-models-error]').count()) === 0);

  failing = false;
  const before = served;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served > before, 3000, 25), `served ${served}`);
  await settle(p);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 5000));
  check('after Retry the grid stays', (await grid.count()) === 1 && await grid.isVisible());
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
