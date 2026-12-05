// api mode: Organization History with zero revisions, when a later refresh fails.
// GET /organization/revisions answers an empty list: "No revisions yet" shows. Then every list GET fails while `failing`
// is set and a refresh (bumpProposals) re-reads it. Only the data-history-error="stale" role=alert with Retry shows:
// never "No revisions yet" beside it. The flag is cleared just before the Retry click (StrictMode runs effects twice):
// the alert goes and "No revisions yet" is back. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-org-history-stale-empty.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // the revisions list GET answers an empty list, or a 500 while `failing` is set (the per-revision diff GETs are not touched)
  const LIST = /\/api\/v1\/organization\/revisions(\?|$)/;
  let failing = false, failed = 0, through = 0;
  await p.route(LIST, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ revisions: [] }) }).catch(() => {});
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.getByRole('radio', { name: 'History', exact: true }).click();
  const panel = p.locator('[data-org-history]');
  const alert = panel.locator('[role=alert][data-history-error]');
  const stale = panel.locator('[role=alert][data-history-error="stale"]');
  const empty = () => panel.getByText('No revisions yet').count();

  check('"No revisions yet" shows after the empty load', await until(async () => (await empty()) === 1, 15000));
  check('the empty list was served', through > 0, `through ${through}`);
  check('no alert after a good load', (await alert.count()) === 0);
  check('no revision cards', (await panel.locator('[data-revision]').count()) === 0);

  failing = true;
  const failedBefore = failed;
  await p.evaluate(async () => { (await import('/src/api/orgProposals.ts')).bumpProposals(); });
  check('the refresh was answered with the mocked failure', await until(async () => failed > failedBefore, 10000), `failed ${failed}`);
  check('the data-history-error=stale role=alert appears', await until(async () => (await stale.count()) === 1, 10000));
  const t = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the revisions shown may be out of date', /may be out of date/.test(t), t);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a visible Retry button', (await retry.count()) === 1 && await retry.isVisible());
  check('"No revisions yet" is not shown beside the stale alert', await until(async () => (await empty()) === 0, 5000));
  check('no "History not loaded" alert', (await panel.locator('[data-history-error="unloaded"]').count()) === 0);

  const throughBefore = through;
  failing = false;
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > throughBefore, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry "No revisions yet" is back', await until(async () => (await empty()) === 1, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
