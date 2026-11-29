// api mode: the attachment preview (DL-26b) offers Retry when its image could not be loaded. The image URL is
// route-intercepted: it answers 404 while `failing` is set (a dev StrictMode double effect may load it twice), so the
// role=alert [data-preview-error] shows with a [data-preview-retry] button. Then the route is let through (a 1x1 PNG),
// Retry is clicked, and the same URL is fetched again: the error is gone and the img has loaded (naturalWidth > 0).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-attachment-preview-retry.mjs"  (the base URL comes from _base.mjs)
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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const FILE = /\/preview-retry\/flaky\.png$/;
let failing = true, failed = 0, served = 0;
await p.route(FILE, (route) => {
  if (failing) { failed++; return route.fulfill({ status: 404, contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'not found' }); }
  served++;
  return route.fulfill({ status: 200, contentType: 'image/png', headers: { 'cache-control': 'no-store' }, body: PNG });
});

try {
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
  await p.evaluate(() => window.__axion.openDialog('attachment-preview', { attachment: { id: 'AT-flaky', name: 'flaky.png', kind: 'image', size: '1 KB', url: '/preview-retry/flaky.png' } }));
  const dlg = p.locator('[role="dialog"]').first();
  await dlg.waitFor({ timeout: 8000 });

  const alert = dlg.locator('[data-preview-error]');
  const retry = dlg.locator('[data-preview-retry]');
  check('Failed load: [data-preview-error] appears', await until(async () => (await alert.count()) === 1, 15000));
  check('Failed load: the mocked failure was served', failed > 0, String(failed));
  check('Failed load: the error is role=alert', (await alert.getAttribute('role')) === 'alert');
  check('Failed load: [data-preview-retry] is shown inside the alert', (await alert.locator('[data-preview-retry]').count()) === 1 && await retry.isVisible());
  check('Failed load: the Retry button is named "Retry"', (await alert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('Failed load: no img while the load failed', (await dlg.locator('img').count()) === 0);

  // let the route succeed just before the click, then Retry fetches the same URL again
  failing = false;
  await retry.click();
  const loaded = await until(async () => dlg.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0), 15000);
  check('After Retry: the img has loaded (naturalWidth > 0)', loaded);
  check('After Retry: the same URL was fetched again', served > 0, String(served));
  check('After Retry: [data-preview-error] is gone', (await alert.count()) === 0);
  check('After Retry: no role=alert', (await dlg.locator('[role=alert]').count()) === 0);
  check('After Retry: [data-preview-retry] is gone', (await retry.count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
