// api mode: the weekly throughput chart in the Company Scorecard panel (Overview) when GET /company/throughput fails
// (until Retry). The panel shows a role=alert "Weekly throughput not loaded: …" with a Retry button ([data-tput-retry])
// and no chart ([data-tput-ready]); clicking Retry reads again, the chart renders ([data-tput-ready="1"]) and the alert
// is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-scorecard-throughput-retry.mjs"  (the base URL comes from _base.mjs)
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
  // every GET /company/throughput answers 500 until just before the Retry click (StrictMode runs the effect twice in
  // the dev server, and events may re-read, so a fail-once mock would be used up by a discarded run)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/company\/throughput(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  const panel = p.locator('section[data-scorecard]');
  const alert = panel.locator('[role=alert]', { hasText: 'Weekly throughput not loaded' });
  check('the panel shows a role=alert "Weekly throughput not loaded"', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  check('the alert carries the error text', (await alert.textContent() ?? '').includes('mocked failure'), (await alert.textContent()) ?? '');
  const retry = alert.locator('[data-tput-retry]');
  check('the alert offers a Retry button [data-tput-retry]', (await retry.count()) === 1);
  check('no throughput chart while the read fails', (await panel.locator('[data-tput-ready]').count()) === 0);

  check('no throughput request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  await settle(p);
  check('after Retry the chart renders [data-tput-ready="1"]', await until(async () => (await panel.locator('[data-tput-ready="1"]').count()) === 1, 15000));
  check('after Retry the throughput alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('after Retry no [data-tput-retry] remains', (await panel.locator('[data-tput-retry]').count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
