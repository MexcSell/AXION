// api mode: Organization History when GET /organization/revisions fails. (a) The first read fails (every list GET answers
// 500 while a flag is set; StrictMode runs effects twice): only the role=alert 'History not loaded' banner with Retry is
// shown, not the 'No revisions yet' empty state. The flag is cleared just before the Retry click and the revision cards
// load. (b) A later refresh fails: the revision cards stay and the banner says they may be out of date, with Retry.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-history-error-alert.mjs"  (the base URL comes from _base.mjs)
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
  // every revisions list GET fails while `failing` is set (the per-revision diff GETs are not touched)
  const LIST = /\/api\/v1\/organization\/revisions(\?|$)/;
  let failing = true, served = 0, listGets = 0;
  await p.route(LIST, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    listGets++;
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.getByRole('radio', { name: 'History', exact: true }).click();
  const panel = p.locator('[data-org-history]');
  const cards = panel.locator('[data-revision]');
  const alertOf = (re) => panel.locator('[role=alert]').filter({ hasText: re });

  // (a) the first read fails
  const notLoaded = alertOf(/History not loaded/);
  check('first load fails: the role=alert "History not loaded" banner is shown', await until(async () => (await notLoaded.count()) === 1, 15000));
  check('first load fails: the mocked failure was served', served > 0, `${served} served`);
  check('first load fails: the banner offers Retry', (await notLoaded.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('first load fails: no "No revisions yet" empty state', (await panel.getByText('No revisions yet').count()) === 0);
  check('first load fails: no "Loading history" status', (await panel.getByText('Loading history').count()) === 0);
  check('first load fails: no revision cards', (await cards.count()) === 0);

  const before = listGets;
  failing = false;
  await notLoaded.getByRole('button', { name: 'Retry' }).click();
  check('after Retry: the revision cards load', await until(async () => (await cards.count()) > 0, 10000));
  check('after Retry: the list was fetched again', listGets > before, `${listGets - before} GETs`);
  check('after Retry: the banner is gone', await until(async () => (await panel.locator('[role=alert]').filter({ hasText: /History not loaded|may be out of date/ }).count()) === 0, 5000));
  const shown = await cards.count();

  // (b) a later refresh fails: the cards stay and the banner says they may be out of date
  failing = true;
  const servedBefore = served;
  await p.evaluate(async () => { (await import('/src/api/orgProposals.ts')).bumpProposals(); });
  const stale = alertOf(/may be out of date/);
  check('refresh fails: the role=alert banner says the revisions may be out of date', await until(async () => (await stale.count()) === 1, 10000));
  check('refresh fails: the mocked failure was served again', served > servedBefore, `${served - servedBefore} served`);
  check('refresh fails: the banner offers Retry', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('refresh fails: the banner does not say "not loaded"', (await alertOf(/History not loaded/).count()) === 0);
  check('refresh fails: the revision cards stay', (await cards.count()) === shown, `${await cards.count()} of ${shown}`);
  check('refresh fails: no "No revisions yet" empty state', (await panel.getByText('No revisions yet').count()) === 0);

  failing = false;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('after the second Retry: the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after the second Retry: the revision cards are shown', (await cards.count()) === shown);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
