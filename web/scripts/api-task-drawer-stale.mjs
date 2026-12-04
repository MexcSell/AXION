// api mode: the task drawer (DL-13, 'task-criteria') and the load state of its mission's tasks.
// 1. The drawer is open on a loaded task, then a re-read of GET /missions/:id/tasks fails (while a flag is set, so StrictMode
//    double effects and the automatic retries fail too; the re-read is started the way a reconnect does it). The drawer
//    keeps the task (its title stays) and shows a role=alert [data-part=tasks][data-state=stale] note with Retry. The flag
//    is cleared just before the Retry click; the note goes away.
// 2. The drawer is opened while the tasks load fails: it shows the load error with Retry, never "Not found".
// The script creates its own mission with one task (_mission.mjs).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-task-drawer-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { missionWithTask } from './_mission.mjs';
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
  const fx = await missionWithTask(p, base, 'task-drawer-stale');
  const mid = fx?.mission;
  check('a mission of our own has a task', !!fx?.task, `mission ${mid ?? 'none'}`);
  if (fx?.task) {
    let fail = false, failed = 0, passed = 0;
    const re = new RegExp(`/api/v1/missions/${mid}/tasks(\\?.*)?$`);
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (fail) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      passed++;
      return route.continue().catch(() => {});
    });
    const drawer = p.locator('[data-dialog="DL-13"]');
    const notFound = p.getByText('This item no longer exists');
    const open = async () => {
      await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
      await p.evaluate(() => window.__axion.closeAll());
      await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [mid, fx.task]);
    };

    // 1. loaded, then a re-read fails
    await p.goto(`${base}/missions/${mid}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('the tasks loaded', await until(async () => passed > 0 && (await p.locator(`[aria-label^="${fx.task} "]`).count()) > 0, 20000));
    await open();
    check('the task drawer opens on the task', await until(async () => (await drawer.count()) === 1 && (await drawer.innerText()).includes(fx.task), 10000));
    const titleEl = drawer.locator('.modal-title');
    const title = ((await titleEl.innerText().catch(() => '')) || '').trim();
    check('the drawer shows the task title', title.length > 0 && title !== 'Not found', title);
    const stale = drawer.locator('[role=alert][data-part="tasks"][data-state="stale"]');
    check('no stale note after a good load', (await stale.count()) === 0);

    fail = true;
    const f0 = failed;
    const started = await p.evaluate(async () => { const mc = await import('/src/api/missionControl.ts'); mc.refreshLoadedMissionControl(); return true; }).catch((e) => String(e));
    check('the re-read was started', started === true, String(started));
    check('the mocked re-read failure was served', await until(async () => failed > f0, 8000), String(failed - f0));
    check('the drawer shows a role=alert stale note for the tasks', await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
    const note = (await stale.innerText().catch(() => '')) || '';
    check('the note says what is shown may be out of date', /may be out of date/.test(note), note.slice(0, 160));
    const titleNow = ((await titleEl.innerText().catch(() => '')) || '').trim();
    check('the task title stays', titleNow === title, `${title} → ${titleNow}`);
    check('no "Not found" replaces the task', (await notFound.count()) === 0);
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the note offers Retry', (await retry.count()) === 1);
    if ((await retry.count()) === 1) {
      const ok = passed;
      fail = false;
      await retry.click();
      check('Retry reads the tasks again', await until(async () => passed > ok, 5000, 50), `${ok} → ${passed}`);
      check('after Retry the note goes away', await until(async () => (await stale.count()) === 0, 8000));
      check('after Retry the task is still shown', (await drawer.count()) === 1 && (await drawer.innerText()).includes(fx.task));
    }

    // 2. opened while the tasks load fails
    fail = true;
    await p.goto(`${base}/missions/${mid}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    const f1 = failed;
    await open();
    check('the failing tasks load was served', await until(async () => failed > f1, 10000), String(failed - f1));
    const err = drawer.locator('[role=alert][data-part="tasks"][data-state="error"]');
    check('the drawer shows the tasks load error', await until(async () => (await err.count()) === 1, 10000), String(await err.count()));
    check('the load error offers Retry', (await err.getByRole('button', { name: 'Retry' }).count()) === 1);
    check('"Not found" is not shown', (await notFound.count()) === 0 && (await p.getByRole('heading', { name: 'Not found' }).count()) === 0);
    fail = false;
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
