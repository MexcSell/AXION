// api mode: the Agent hierarchy (Agents > Directory > Hierarchy) when a refresh of GET /organization/graph fails after a
// good load. The chart of the earlier load stays (agents drawn, [data-org-revision] note), a role=alert banner
// ([data-org-graph-stale]) says "Reporting lines may be out of date: <error>" with a Retry button, and the note says the
// revision may be out of date. The first-load error ([data-org-graph-error], "Reporting lines not loaded") is not shown.
// Retry reads again; on success the banner is gone and the note is back to "Org revision N · <note>".
// The refresh is triggered the way the app does it: deleting a mission of my own emits mission.deleted, which reloads the
// agent catalog, and a new catalog makes the hierarchy re-read GET /organization/graph.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-graph-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // phase 'ok': the real answer; 'fail': every GET /organization/graph answers 500 until just before the Retry click
  // (StrictMode runs effects twice in dev, so the failure holds instead of failing once).
  let phase = 'ok', failed = 0, through = 0;
  const re = /\/api\/v1\/organization\/graph(\?|$)/;
  await p.route(re, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (failed > 0) through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=directory&view=hierarchy', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const note = p.locator('[data-org-revision]');
  const nodes = p.locator('.ah-node');
  const stale = p.locator('[role="alert"][data-org-graph-stale]');
  const firstLoadError = p.locator('[data-org-graph-error]');
  check('the first load draws the hierarchy with its "Org revision N" note', await until(async () => (await note.count()) === 1 && (await nodes.count()) > 0, 20000));
  const revision = await note.getAttribute('data-org-revision').catch(() => null);
  const before = await nodes.count();
  check('no stale alert after a good load', (await stale.count()) === 0);
  check('the note does not say out of date after a good load', !/may be out of date/.test(await note.innerText().catch(() => '')));

  // the next GET /organization/graph fails; deleting a mission of my own reloads the catalog, which re-reads the graph
  phase = 'fail';
  const mission = await newMission(p, base, 'org-graph-stale');
  check('a mission of my own was created', !!mission, String(mission));
  if (mission) {
    const me = await (await p.request.get(base + '/api/v1/me')).json();
    const del = await p.request.delete(base + `/api/v1/missions/${mission}`, { headers: { 'x-csrf': me.me.csrf } });
    check('the mission was deleted to trigger a catalog refresh', del.ok(), String(del.status()));
  }
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('a role=alert out-of-date banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the banner says the reporting lines may be out of date, with the error', /Reporting lines may be out of date: mocked failure/.test(text), text);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the banner holds a Retry button', (await retry.count()) === 1);
  check('the chart of the earlier load is still shown', (await nodes.count()) === before && (await note.count()) === 1 && (await note.getAttribute('data-org-revision')) === revision, `nodes ${await nodes.count()} of ${before}`);
  check('the revision note says it may be out of date', /^Org revision \d+.*may be out of date/.test(await note.innerText().catch(() => '')), await note.innerText().catch(() => 'none'));
  check('the first-load error ("Reporting lines not loaded") is not shown', (await firstLoadError.count()) === 0 && (await p.getByText('Reporting lines not loaded').count()) === 0);
  check('the hierarchy does not fall back to Loading', (await p.getByText('Loading reporting lines…').count()) === 0);

  // the route works again; Retry reads again and the banner clears
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'ok';
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the note no longer says out of date', await until(async () => (await note.count()) === 1 && /^Org revision \d+/.test(await note.innerText()) && !/may be out of date/.test(await note.innerText()), 5000), await note.innerText().catch(() => 'none'));
  check('after Retry the hierarchy is still drawn', (await nodes.count()) > 0);
  await p.unroute(re).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
