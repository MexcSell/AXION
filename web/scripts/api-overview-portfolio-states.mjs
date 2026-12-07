// api mode: the Overview "Mission Portfolio" panel (?tab=portfolio) in each load state.
// 1. GET /missions is held: the panel shows a "Loading missions…" status, and no "No missions match" empty state.
// 2. The held reads then answer 500, and keep failing until just before the Retry click (the dev server's StrictMode may
//    run effects twice, so a fail-once mock is not enough): a role=alert "Missions not loaded" with Retry, and no empty state.
// 3. Retry, with the read answering an empty list and no filter set: "No missions yet" with a Start new action,
//    not "No missions match".
// 4. The real read (our own mission exists) through loadSnapshot from the test hook, then a search that matches nothing:
//    "No missions match" with Clear filters. Clear filters brings the rows back.
// The script creates its own mission first (_mission.mjs): the seeded DEMO missions are hidden by the web client.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-overview-portfolio-states.mjs"  (the base URL comes from _base.mjs)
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
  const id = await newMission(p, base, 'overview-portfolio');
  check('a mission of our own exists', !!id, String(id));

  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let mode = 'delay', held = 0, served = 0, emptied = 0, through = 0;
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

  await p.goto(base + '/overview?tab=portfolio', { waitUntil: 'domcontentloaded' });
  // not settle(): the live badge may wait on the held snapshot; the app shell is enough here
  await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
  const panel = p.locator('.panel', { has: p.locator('h2.panel-title', { hasText: 'Mission Portfolio' }) });
  const noMatch = panel.locator('.empty h4', { hasText: 'No missions match' });
  const noneYet = panel.locator('.empty h4', { hasText: 'No missions yet' });
  const anyEmpty = panel.locator('.empty');
  const status = panel.locator('[role=status]', { hasText: 'Loading missions…' });
  const alert = panel.locator('[role=alert]', { hasText: 'Missions not loaded' });

  // 1. loading
  check('Loading: the missions read is held', await until(async () => held > 0, 15000), `held ${held}`);
  check('Loading: the Mission Portfolio panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  check('Loading: a "Loading missions…" status is shown', await until(async () => (await status.count()) === 1, 15000));
  check('Loading: no "No missions match" while loading', (await noMatch.count()) === 0);
  check('Loading: no empty state at all while loading', (await anyEmpty.count()) === 0);
  check('Loading: no failure alert while loading', (await alert.count()) === 0);

  // 2. failed first load
  mode = 'fail';
  release();
  check('Failed: the mocked failure was served', await until(async () => served > 0, 10000), `served ${served}`);
  check('Failed: a role=alert "Missions not loaded" is shown', await until(async () => (await alert.count()) === 1, 10000));
  check('Failed: the alert names the error', /Missions not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
  check('Failed: the loading status is gone', (await status.count()) === 0);
  check('Failed: no "No missions match" after the failed load', (await noMatch.count()) === 0);
  check('Failed: no empty state at all after the failed load', (await anyEmpty.count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Failed: the alert offers Retry', (await retry.count()) === 1);
  check('Failed: no missions read got through before the Retry click', through === 0 && emptied === 0, `through ${through} emptied ${emptied}`);

  // 3. Retry, the read answers no missions; no filter is set
  mode = 'empty';
  await retry.click();
  check('Retry: the click reads the missions', await until(async () => emptied > 0, 5000, 25), `emptied ${emptied}`);
  check('Retry: the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('No missions: "No missions yet" is shown', await until(async () => (await noneYet.count()) === 1, 10000));
  check('No missions: the empty state offers Start new', (await anyEmpty.getByRole('button', { name: 'Start new' }).count()) === 1);
  check('No missions: no "No missions match"', (await noMatch.count()) === 0);
  check('No missions: no Clear filters', (await panel.getByRole('button', { name: 'Clear filters' }).count()) === 0);
  check('No missions: no loading status remains', (await status.count()) === 0);

  // 4. the real list (our mission), then a search that hides every mission
  mode = 'ok';
  await p.evaluate(() => window.__axion.loadSnapshot().catch(() => undefined));
  check('Real list: the read went through', await until(async () => through > 0, 10000), `through ${through}`);
  const count = panel.locator('.ov-pager span', { hasText: /^\d+ missions$/ });
  const nOf = async () => Number(((await count.first().textContent().catch(() => '')) ?? '').match(/^(\d+)/)?.[1] ?? 0);
  check('Real list: the portfolio lists missions', await until(async () => (await nOf()) > 0, 15000), `count ${await nOf()}`);
  check('Real list: no empty state', (await anyEmpty.count()) === 0);
  await panel.getByLabel('Search missions').fill('zz-no-such-mission-qq');
  check('Filtered: "No missions match" is shown', await until(async () => (await noMatch.count()) === 1, 10000));
  const clear = panel.getByRole('button', { name: 'Clear filters' });
  check('Filtered: the empty state offers Clear filters', (await clear.count()) === 1);
  check('Filtered: no "No missions yet"', (await noneYet.count()) === 0);
  await clear.click();
  check('Cleared: the search box is empty', await until(async () => (await panel.getByLabel('Search missions').inputValue()) === '', 5000));
  check('Cleared: the missions are listed again', await until(async () => (await nOf()) > 0 && (await anyEmpty.count()) === 0, 10000));
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
