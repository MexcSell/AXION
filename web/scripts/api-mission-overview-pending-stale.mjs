// api mode: a mission's Overview tab when a later snapshot reload (GET /missions) fails after a good load.
// The Missions list then says "may be out of date", so the Overview tab must not state "0 pending / nothing waiting" as fact:
// it shows [data-overview-pending-stale] "Pending decisions may be out of date" with Retry instead. Retry (loadSnapshot)
// with the API restored brings "nothing waiting" back. The script creates its own mission (no pending approvals). The reload
// is started with loadSnapshot from the test hook, as the event stream does on a reconnect; the failure holds until just before Retry.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-overview-pending-stale.mjs"  (the base URL comes from _base.mjs)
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
  const id = await newMission(p, base, 'mission-overview-pending-stale');
  check('a mission of our own exists', !!id);
  if (id) {
    await p.goto(`${base}/missions/${id}`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('Missions: the snapshot loads', await until(async () => p.evaluate(() => !!window.__axion?.data?.getState().loaded && typeof window.__axion?.loadSnapshot === 'function'), 15000));
    check('the mission is open', await until(async () => (await p.locator(`.mission-list [data-mission="${id}"]`).count()) === 1, 15000));

    const tab = p.locator('[role=tab][data-tab="Overview"]');
    check('the Overview tab is offered', await until(async () => (await tab.count()) === 1, 10000));
    await tab.click();
    const empty = p.getByText('nothing waiting', { exact: true });
    check('before the failure: "nothing waiting" is shown', await until(async () => (await empty.count()) === 1, 10000));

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
    check('the Missions list shows its stale alert', await until(async () => (await p.locator('[data-missions-stale]').count()) === 1, 10000));

    // open the Overview tab again with the failure in place
    await tab.click();
    const note = p.locator('[data-overview-pending-stale]');
    check('Overview: the pending-decisions stale note is shown', await until(async () => (await note.count()) === 1, 10000));
    const text = (await note.count()) ? (await note.innerText()).replace(/\s+/g, ' ') : '';
    check('Overview: the note says pending decisions may be out of date', /may be out of date/i.test(text), text.slice(0, 160));
    check('Overview: the note offers Retry', (await note.getByRole('button', { name: 'Retry' }).count()) === 1);
    check('Overview: no "nothing waiting" beside it', (await p.getByText('nothing waiting').count()) === 0);
    check('no successful read before the Retry click', through === 0, `through ${through}`);

    failing = false;
    await note.getByRole('button', { name: 'Retry' }).click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the stale note is gone', await until(async () => (await p.locator('[data-overview-pending-stale]').count()) === 0, 10000));
    check('after Retry "nothing waiting" is back', await until(async () => (await empty.count()) === 1, 10000));
    check('after Retry the Missions stale alert is gone', (await p.locator('[data-missions-stale]').count()) === 0);
    await p.unroute(MS).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
