// api mode: Organization History shows a small dim 'loaded HH:MM' stamp next to the 'active rev' chip, set on every
// successful read of GET /organization/revisions (first load, a refresh, Retry) and kept unchanged by a failed one.
// The failure mock holds while a flag is set (StrictMode runs effects twice); the flag is cleared just before each Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-history-loaded-at.mjs"  (the base URL comes from _base.mjs)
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
  const LIST = /\/api\/v1\/organization\/revisions(\?|$)/;
  let failing = true, served = 0;
  await p.route(LIST, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.getByRole('radio', { name: 'History', exact: true }).click();
  const panel = p.locator('[data-org-history]');
  const stamp = panel.locator('[data-history-loaded]');
  const at = async () => Number(await stamp.getAttribute('data-history-loaded'));
  const alertOf = (re) => panel.locator('[role=alert]').filter({ hasText: re });
  const bump = () => p.evaluate(async () => { (await import('/src/api/orgProposals.ts')).bumpProposals(); });

  // the first read fails: no stamp yet, the existing alert is unchanged
  const notLoaded = alertOf(/History not loaded/);
  check('first load fails: the "History not loaded" alert is shown', await until(async () => (await notLoaded.count()) === 1, 15000));
  check('first load fails: the mocked failure was served', served > 0);
  check('first load fails: no "loaded" stamp', (await stamp.count()) === 0);

  // Retry succeeds: the stamp appears next to the active rev chip
  failing = false;
  await notLoaded.getByRole('button', { name: 'Retry' }).click();
  check('after Retry: the "loaded HH:MM" stamp is shown', await until(async () => (await stamp.count()) === 1, 10000));
  const text = (await stamp.textContent())?.trim() ?? '';
  check('the stamp reads "loaded HH:MM"', /^loaded \d{2}:\d{2}$/.test(text), text);
  check('the stamp is dim', /\bdim\b/.test((await stamp.getAttribute('class')) ?? ''));
  check('the stamp sits next to the active rev chip', await stamp.evaluate((el) => !!el.parentElement?.querySelector('[data-history-latest]')));
  const t1 = await at();
  check('the stamp time is now', Math.abs(Date.now() - t1) < 60_000, String(t1));

  // a successful refresh moves the stamp forward
  await new Promise((r) => setTimeout(r, 1100));
  await bump();
  check('a successful refresh updates the stamp', await until(async () => (await at()) > t1, 10000));
  const t2 = await at();

  // a failed refresh keeps the stamp; Retry moves it forward
  failing = true;
  const servedBefore = served;
  await new Promise((r) => setTimeout(r, 1100));
  await bump();
  const stale = alertOf(/may be out of date/);
  check('refresh fails: the stale alert is shown', await until(async () => (await stale.count()) === 1, 10000));
  check('refresh fails: the mocked failure was served again', served > servedBefore);
  check('refresh fails: the stamp is kept unchanged', (await stamp.count()) === 1 && (await at()) === t2);
  failing = false;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('after the second Retry: the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after the second Retry: the stamp is updated', await until(async () => (await at()) > t2, 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
