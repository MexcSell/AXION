// api mode: the six dimensions panel (Agents > Dimensions in System Operations) when GET /company/dimensions fails (until Retry).
// The panel shows a role=alert message with a Retry button ([data-dimensions-retry]); clicking it reads again, the panel
// becomes data-dimensions=ready with six rows and the alert is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-dimensions-retry.mjs"  (the base URL comes from _base.mjs)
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
  // every GET /company/dimensions answers 500 until just before the Retry click (the panel's first load sends more than one
  // GET in the dev server: StrictMode runs its effect twice, so a fail-once mock is used up by a discarded run)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/company\/dimensions(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=dimensions', { waitUntil: 'domcontentloaded' });
  const panel = p.locator('.dim-wrap');
  const alert = panel.locator('[role=alert]');
  check('the failed load marks the panel data-dimensions=error', await until(async () => (await p.locator('[data-dimensions="error"]').count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  check('the panel shows a role=alert message', (await alert.count()) === 1);
  const retry = alert.locator('[data-dimensions-retry]');
  check('the alert offers a Retry button [data-dimensions-retry]', (await retry.count()) === 1);

  // I3: the Retry click itself must send the read: nothing got through before it, and a GET goes through within about 1 s
  check('no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 1 s', await until(async () => through > 0, 1000, 25), `through ${through}`);
  await settle(p);
  check('after Retry the panel is data-dimensions=ready', await until(async () => (await p.locator('[data-dimensions="ready"]').count()) === 1, 15000));
  check('after Retry the panel shows six rows', await until(async () => (await p.locator('[data-dimensions="ready"] [data-dimension]').count()) === 6, 5000));
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
