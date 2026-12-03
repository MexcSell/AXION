// api mode: an agent profile's Evolution tab when a catalog refresh re-reads GET /agents/:id and that read fails after a
// good load. The version list of the earlier load stays ([data-versions]), and a role=alert ([data-stale="versions"]) says
// the refresh failed and the versions shown may be out of date, with a Retry button. Retry reads again; on success the alert
// is gone. The refresh is triggered the way the app does it: deleting a mission of my own emits mission.deleted, which
// reloads the agent catalog, and a new catalog makes the versions panel re-read GET /agents/:id.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-agent-versions-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const reEscape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errors = [];

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const agent = list.agents?.[0];
  check('an agent exists', !!agent?.id);
  if (agent?.id) {
    // phase 'ok': the real answer; 'fail': every GET /agents/:id answers 500 until just before the Retry click (StrictMode
    // runs effects twice in dev, so the failure holds instead of failing once). GET /agents (the catalog) is never touched.
    let phase = 'ok', failed = 0, through = 0;
    await p.route(new RegExp(`/api/v1/agents/${reEscape(encodeURIComponent(agent.id))}(\\?|$)`), (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (failed > 0) through++;
      return route.continue();
    });

    await p.goto(base + `/agents/${agent.id}?tab=evolution`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const versions = p.locator('[data-versions]');
    const rows = p.locator('[data-versions] [data-version]');
    const stale = p.locator('[role="alert"][data-stale="versions"]');
    check('the first load shows the version list', await until(async () => (await versions.count()) === 1 && await versions.isVisible() && (await rows.count()) > 0, 20000));
    const before = await rows.count();
    check('no stale alert after a good load', (await stale.count()) === 0);

    // the next GET /agents/:id fails; deleting a mission of my own reloads the catalog, which re-reads the versions
    phase = 'fail';
    const mission = await newMission(p, base, 'versions-stale');
    check('a mission of my own was created', !!mission, String(mission));
    if (mission) {
      const me = await (await p.request.get(base + '/api/v1/me')).json();
      const del = await p.request.delete(base + `/api/v1/missions/${mission}`, { headers: { 'x-csrf': me.me.csrf } });
      check('the mission was deleted to trigger a catalog refresh', del.ok(), String(del.status()));
    }
    check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
    check('a role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
    const text = (await stale.count()) ? await stale.innerText() : '';
    check('the banner says the versions may be out of date', /Refresh failed, the versions shown may be out of date/.test(text), text);
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the banner holds a Retry button', (await retry.count()) === 1);
    check('the version list of the earlier load is still shown', (await versions.count()) === 1 && await versions.isVisible() && (await rows.count()) === before, `rows ${await rows.count()} of ${before}`);
    check('the panel does not fall back to Loading', (await p.getByText('Loading versions…').count()) === 0);
    check('the first-load error is not shown', (await p.getByText('The versions could not be read').count()) === 0);

    // the route works again; Retry reads again and the banner clears
    check('no successful read before the Retry click', through === 0, `through ${through}`);
    phase = 'ok';
    await retry.click();
    check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
    check('after Retry the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
    check('after Retry the version list is still shown', (await versions.count()) === 1 && (await rows.count()) === before);
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
