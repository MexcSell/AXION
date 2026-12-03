// api mode: an agent profile's Instances tab when a live-event refresh of GET /agent-instances fails after a good load.
// The instance row of the earlier load stays (data-instance), and a role=alert ([data-stale="instances"]) says the refresh
// failed and the instances shown may be out of date, with a Retry button. Retry reads again; on success the alert is gone.
// GET /agent-instances is answered by the script (one row on a mission the script creates), so the check does not depend
// on the seed. The refresh is triggered the way the app does it: a new mission emits mission.created, which re-reads instances.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-agent-instances-stale.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const agent = list.agents?.[0];
  check('an agent exists', !!agent?.id);
  const mission = await newMission(p, base, 'instances-stale');
  check('a mission of my own was created', !!mission, String(mission));
  if (agent?.id && mission) {
    const INST = 'is-inst-1';
    const row = { id: INST, missionId: mission, agentId: agent.id, versionId: 'is-v1', versionLabel: 'v1', state: 'working', task: 'Stale check task', progress: 40, simulated: false, createdAt: '2026-01-02T03:04:05.000Z', endedAt: null };
    // phase 'ok': the fixed row; 'fail': every read answers 500 until just before the Retry click (StrictMode runs the
    // effect twice in dev, so the failure holds instead of failing once)
    let phase = 'ok', failed = 0, through = 0;
    await p.route(/\/api\/v1\/agent-instances(\?|$)/, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const mine = route.request().url().includes('agentId=');
      if (phase === 'fail') { if (mine) failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (mine && failed > 0) through++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ instances: [row] }) });
    });

    await p.goto(base + `/agents/${agent.id}?tab=instances`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const inst = p.locator(`[data-instance="${INST}"]`);
    const stale = p.locator('[role="alert"][data-stale="instances"]');
    check('the first load shows the instance row', await until(async () => (await inst.count()) === 1 && await inst.isVisible(), 20000));
    check('no stale alert after a good load', (await stale.count()) === 0);

    // the next GET /agent-instances fails; a new mission's mission.created event triggers the refresh
    phase = 'fail';
    const second = await newMission(p, base, 'instances-stale-refresh');
    check('a second mission was created to trigger the refresh', !!second, String(second));
    check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
    check('a role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
    const text = (await stale.count()) ? await stale.innerText() : '';
    check('the banner says the instances may be out of date', /Refresh failed, the instances shown may be out of date/.test(text), text);
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the banner holds a Retry button', (await retry.count()) === 1);
    check('the instance row of the earlier load is still visible', (await inst.count()) === 1 && await inst.isVisible());
    check('the panel does not fall back to Loading', (await p.getByText('Loading instances…').count()) === 0);

    // the route works again; Retry reads again and the banner clears
    check('no successful read before the Retry click', through === 0, `through ${through}`);
    phase = 'ok';
    await retry.click();
    check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
    check('after Retry the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
    check('after Retry the instance row is still shown', (await inst.count()) === 1 && await inst.isVisible());
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
