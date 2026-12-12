// api mode: the mission lifecycle dialogs use the singular for 1 (as M-403 / M-404 did for other count labels).
// 1. Start (DL-04) for a one-agent mission reads "1 agent", never "1 agents".
// 2. Pause (DL-05) with one working node reads "1 agent is working"; with no working node "0 agents are working".
// The script creates its own mission, sets its agent list in the data store through the test hook, and answers the
// page's GET /missions/:id/hierarchy with a fixed node list (a new real mission has no working node yet).
// Run: ./scripts/api-e2e.sh mission-lifecycle-dialog-plurals.mjs  (the base URL comes from _base.mjs)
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

const node = (i, state) => ({ instanceId: `e2e-plural-${i}`, agentId: i === 0 ? 'researcher-01' : 'analyst-01', task: 'Plural check', state, tasks: 0, pending: 0, progress: 0 });
/** The node states the hierarchy route answers with on the next page load. */
let states = [];
const text = async (loc) => (await loc.innerText()).replace(/\s+/g, ' ');

/** Opens /missions on page p with the mission loaded, then the given dialog; its locator, or null. */
const openOn = async (page, id, dialog, dlId) => {
  await page.goto(`${base}/missions`, { waitUntil: 'domcontentloaded' }); await settle(page);
  const loaded = await until(async () => page.evaluate((id) => !!window.__axion?.data?.getState().loaded && window.__axion.data.getState().missions.some((m) => m.id === id), id), 15000);
  if (!loaded) return null;
  await page.evaluate(({ id, dialog }) => window.__axion.openDialog(dialog, { missionId: id }), { id, dialog });
  const dlg = page.locator(`[data-dialog="${dlId}"]`).first();
  await dlg.waitFor({ timeout: 8000 });
  return dlg;
};

try {
  const id = await newMission(p, base, 'mission-lifecycle-dialog-plurals');
  check('a mission of our own exists', !!id);
  if (id) {
    const HIER = new RegExp(`/api/v1/missions/${id}/hierarchy(\\?|$)`);
    await ctx.route(HIER, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nodes: states.map((s, i) => node(i, s)), edges: [] }) }));

    // ------------------------------------------------------------ Start: a one-agent mission
    const start = await openOn(p, id, 'mission-start', 'DL-04');
    check('the Start dialog opens', !!start);
    if (start) {
      let got = '';
      const one = await until(async () => {
        await p.evaluate((id) => window.__axion.data.setState((s) => ({ missions: s.missions.map((m) => (m.id === id ? { ...m, agentIds: ['researcher-01'] } : m)) })), id);
        got = await text(start);
        return /\b1 agent\b/.test(got);
      });
      check('Start reads "1 agent"', one, got.slice(0, 200));
      check('Start has no "1 agents"', !/\b1 agents\b/.test(got), got.slice(0, 200));
    }

    // ------------------------------------------------------------ Pause: one working node
    states = ['working', 'idle'];
    const q = await ctx.newPage();
    q.on('pageerror', (e) => errors.push(e.message));
    const pause1 = await openOn(q, id, 'mission-pause', 'DL-05');
    check('the Pause dialog opens (one working)', !!pause1);
    if (pause1) {
      let got = '';
      const ok = await until(async () => { got = await text(pause1); return got.includes('1 agent is working'); });
      check('Pause reads "1 agent is working"', ok, got.slice(0, 200));
      check('Pause has no "1 agents"', !/\b1 agents\b/.test(got), got.slice(0, 200));
    }
    await q.close();

    // ------------------------------------------------------------ Pause: no working node
    states = ['idle'];
    const r = await ctx.newPage();
    r.on('pageerror', (e) => errors.push(e.message));
    const pause0 = await openOn(r, id, 'mission-pause', 'DL-05');
    check('the Pause dialog opens (none working)', !!pause0);
    if (pause0) {
      // the node list has loaded once the idle node's fixture answer is in; the count stays 0 either way
      let got = '';
      const ok = await until(async () => { got = await text(pause0); return got.includes('0 agents are working'); });
      check('Pause reads "0 agents are working"', ok, got.slice(0, 200));
    }
    await r.close();
    await ctx.unroute(HIER).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
