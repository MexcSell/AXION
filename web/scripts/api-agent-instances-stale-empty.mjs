// api mode: the Live Instances panel (all agents) with zero visible rows, when a live-event refresh of GET /agent-instances
// fails. Only the role=alert [data-stale="instances"] with Retry shows (plus a hedged "None in the last successful load"),
// never the plain "No live instances" empty state, which would state as fact what the alert says may be out of date.
// After a successful Retry the alert is gone and the empty state comes back.
// GET /agent-instances is answered by the script (an empty list), so the check does not depend on the seed. The refresh is
// triggered the way the app does it: a new mission emits mission.created, which re-reads instances.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-agent-instances-stale-empty.mjs"  (the base URL comes from _base.mjs)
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
  // phase 'ok': an empty list; 'fail': every read answers 500 until just before the Retry click (StrictMode runs the
  // effect twice in dev, so the failure holds instead of failing once)
  let phase = 'ok', failed = 0, through = 0;
  await p.route(/\/api\/v1\/agent-instances(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (failed > 0) through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ instances: [] }) });
  });

  await p.goto(base + '/operations?tab=agents&sub=live-instances', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const empty = p.getByText('No live instances', { exact: true });
  const stale = p.locator('[role="alert"][data-stale="instances"]');
  check('the first load shows the "No live instances" empty state', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 20000));
  check('no instance rows are shown', (await p.locator('[data-instance]').count()) === 0);
  check('no stale alert after a good load', (await stale.count()) === 0);

  // the next GET /agent-instances fails; a new mission's mission.created event triggers the refresh
  phase = 'fail';
  const mission = await newMission(p, base, 'instances-stale-empty');
  check('a mission was created to trigger the refresh', !!mission, String(mission));
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('a role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the banner says the instances may be out of date', /Refresh failed, the instances shown may be out of date/.test(text), text);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the banner holds a Retry button', (await retry.count()) === 1);
  check('the "No live instances" empty state is not shown beside the alert', (await empty.count()) === 0);
  check('the panel does not fall back to Loading', (await p.getByText('Loading instances…').count()) === 0);

  // the route works again; Retry reads again, the banner clears and the empty state comes back
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'ok';
  if (await retry.count()) await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the "No live instances" empty state comes back', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
