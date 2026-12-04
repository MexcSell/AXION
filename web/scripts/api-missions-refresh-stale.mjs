// api mode: the Missions list when a later reload of GET /missions fails (e.g. after a reconnect), after a good load.
// The rows from the last good load stay, a role=alert [data-missions-stale] says "Missions refresh failed: <error>.
// The list may be out of date." with a Retry button, and the "No … missions" empty state is not shown beside it.
// The page is opened on our own mission with the Archived filter, so the list holds only the pinned (open) mission and
// would otherwise show "No archived missions". The reload is triggered with loadSnapshot from the test hook, the same
// call the event stream makes on every (re)connect. The failure holds until just before the Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-missions-refresh-stale.mjs"  (the base URL comes from _base.mjs)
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

try {
  const id = await newMission(p, base, 'missions-refresh-stale');
  check('a mission of our own exists', !!id);
  if (id) {
    await p.goto(`${base}/missions/${id}?filter=archived`, { waitUntil: 'domcontentloaded' }); await settle(p);
    const listBox = p.locator('.mission-list');
    const row = p.locator(`.mission-list [data-mission="${id}"]`);
    const empty = listBox.getByText(/^No \w+ missions$/);
    const stale = p.locator('[data-missions-stale]');
    check('Missions: the list loads', await until(async () => p.evaluate(() => !!window.__axion?.data?.getState().loaded && typeof window.__axion?.loadSnapshot === 'function'), 15000));
    check('Missions: our mission row is shown', await until(async () => (await row.count()) === 1, 15000));
    check('before the failure the Archived filter shows its empty state', await until(async () => (await empty.count()) === 1, 10000));
    check('no stale alert after a good load', (await stale.count()) === 0);

    // every GET /missions answers 500 while failing is set, until just before the Retry click
    const MS = /\/api\/v1\/missions(\?|$)/;
    let failing = true, failed = 0, through = 0;
    await p.route(MS, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      through++;
      return route.continue().catch(() => {});
    });

    await p.evaluate(() => window.__axion.loadSnapshot().catch(() => undefined));
    check('the reload was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));

    check('a "may be out of date" alert appears', await until(async () => (await stale.count()) === 1, 10000));
    const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
    check('the alert says the missions may be out of date', /Missions refresh failed:\s*\S.*may be out of date/.test(text), text.slice(0, 160));
    check('the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
    check('the alert holds a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
    check('the mission row is still shown', (await row.count()) === 1);
    check('no "No … missions" empty state beside the alert', (await empty.count()) === 0);
    check('no fall back to the first-load error', (await p.locator('[data-missions-error]').count()) === 0);
    check('no successful read before the Retry click', through === 0, `through ${through}`);

    failing = false;
    await stale.getByRole('button', { name: 'Retry' }).click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await p.locator('[data-missions-stale]').count()) === 0, 10000));
    check('after Retry the mission row is still shown', (await row.count()) === 1);
    await p.unroute(MS).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
