// api mode: the Missions list while the first missions snapshot loads.
// Until the snapshot has loaded, no rows does not mean "No active missions", so the list shows a "Loading missions…" status
// and not the empty state with its Add Mission button.
// 1. GET /missions is held: the list shows role=status "Loading missions…", no "No … missions" text, no empty-state Add Mission.
// 2. The read is released: the loading status goes and either the mission rows or the real empty state show.
// The script creates its own mission (the seeded DEMO missions are hidden by the web client).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-missions-list-loading.mjs"  (the base URL comes from _base.mjs)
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
  const mission = await newMission(p, base, 'missions-list-loading');
  check('a mission of our own exists', !!mission, String(mission));

  // only the list read (GET /api/v1/missions), not one mission's read (/missions/:id)
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  let held = 0;
  let release = () => {};
  const gate = new Promise((r) => { release = r; });
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    held++;
    await gate;
    return route.continue();
  });

  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
  const list = p.locator('.mission-list');
  const status = list.locator('[role=status]', { hasText: 'Loading missions…' });
  const emptyText = list.getByText(/^No .* missions$/);
  const noActive = p.getByText('No active missions', { exact: true });
  const addBtn = list.getByRole('button', { name: /Add Mission/ });
  const rows = list.locator('[data-journey="mission-row"]');

  // 1. loading
  check('Loading: the missions read is held', await until(async () => held > 0, 15000), `held ${held}`);
  check('Loading: the list is shown', await until(async () => (await list.count()) === 1, 15000));
  check('Loading: a "Loading missions…" status is shown in the list', await until(async () => (await status.count()) === 1, 15000));
  check('Loading: no "No active missions" text', (await noActive.count()) === 0);
  check('Loading: no "No … missions" empty state in the list', (await emptyText.count()) === 0);
  check('Loading: no Add Mission empty-state button in the list', (await addBtn.count()) === 0);

  // 2. released
  release();
  check('Loaded: the loading status is gone', await until(async () => (await status.count()) === 0, 15000));
  check('Loaded: the rows or the real empty state show', await until(async () => (await rows.count()) > 0 || ((await emptyText.count()) === 1 && (await addBtn.count()) === 1), 15000),
    `rows ${await rows.count().catch(() => -1)}`);
  await p.unroute(LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
