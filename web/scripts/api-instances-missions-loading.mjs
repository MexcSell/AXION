// api mode: the Live Instances tab while the missions snapshot loads and after it failed.
// The rows are kept only when their mission is in the missions list, so until that list has loaded no rows does not mean
// "No live instances".
// 1. GET /missions is held: the tab shows a "Loading missions…" status, not "No live instances".
// 2. The held reads then answer 500, and keep failing until just before the Retry click (the dev server's StrictMode may
//    run effects twice, so a fail-once mock is not enough): a role=alert with Retry is shown and there is no empty state.
// 3. Retry with the read now succeeding: the alert is gone and the instance row shows.
// GET /agent-instances is answered by the script (one live row on a mission the script creates), so the check does not
// depend on the seed (the seeded DEMO missions are hidden by the web client).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-instances-missions-loading.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const agent = list.agents?.[0];
  check('an agent exists', !!agent?.id);
  const mission = await newMission(p, base, 'instances-missions-loading');
  check('a mission of our own exists', !!mission, String(mission));
  if (agent?.id && mission) {
    const INST = 'iml-inst-1';
    const row = { id: INST, missionId: mission, agentId: agent.id, versionId: 'iml-v1', versionLabel: 'v1', state: 'working', task: 'Missions loading check task', progress: 30, simulated: false, createdAt: '2026-01-02T03:04:05.000Z', endedAt: null };
    await p.route(/\/api\/v1\/agent-instances(\?|$)/, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ instances: [row] }) });
    });

    // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
    const LIST = /\/api\/v1\/missions(\?.*)?$/;
    let mode = 'delay', held = 0, served = 0, through = 0;
    let release = () => {};
    const gate = new Promise((r) => { release = r; });
    await p.route(LIST, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (mode === 'delay') { held++; await gate; }
      if (mode === 'fail') { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      through++;
      return route.continue();
    });

    await p.goto(base + '/operations?tab=agents&sub=live-instances', { waitUntil: 'domcontentloaded' });
    // not settle(): the live badge may wait on the held snapshot; the app shell is enough here
    await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
    const empty = p.getByText('No live instances', { exact: true });
    const status = p.locator('[role=status]', { hasText: 'Loading missions…' });
    const alert = p.locator('[role=alert][data-instances-missions-error]');
    const inst = p.locator(`[data-instance="${INST}"]`);

    // 1. loading
    check('Loading: the missions read is held', await until(async () => held > 0, 15000), `held ${held}`);
    check('Loading: a "Loading missions…" status is shown', await until(async () => (await status.count()) === 1, 15000));
    check('Loading: no "No live instances" while loading', (await empty.count()) === 0);
    check('Loading: no failure alert while loading', (await alert.count()) === 0);

    // 2. failed first load
    mode = 'fail';
    release();
    check('Failed: the mocked failure was served', await until(async () => served > 0, 10000), `served ${served}`);
    check('Failed: a role=alert is shown', await until(async () => (await alert.count()) === 1, 10000));
    check('Failed: the alert names the error', /Missions not loaded: mocked failure/.test((await alert.textContent().catch(() => '')) ?? ''));
    check('Failed: the loading status is gone', (await status.count()) === 0);
    check('Failed: no "No live instances" after the failed load', (await empty.count()) === 0);
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('Failed: the alert offers Retry', (await retry.count()) === 1);
    check('Failed: no missions read got through before the Retry click', through === 0, `through ${through}`);

    // 3. Retry succeeds
    mode = 'ok';
    await retry.click();
    check('Retry: the click reads the missions', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('Retry: the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
    check('Retry: the instance row shows', await until(async () => (await inst.count()) === 1 && await inst.isVisible(), 10000));
    check('Retry: no "No live instances"', (await empty.count()) === 0);
    check('Retry: no loading status remains', (await status.count()) === 0);
    await p.unroute(LIST).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
