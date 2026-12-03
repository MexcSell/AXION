// api mode: the Job records panel (System Operations > Queues, admin) when a Refresh of GET /operations/queues fails
// after a good load. The job-kind rows of the earlier load stay, and a role=alert ([data-job-records-stale]) says the
// records were not refreshed and the counts shown may be out of date, with a Retry button. Retry reads again; on success
// the alert is gone. GET /operations/queues is answered by the script (one job kind), so the check does not depend on the seed.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-job-records-stale.mjs"  (the base URL comes from _base.mjs)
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
  const KIND = 'stale.check';
  const queues = {
    kinds: [{ kind: KIND, counts: { queued: 2, leased: 1, succeeded: 0, failed: 0, canceled: 0, dead: 0 }, total: 3 }],
    oldestQueuedAgeSec: 120, expiredLeases: 0, total: 3, checkedAt: '2026-01-02T03:04:05.000Z',
  };
  // phase 'ok': the fixed counts; 'fail': every read answers 500 until just before the Retry click (StrictMode runs
  // effects twice in dev, so the failure holds instead of failing once)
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
  const row = p.getByTestId(`job-kind-${KIND}`);
  const stale = panel.locator('[role="alert"][data-job-records-stale]');
  check('the Job records panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  check('the first load shows the job-kind row', await until(async () => (await row.count()) === 1 && await row.isVisible(), 15000));
  check('no alert after a good load', (await panel.locator('[role="alert"]').count()) === 0);

  // the next read fails; click Refresh
  phase = 'fail';
  await panel.getByRole('button', { name: 'Refresh now' }).click();
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('a role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the banner says the counts may be out of date', /Job records not refreshed: .+\. The counts shown may be out of date\./.test(text), text);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the banner holds a Retry button', (await retry.count()) === 1);
  check('the Retry button is enabled once the read has failed', await until(async () => await retry.isEnabled(), 5000));
  check('the job-kind row of the earlier load is still visible', (await row.count()) === 1 && await row.isVisible());
  check('the counts of the earlier load are still shown', /queued 2/.test(await row.innerText()));
  check('the panel does not fall back to Loading', (await panel.getByText('Loading…').count()) === 0);

  // the route works again; Retry reads again and the banner clears
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'ok';
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await panel.locator('[role="alert"]').count()) === 0, 10000));
  check('after Retry the job-kind row is still shown', (await row.count()) === 1 && await row.isVisible());
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
