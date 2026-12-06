// api mode: the task reviews list (ReviewList in the task drawer, 'task-criteria') when a re-read of GET /tasks/:id/reviews
// fails after a good load. useTaskReviews keeps the earlier reviews, so the list must not claim "No review yet": it is in
// the 'stale' state with one role=alert "Reviews not refreshed, may be out of date" note and a Retry button.
// The failure holds while a flag is set (StrictMode double effects fail too); the re-read is started the way a
// task.reviewed event does it (bumpTaskReviews). The flag is cleared just before the Retry click; the list is ready again.
// The script creates its own mission with one task (_mission.mjs), which has no review.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-task-reviews-list-stale.mjs"  (the base URL comes from _base.mjs)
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
  const fx = await missionWithTask(p, base, 'task-reviews-list-stale');
  check('a mission of our own has a task', !!fx?.task, `mission ${fx?.mission ?? 'none'}`);
  if (fx?.task) {
    const re = /\/api\/v1\/tasks\/[^/]+\/reviews(\?|$)/;
    let failing = false, failed = 0, passed = 0;
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }).catch(() => {}); }
      passed++;
      return route.continue().catch(() => {});
    });
    await p.goto(`${base}/missions/${fx.mission}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
    await p.evaluate(() => window.__axion.closeAll());
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [fx.mission, fx.task]);
    const list = p.locator('[data-review-list]').first();
    const empty = list.getByText(/No review yet/);
    check('the task drawer shows the reviews list', await until(async () => (await list.count()) === 1, 20000));
    check('the first load is ready', await until(async () => (await list.getAttribute('data-review-list')) === 'ready', 15000), String(await list.getAttribute('data-review-list').catch(() => 'none')));
    check('the task has no review yet', (await empty.count()) === 1);
    check('no alert after a good load', (await list.locator('[role=alert]').count()) === 0);

    // the re-read fails, while the flag is set
    failing = true;
    const f0 = failed;
    const started = await p.evaluate(async () => { const m = await import('/src/api/taskReviews.ts'); m.bumpTaskReviews(); return true; }).catch((e) => String(e));
    check('the re-read was started', started === true, String(started));
    check('the mocked re-read failure was served', await until(async () => failed > f0, 8000), String(failed - f0));
    check('the list is in the stale state', await until(async () => (await list.getAttribute('data-review-list')) === 'stale', 10000), String(await list.getAttribute('data-review-list').catch(() => 'none')));
    const alerts = list.locator('[role=alert]');
    check('one role=alert note', (await alerts.count()) === 1, String(await alerts.count()));
    const note = (await alerts.first().innerText().catch(() => '')) || '';
    check('the note says the reviews may be out of date', /Reviews not refreshed, may be out of date/.test(note), note.slice(0, 160));
    const retry = alerts.getByRole('button', { name: 'Retry' });
    check('the note offers Retry', (await retry.count()) === 1);
    check('"No review yet" is not shown', (await empty.count()) === 0 && (await p.getByText(/No review yet/).count()) === 0);

    if ((await retry.count()) === 1) {
      const ok = passed;
      failing = false;
      await retry.click();
      check('Retry reads the reviews again', await until(async () => passed > ok, 5000, 25), `${ok} → ${passed}`);
      check('after Retry the list is ready', await until(async () => (await list.getAttribute('data-review-list')) === 'ready', 10000), String(await list.getAttribute('data-review-list').catch(() => 'none')));
      check('after Retry the Retry button is gone', (await list.getByRole('button', { name: 'Retry' }).count()) === 0);
      check('after Retry "No review yet" is back', await until(async () => (await empty.count()) === 1, 5000));
    }
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
