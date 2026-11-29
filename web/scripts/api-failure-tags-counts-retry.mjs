// api mode: the Tag a failure dialog (DL-78) when the 30-day failure counts fail to load. GET /company/failure-modes answers
// 500 while the failure flag is set (a dev StrictMode double effect may send the first load twice): the counts row shows the
// error in role=alert with a Retry button. The flag is cleared just before Retry is clicked; the counts then load
// (data-failure-counts="ready") and show n=.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-failure-tags-counts-retry.mjs"  (the base URL comes from _base.mjs)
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
let failing = true, failed = 0, passed = 0;
await p.route(COUNTS, async (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }).catch(() => {}); }
  passed++;
  return route.continue().catch(() => {});
});

try {
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate(() => window.__axion.openDialog('failure-tag', { subjectKind: 'task', subjectId: 'T-COUNTS-RETRY' }));

  const row = p.locator('[data-failure-counts]').first();
  check('Counts: the failed load shows the error state', await until(async () => (await p.locator('[data-failure-counts="error"]').count()) === 1, 15000));
  check('Counts: the mocked failure was served', failed > 0, String(failed));
  const alert = row.locator('[role=alert]');
  check('Counts: the error is in role=alert', await until(async () => (await alert.count()) === 1, 5000));
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Counts: the alert offers a Retry button', (await retry.count()) === 1);
  check('Counts: no read was let through before the Retry click', passed === 0, String(passed));

  failing = false;
  await retry.click();
  check('Counts: the Retry click re-reads the counts', await until(async () => passed > 0, 5000, 50), String(passed));
  check('Counts: after Retry data-failure-counts is "ready"', await until(async () => (await row.getAttribute('data-failure-counts')) === 'ready', 15000), String(await row.getAttribute('data-failure-counts')));
  const n = ((await row.locator('[data-n]').textContent().catch(() => '')) || '').trim();
  check('Counts: after Retry the row shows n=', /^n=\d+$/.test(n), n);
  check('Counts: after Retry the error is gone', (await alert.count()) === 0);
  await p.unroute(COUNTS).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
