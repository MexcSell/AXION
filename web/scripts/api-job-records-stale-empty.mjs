// api mode: the Job records panel (System Operations > Queues, admin) when the first load of GET /operations/queues
// returned 0 records and a later Refresh fails. Only the stale alert ([data-job-records-stale]) with Retry is shown; the
// 'No job records yet' empty state ([data-testid=job-records-empty]) is not, since the newest read failed. A successful
// Retry brings the empty state back and clears the alert. GET /operations/queues is answered by the script (total 0).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-job-records-stale-empty.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const queues = { kinds: [], oldestQueuedAgeSec: null, expiredLeases: 0, total: 0, checkedAt: '2026-01-02T03:04:05.000Z' };
  // phase 'fail' holds until just before the Retry click (StrictMode runs effects twice in dev)
  let phase = 'ok', failed = 0, through = 0;
  await p.route(/\/api\/v1\/operations\/queues(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }); }
    if (failed > 0) through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(queues) });
  });

  await p.goto(base + '/operations?tab=queues', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('.ops-job-records');
  const empty = panel.getByTestId('job-records-empty');
  const stale = panel.locator('[data-job-records-stale]');
  check('the Job records panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  check('the first load shows the empty state', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 15000));
  check('no stale alert after a good load', (await stale.count()) === 0);

  phase = 'fail';
  await panel.getByRole('button', { name: 'Refresh now' }).click();
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('the stale alert is visible', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a visible Retry button', (await retry.count()) === 1 && await retry.isVisible());
  check('the Retry button is enabled once the read has failed', await until(async () => await retry.isEnabled(), 5000));
  check('the empty state is absent beside the stale alert', (await empty.count()) === 0);
  check('the panel does not claim "No job records yet"', (await panel.getByText('No job records yet').count()) === 0);

  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'ok';
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the empty state is back', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
