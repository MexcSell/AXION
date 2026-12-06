// api mode: a mission's Timeline tab (and the Overview "Recent staffing activity" panel) when a later snapshot reload
// (GET /missions) fails after a good load. With no staffing events they must not state "No staffing events yet" as fact:
// they show [data-timeline-stale] / [data-staffing-stale] "Staffing events may be out of date" with Retry instead.
// Retry (loadSnapshot) with the API restored brings the empty state back.
// A new mission always gets a first staffing log line on the server, so this script serves its own mission with an empty
// staffing log: GET /missions and GET /missions/:id are read through the page session and the log of that mission emptied.
// The reload is started with loadSnapshot from the test hook; the failure holds until just before the Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-timeline-stale.mjs"  (the base URL comes from _base.mjs)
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
  const id = await newMission(p, base, 'timeline-stale');
  check('a mission of our own exists', !!id);
  if (id) {
    // GET /missions (the snapshot) and GET /missions/:id (a single refresh); not /missions/:id/hierarchy and the like
    const MS = /\/api\/v1\/missions(\/[^/?]+)?(\?|$)/;
    const noLog = (m) => { if (m && m.id === id && m.staffing) m.staffing = { ...m.staffing, log: [] }; };
    let failing = false, phase = 'load', failed = 0, through = 0;
    await p.route(MS, async (route) => {
      const req = route.request();
      if (req.method() !== 'GET') return route.continue().catch(() => {});
      const list = /\/api\/v1\/missions(\?|$)/.test(req.url());
      if (list && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      if (list && phase === 'retry') through++;
      try {
        const r = await p.request.get(req.url());
        const body = await r.json();
        if (Array.isArray(body?.missions)) body.missions.forEach(noLog);
        if (body?.mission) noLog(body.mission);
        return route.fulfill({ status: r.status(), contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
      } catch { return route.continue().catch(() => {}); }
    });

    await p.goto(`${base}/missions/${id}`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('Missions: the snapshot loads', await until(async () => p.evaluate(() => !!window.__axion?.data?.getState().loaded && typeof window.__axion?.loadSnapshot === 'function'), 15000));
    check('the mission is open', await until(async () => (await p.locator(`.mission-list [data-mission="${id}"]`).count()) === 1, 15000));
    const emptyText = p.getByText('No staffing events yet');
    check('before the failure: the Overview says "No staffing events yet"', await until(async () => (await emptyText.count()) >= 1, 10000));

    // every GET /missions answers 500 while failing is set, until just before the Retry click
    failing = true; phase = 'fail';
    await p.evaluate(() => window.__axion.loadSnapshot().catch(() => undefined));
    check('the reload was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
    check('the Missions list shows its stale alert', await until(async () => (await p.locator('[data-missions-stale]').count()) === 1, 10000));
    check('Overview: the staffing panel shows its stale note', await until(async () => (await p.locator('[data-staffing-stale]').count()) === 1, 10000));

    const tab = p.locator('[role=tab][data-tab="Timeline"]');
    check('the Timeline tab is offered', await until(async () => (await tab.count()) === 1, 10000));
    await tab.click();
    const note = p.locator('[data-timeline-stale]');
    check('Timeline: the stale note is shown', await until(async () => (await note.count()) === 1, 10000));
    const text = (await note.count()) ? (await note.innerText()).replace(/\s+/g, ' ') : '';
    check('Timeline: the note says staffing events may be out of date', /staffing events may be out of date/i.test(text), text.slice(0, 160));
    check('Timeline: the note offers Retry', (await note.getByRole('button', { name: 'Retry' }).count()) === 1);
    check('Timeline: no "No staffing events yet" beside it', await until(async () => (await emptyText.count()) === 0, 5000));
    check('no successful snapshot read before the Retry click', through === 0, `through ${through}`);

    failing = false; phase = 'retry';
    await note.getByRole('button', { name: 'Retry' }).click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the stale note is gone', await until(async () => (await p.locator('[data-timeline-stale]').count()) === 0, 10000));
    check('after Retry "No staffing events yet" is back', await until(async () => (await emptyText.count()) === 1, 10000));
    check('after Retry the Missions stale alert is gone', (await p.locator('[data-missions-stale]').count()) === 0);
    await p.unroute(MS).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
