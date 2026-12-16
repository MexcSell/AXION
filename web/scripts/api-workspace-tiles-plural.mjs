// api mode: the mission Workspace Overview tiles use the singular for 1 (same inline n === 1 rule as M-403 to M-412).
// The "Verified progress" subline reads "0/1 task" for a mission with one task and "0/2 tasks" for two; the "Artifacts"
// subline reads "1 immutable version" for one artifact version and "2 immutable versions" for two.
// The script creates its own mission (_mission.mjs) and sets the task counts in the data store through the test hook (a
// new real mission has no tasks yet). In api mode the mission-control provider has no artifacts, so the page's copy of
// src/data/missionControl.ts is answered with the dev server's own code plus a few lines that add test artifacts for
// the mission named in window.__axionTileArtifacts (nothing changes for any other mission).
// Run: ./scripts/api-e2e.sh api-workspace-tiles-plural.mjs  (the base URL comes from _base.mjs)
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
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

// test artifacts: window.__axionTileArtifacts = { id, n } gives that mission one artifact with n versions
const PATCH = `
;{
  const __tileOrig = getMissionControl;
  const __tileMemo = new WeakMap();
  getMissionControl = (m) => {
    const d = __tileOrig(m);
    const want = typeof window !== 'undefined' ? window.__axionTileArtifacts : undefined;
    if (!want || !m || want.id !== m.id) return d;
    const hit = __tileMemo.get(d);
    if (hit && hit.n === want.n) return hit.out;
    const versions = Array.from({ length: want.n }, (_, i) => ({ v: want.n - i, at: 0, by: 'test', note: 'tile check' }));
    const out = { ...d, artifacts: [{ id: 'tile-art-1', name: 'Tile check', type: 'doc', missionId: m.id, versions, tags: [], runnable: false }] };
    __tileMemo.set(d, { n: want.n, out });
    return out;
  };
}
`;
let rewritten = 0;
const MOD = /\/src\/data\/missionControl\.ts(\?|$)/;
await p.route(MOD, async (route) => {
  const res = await p.request.get(route.request().url());
  const code = await res.text();
  if (!/function getMissionControl\b/.test(code)) return route.fulfill({ response: res, body: code });
  rewritten++;
  return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${code}\n${PATCH}\n` });
});

const sub = (label) => p.locator('.kpi', { has: p.locator('.kpi-label', { hasText: label }) }).locator('.dim.ellipsis').first();

/** Sets the mission's task total and artifact versions to n, then reads both tile sublines. */
const tilesWith = async (id, n) => {
  let tasks = '', versions = '';
  await until(async () => {
    await p.evaluate(({ id, n }) => {
      window.__axionTileArtifacts = { id, n };
      window.__axion.data.setState((s) => ({ missions: s.missions.map((m) => (m.id === id ? { ...m, tasksVerified: 0, tasksTotal: n } : m)) }));
    }, { id, n });
    tasks = (await sub('Verified progress').innerText({ timeout: 2000 })).trim();
    versions = (await sub('Artifacts').innerText({ timeout: 2000 })).trim();
    return tasks.startsWith(`0/${n} task`) && versions.startsWith(`${n} immutable version`);
  }, 10000);
  return { tasks, versions };
};

try {
  const id = await newMission(p, base, 'api-workspace-tiles-plural');
  check('a mission of our own exists', !!id);
  if (id) {
    await p.goto(`${base}/missions/${id}`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('the snapshot loads', await until(async () => p.evaluate(() => !!window.__axion?.data?.getState().loaded), 15000));
    check('the mission is open', await until(async () => (await p.locator(`.mission-list [data-mission="${id}"]`).count()) === 1, 15000));
    check('the mission-control module was patched with test artifacts', rewritten > 0, String(rewritten));
    const tab = p.locator('[role=tab][data-tab="Overview"]');
    check('the Overview tab is offered', await until(async () => (await tab.count()) === 1, 10000));
    await tab.click();
    check('the overview tiles show', await until(async () => (await p.locator('.kpi').count()) >= 4, 10000));

    const one = await tilesWith(id, 1);
    check('one task: the Verified progress tile reads "0/1 task"', one.tasks === '0/1 task', one.tasks);
    check('one task: the tile ends in "/1 task", not "/1 tasks"', /\/1 task$/.test(one.tasks), one.tasks);
    check('one version: the Artifacts tile reads "1 immutable version"', one.versions === '1 immutable version', one.versions);

    const two = await tilesWith(id, 2);
    check('two tasks: the Verified progress tile reads "0/2 tasks"', two.tasks === '0/2 tasks', two.tasks);
    check('two versions: the Artifacts tile reads "2 immutable versions"', two.versions === '2 immutable versions', two.versions);
  }
  await p.unroute(MOD).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
