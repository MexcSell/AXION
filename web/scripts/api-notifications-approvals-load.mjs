// api mode: the Notifications Pending tab's "Approvals waiting" panel (and the Resolved tab's "Decisions" panel), which are
// built from the missions snapshot, while that snapshot loads, after it failed, and after a later refresh failed.
// 1. GET /missions is held: the panel shows a role=status "Loading approvals…", not "No approvals waiting".
// 2. The held reads then answer 500, and keep failing until just before the Retry click (the dev server's StrictMode may
//    run effects twice, so a fail-once mock is not enough): a role=alert "Approvals not loaded" with Retry, no empty text.
// 3. Retry with the read now succeeding: the alert is gone, approval rows or "No approvals waiting" are shown.
// 4. With zero missions (the script answers an empty list), a refresh that fails shows only the "may be out of date" alert
//    on Pending and on Resolved, without the empty texts. Retry clears it and the empty text comes back.
// The script creates its own mission first (_mission.mjs): the seeded DEMO missions are hidden by the web client.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-notifications-approvals-load.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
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
  const id = await newMission(p, base, 'notifications-approvals');
  check('a mission of our own exists', !!id, String(id));

  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let mode = 'delay', held = 0, served = 0, through = 0, emptied = 0;
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (mode === 'delay') { held++; await gate; }
    if (mode === 'fail') { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    if (mode === 'empty') { emptied++; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ missions: [] }) }).catch(() => {}); }
    through++;
    return route.continue().catch(() => {});
  });

  await p.goto(base + '/notifications?tab=pending', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
  const panelOf = (title) => p.locator('.panel', { has: p.locator('h2.panel-title', { hasText: title }) });
  const panel = panelOf('Approvals waiting');
  const empty = panel.getByText('No approvals waiting', { exact: false });
  const status = panel.locator('[role=status]', { hasText: 'Loading' });
  const alert = panel.locator('[role=alert]', { hasText: 'Approvals not loaded' });
  const stale = panel.locator('[role=alert][data-approvals-stale]');

  // 1. loading
  check('Loading: the missions read is held', await until(async () => held > 0, 15000), `held ${held}`);
  check('Loading: a role=status "Loading approvals…" is shown', await until(async () => (await status.count()) === 1, 15000));
  check('Loading: no "No approvals waiting" while loading', (await empty.count()) === 0);
  check('Loading: no failure alert while loading', (await alert.count()) === 0);

  // 2. failed first load
  mode = 'fail';
  release();
  check('Failed: the mocked failure was served', await until(async () => served > 0, 10000), `served ${served}`);
  check('Failed: a role=alert "Approvals not loaded" is shown', await until(async () => (await alert.count()) === 1, 10000));
  check('Failed: the alert names the error', /Approvals not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
  check('Failed: the loading status is gone', (await status.count()) === 0);
  check('Failed: no "No approvals waiting" after the failed load', (await empty.count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Failed: the alert offers Retry', (await retry.count()) === 1);
  check('Failed: no missions read got through before the Retry click', through === 0, `through ${through}`);

  // 3. Retry succeeds
  mode = 'ok';
  await retry.click();
  check('Retry: the click reads the missions', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('Retry: the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  const rows = panel.locator('.nt-appr');
  check('Retry: approval rows or "No approvals waiting" appear', await until(async () => (await rows.count()) > 0 || (await empty.count()) === 1, 10000), `rows ${await rows.count()}`);
  check('Retry: no loading status remains', (await status.count()) === 0);

  // 4. zero approvals, then a refresh that fails: only the stale alert
  mode = 'empty';
  check('the test hook offers loadSnapshot', await until(async () => p.evaluate(() => typeof window.__axion?.loadSnapshot === 'function'), 10000));
  await p.evaluate(() => window.__axion.loadSnapshot().catch(() => undefined));
  check('Empty: the empty list was served', await until(async () => emptied > 0, 10000), `emptied ${emptied}`);
  check('Empty: "No approvals waiting" is shown', await until(async () => (await empty.count()) === 1 && (await rows.count()) === 0, 10000));

  mode = 'fail';
  const before = served;
  await p.evaluate(() => window.__axion.loadSnapshot().catch(() => undefined));
  check('Stale: the refresh got the mocked failure', await until(async () => served > before, 10000), `served ${served}`);
  check('Stale: the "may be out of date" alert is shown', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  check('Stale: it is the only alert in the panel', (await panel.locator('[role=alert]').count()) === 1);
  check('Stale: no "No approvals waiting" beside it', (await empty.count()) === 0);
  check('Stale: no loading status', (await status.count()) === 0);
  const staleRetry = stale.getByRole('button', { name: 'Retry' });
  check('Stale: the alert offers Retry', (await staleRetry.count()) === 1);

  // the Resolved tab's Decisions panel shows the same stale state (switched by click, so loaded data is kept)
  await p.locator('[role=tab][data-tab="Resolved"]').click();
  const dec = panelOf('Decisions');
  const decStale = dec.locator('[role=alert][data-approvals-stale]');
  const decEmpty = dec.getByText('Decisions made in Pending appear here', { exact: false });
  check('Resolved: the Decisions stale alert is shown', await until(async () => (await decStale.count()) === 1 && await decStale.isVisible(), 10000));
  check('Resolved: no empty Decisions text beside it', (await decEmpty.count()) === 0);
  await p.locator('[role=tab][data-tab="Pending"]').click();
  check('Pending again: the stale alert is still shown', await until(async () => (await stale.count()) === 1, 10000));

  // Retry with the read restored: the alert goes, the empty text comes back
  mode = 'empty';
  const emptiedBefore = emptied;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('Retry (stale): the click reads the missions', await until(async () => emptied > emptiedBefore, 5000, 25), `emptied ${emptied}`);
  check('Retry (stale): the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('Retry (stale): "No approvals waiting" is back', await until(async () => (await empty.count()) === 1, 10000));
  await p.locator('[role=tab][data-tab="Resolved"]').click();
  check('Resolved after Retry: no stale alert', await until(async () => (await decStale.count()) === 0, 10000));
  check('Resolved after Retry: the empty Decisions text is back', await until(async () => (await decEmpty.count()) === 1, 10000));

  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
