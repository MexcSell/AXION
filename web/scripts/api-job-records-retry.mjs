// api mode: the Job records panel (System Operations > Queues, admin) when GET /operations/queues fails (until Retry).
// The panel's role=alert holds a Retry button ([data-job-records-retry]); clicking it reads again, the alert is gone and
// the job-records or job-records-empty test id renders. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-job-records-retry.mjs"  (the base URL comes from _base.mjs)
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
  // every GET /operations/queues answers 500 until just before the Retry click (StrictMode runs the effect twice in
  // the dev server, so a fail-once mock would be used up by a discarded run)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/operations\/queues(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=queues', { waitUntil: 'domcontentloaded' });
  const panel = p.locator('.ops-job-records');
  const alert = panel.locator('[role=alert]');
  check('the Job records panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  check('the panel shows a role=alert', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  const retry = alert.locator('[data-job-records-retry]');
  check('the alert offers a Retry button [data-job-records-retry]', await until(async () => (await retry.count()) === 1, 5000));
  check('the Retry button is enabled once the read has failed', await until(async () => await retry.isEnabled(), 5000));
  check('no records are shown while the read fails', (await p.getByTestId('job-records').count()) === 0 && (await p.getByTestId('job-records-empty').count()) === 0);

  check('no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  await settle(p);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry job-records or job-records-empty renders', await until(async () => (await p.getByTestId('job-records').count()) + (await p.getByTestId('job-records-empty').count()) === 1, 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
