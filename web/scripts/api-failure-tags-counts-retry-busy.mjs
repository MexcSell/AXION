// api mode: the Tag a failure dialog (DL-78) Retry button for the 30-day failure counts is disabled while the retried read is
// pending, so a double click cannot send two requests. GET /company/failure-modes answers 500 while the failure flag is set
// (a dev StrictMode double effect may send the first load twice). Just before Retry is clicked the flag is cleared and the
// next read is held: while it is held the Retry button must be disabled; once released the counts load (data-failure-counts="ready").
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-failure-tags-counts-retry-busy.mjs"  (the base URL comes from _base.mjs)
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

const COUNTS = /\/api\/v1\/company\/failure-modes(\?|$)/;
let failing = true, failed = 0, held = 0;
let release = () => {};
const gate = new Promise((r) => { release = r; });
await p.route(COUNTS, async (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }).catch(() => {}); }
  held++;
  await gate;
  return route.continue().catch(() => {});
});

try {
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate(() => window.__axion.openDialog('failure-tag', { subjectKind: 'task', subjectId: 'T-COUNTS-RETRY-BUSY' }));

  const row = p.locator('[data-failure-counts]').first();
  check('Counts: the failed load shows the error state', await until(async () => (await p.locator('[data-failure-counts="error"]').count()) === 1, 15000));
  check('Counts: the mocked failure was served', failed > 0, String(failed));
  const retry = row.locator('[data-failure-counts-retry]');
  check('Counts: the Retry button is shown', await until(async () => (await retry.count()) === 1, 5000));
  check('Counts: the Retry button is enabled once the failed load settled', await until(async () => retry.isEnabled(), 5000));

  failing = false;
  await retry.click();
  check('Counts: the Retry click sends a read, which is held', await until(async () => held > 0, 5000, 50), String(held));
  check('Counts: the Retry button is disabled while the read is pending', await until(async () => retry.isDisabled(), 5000, 50));
  check('Counts: the button says it is busy', (await retry.getAttribute('aria-busy')) === 'true', String(await retry.getAttribute('aria-busy')));
  // A second click on the disabled button must not send another read.
  await retry.click({ force: true }).catch(() => {});
  await new Promise((r) => setTimeout(r, 400));
  check('Counts: only one read was sent while pending', held === 1, String(held));
  check('Counts: still disabled after the second click', await retry.isDisabled());

  release();
  check('Counts: after the read finishes data-failure-counts is "ready"', await until(async () => (await row.getAttribute('data-failure-counts')) === 'ready', 15000), String(await row.getAttribute('data-failure-counts')));
  const n = ((await row.locator('[data-n]').textContent().catch(() => '')) || '').trim();
  check('Counts: the row shows n=', /^n=\d+$/.test(n), n);
  await p.unroute(COUNTS).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
release();
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
