// api mode: Organization History when the selected revision's diff fails to load. Every GET
// /organization/revisions/<seq>/diff answers 500 while a flag is set (StrictMode runs effects twice): the diff card shows
// the role=alert 'Diff not loaded' banner with a Retry button. The flag is cleared just before the click: Retry fetches
// the diff again in place, data-diff-state becomes 'ready' and the banner is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-history-diff-retry.mjs"  (the base URL comes from _base.mjs)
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
  // every diff GET fails while `failing` is set; it is cleared just before the Retry click
  const DIFF = /\/api\/v1\/organization\/revisions\/\d+\/diff(\?|$)/;
  let failing = true, served = 0, diffGets = 0;
  await p.route(DIFF, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    diffGets++;
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.getByRole('radio', { name: 'History', exact: true }).click();
  const card = p.locator('[data-org-history] [data-diff]');
  check('History: the selected revision card is shown', await until(async () => (await card.count()) === 1, 15000));
  const alert = card.locator('[role=alert]').filter({ hasText: 'Diff not loaded' });
  check('History: the failed diff shows the role=alert "Diff not loaded" banner', await until(async () => (await alert.count()) === 1, 10000));
  check('History: the mocked failure was served', served > 0, `${served} served`);
  check('History: data-diff-state is not ready while the diff failed', (await card.getAttribute('data-diff-state')) !== 'ready');

  const retry = alert.getByRole('button', { name: 'Retry' });
  check('History: the banner offers a Retry button', (await retry.count()) === 1);
  const getsBefore = diffGets;
  failing = false;
  await retry.click();
  check('History: after Retry data-diff-state becomes ready', await until(async () => (await card.getAttribute('data-diff-state')) === 'ready', 10000), String(await card.getAttribute('data-diff-state')));
  check('History: Retry fetched the diff again', diffGets > getsBefore, `${diffGets - getsBefore} GETs`);
  check('History: after Retry the banner is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
