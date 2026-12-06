// api mode: the Task flow tab of a mission with no tasks, when a later reload of GET /missions/:id/tasks fails.
// Beside the role=alert stale note (with Retry) the tab must not say "No tasks yet"; a neutral "None in the last
// successful load." shows instead. After a successful Retry the note is gone and "No tasks yet" comes back.
// The script creates its own mission (_mission.mjs newMission; a real mission gets no tasks). The reload is started the
// way a reconnect does it (refreshLoadedMissionControl); the failure holds until just before the Retry click (StrictMode).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-task-flow-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const EMPTY = 'No tasks yet';
const NEUTRAL = 'None in the last successful load.';
const countText = async (t) => p.getByText(t, { exact: true }).count();

try {
  const mid = await newMission(p, base, 'task-flow-stale-empty');
  check('a mission of our own exists', !!mid);
  if (mid) {
    const tr = await p.request.get(base + `/api/v1/missions/${encodeURIComponent(mid)}/tasks`);
    const tj = await tr.json().catch(() => null);
    const list = Array.isArray(tj) ? tj : (tj?.tasks ?? null);
    check('the mission has no tasks', tr.status() === 200 && Array.isArray(list) && list.length === 0, String(tr.status()));

    let fail = false, failed = 0, passed = 0;
    const re = new RegExp(`/api/v1/missions/${mid}/tasks(\\?.*)?$`);
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (fail) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      passed++;
      return route.continue().catch(() => {});
    });

    // ---- a good load with no tasks
    await p.goto(base + `/missions/${mid}?tab=task-flow`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    check(`the first load shows "${EMPTY}"`, await until(async () => (await countText(EMPTY)) === 1, 20000));
    const stale = p.locator('[role=alert][data-part="tasks"]').filter({ hasText: /may be out of date/ });
    check('no stale note after a good load', (await stale.count()) === 0);
    check('no neutral note after a good load', (await p.locator('[data-task-flow-stale-empty]').count()) === 0);

    // ---- a reload fails
    fail = true;
    const before = failed;
    const started = await p.evaluate(async () => { const mc = await import('/src/api/missionControl.ts'); mc.refreshLoadedMissionControl(); return true; }).catch((e) => String(e));
    check('the reload was started', started === true, String(started));
    check('the mocked reload failure was served', await until(async () => failed > before, 8000), String(failed - before));
    check('a role=alert says the tasks may be out of date', await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the note offers Retry', (await retry.count()) === 1);
    check(`"${EMPTY}" is not shown beside the alert`, (await countText(EMPTY)) === 0);
    check(`a neutral "${NEUTRAL}" line is shown`, (await p.locator('[data-task-flow-stale-empty]').filter({ hasText: NEUTRAL }).count()) === 1);
    check('no "Could not load" error replaces the view', (await p.locator('[role=alert][data-state="error"]').count()) === 0);

    // ---- Retry succeeds
    if ((await retry.count()) === 1) {
      const ok = passed;
      fail = false;
      await retry.click();
      check('Retry reads again', await until(async () => passed > ok, 4000, 50), `${ok} → ${passed}`);
      check('after Retry the note goes away', await until(async () => (await stale.count()) === 0, 8000));
      check(`after Retry "${EMPTY}" comes back`, await until(async () => (await countText(EMPTY)) === 1, 8000));
      check('after Retry the neutral line is gone', (await p.locator('[data-task-flow-stale-empty]').count()) === 0);
    }
    fail = false;
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
