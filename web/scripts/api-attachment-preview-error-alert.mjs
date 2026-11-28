// api mode: when the attachment preview (DL-26b) cannot load its image, 'The preview could not be loaded.' is in the shared
// LiveStatus live region (role=alert, [data-preview-error]), so a screen reader hears it; a working image shows no alert.
// The image URLs are route-intercepted: one answers 404, the other a 1x1 PNG.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-attachment-preview-error-alert.mjs"  (the base URL comes from _base.mjs)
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
const MISSING = /\/preview-check\/missing\.png$/;
const WORKING = /\/preview-check\/working\.png$/;
await p.route(MISSING, (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' }));
await p.route(WORKING, (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }));

const open = async (file) => {
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate((f) => window.__axion.openDialog('attachment-preview', { attachment: { id: 'AT-' + f, name: f, kind: 'image', size: '1 KB', url: '/preview-check/' + f } }), file);
  const dlg = p.locator('[role="dialog"]').first();
  await dlg.waitFor({ timeout: 8000 });
  return dlg;
};

try {
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));

  // (a) the image answers 404: the failed-load text is in role=alert with the marker
  let dlg = await open('missing.png');
  let seen = null;
  const ok = await until(async () => {
    seen = await dlg.locator('[data-preview-error]').evaluateAll((els) => els.map((e) => ({ role: e.getAttribute('role'), t: (e.textContent || '').replace(/\s+/g, ' ').trim(), dim: e.classList.contains('dim') })));
    return seen.length > 0;
  }, 15000);
  check('Broken image: [data-preview-error] appears', ok);
  const hit = seen?.[0];
  check('Broken image: the error is role=alert', hit?.role === 'alert', hit?.role ?? '');
  check('Broken image: the text is "The preview could not be loaded."', hit?.t === 'The preview could not be loaded.', hit?.t ?? '');
  check('Broken image: the text keeps the dim class', hit?.dim === true);

  // (b) a working image: it is shown and there is no alert
  dlg = await open('working.png');
  const loaded = await until(async () => dlg.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0), 15000);
  check('Working image: the image is shown', loaded);
  await new Promise((r) => setTimeout(r, 500));
  check('Working image: no [data-preview-error]', (await dlg.locator('[data-preview-error]').count()) === 0);
  check('Working image: no role=alert', (await dlg.locator('[role=alert]').count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
