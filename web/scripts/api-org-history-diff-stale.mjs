// api mode: Organization History when a re-read of the open revision's diff fails. The diff loads first; then every GET
// /organization/revisions/<seq>/diff answers 500 while a flag is set (StrictMode runs effects twice) and a re-read is
// triggered (bumpProposals, as an org.* event or a reconnect does). The diff lines and the impact list stay shown, a
// role=alert banner says the diff shown may be out of date, with Retry, and no 'Diff not loaded' text appears. The flag is
// cleared just before the Retry click: the diff is fetched again and the banner is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-history-diff-stale.mjs"  (the base URL comes from _base.mjs)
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
  // diff GETs pass until `failing` is set; it is cleared just before the Retry click
  const DIFF = /\/api\/v1\/organization\/revisions\/\d+\/diff(\?|$)/;
  let failing = false, served = 0, diffGets = 0;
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
  check('History: the diff loads (data-diff-state ready)', await until(async () => (await card.getAttribute('data-diff-state')) === 'ready', 15000));
  const lines = card.locator('.oa-hsec').filter({ hasText: 'Reporting lines' });
  const impact = card.locator('.oa-hsec').filter({ hasText: 'Active missions affected' });
  check('History: the diff lines are shown', await until(async () => (await lines.count()) === 1 && (await impact.count()) === 1, 5000));
  const linesText = await lines.innerText();
  const impactText = await impact.innerText();
  const notLoaded = card.getByText('Diff not loaded');
  const stale = card.locator('[role=alert]').filter({ hasText: /may be out of date/ });

  // a re-read fails: the diff stays and the banner says it may be out of date
  failing = true;
  await p.evaluate(async () => { (await import('/src/api/orgProposals.ts')).bumpProposals(); });
  check('re-read fails: the role=alert banner says the diff may be out of date', await until(async () => (await stale.count()) === 1, 10000));
  check('re-read fails: the mocked failure was served', served > 0, `${served} served`);
  check('re-read fails: the banner offers Retry', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('re-read fails: no "Diff not loaded" text', (await notLoaded.count()) === 0);
  check('re-read fails: the diff lines stay', (await lines.count()) === 1 && (await lines.innerText()) === linesText);
  check('re-read fails: the impact list stays', (await impact.count()) === 1 && (await impact.innerText()) === impactText);
  check('re-read fails: data-diff-state stays ready', (await card.getAttribute('data-diff-state')) === 'ready');

  const getsBefore = diffGets;
  failing = false;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('after Retry: the diff was fetched again', await until(async () => diffGets > getsBefore, 10000), `${diffGets - getsBefore} GETs`);
  check('after Retry: the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry: no "Diff not loaded" text', (await notLoaded.count()) === 0);
  check('after Retry: the diff lines are shown', (await lines.count()) === 1 && (await lines.innerText()) === linesText);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
