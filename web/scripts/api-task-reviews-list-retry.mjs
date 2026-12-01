// api mode: the task reviews list (ReviewList in the task drawer, 'task-criteria') when the reviews fail to load.
// GET /tasks/:id/reviews answers 500 while the failure flag is set (a dev StrictMode double effect may send the first
// load twice): the list is in its error state and offers Retry. The flag is cleared just before the Retry click; the
// next read goes through, the list becomes ready, the Retry button is gone and the 'Independent review' heading has focus.
// The script creates its own mission with one task (_mission.mjs).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-task-reviews-list-retry.mjs"  (the base URL comes from _base.mjs)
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
  const fx = await missionWithTask(p, base, 'task-reviews-list-retry');
  check('a mission of our own has a task', !!fx?.task, `mission ${fx?.mission ?? 'none'}`);
  if (fx?.task) {
    const re = /\/api\/v1\/tasks\/[^/]+\/reviews(\?|$)/;
    let failing = true, failed = 0, passed = 0;
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }).catch(() => {}); }
      passed++;
      return route.continue().catch(() => {});
    });
    // the mission's own page, so the drawer finds the mission in the store
    await p.goto(`${base}/missions/${fx.mission}?tab=task-flow`, { waitUntil: 'domcontentloaded' }); await settle(p);
    await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
    await p.evaluate(() => window.__axion.closeAll());
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-criteria', { missionId, taskId }), [fx.mission, fx.task]);
    const list = p.locator('[data-review-list]').first();
    check('the task drawer shows the reviews list', await until(async () => (await list.count()) === 1, 20000));
    check('Reviews list: the failed load shows the error state', await until(async () => (await list.getAttribute('data-review-list')) === 'error', 15000), String(await list.getAttribute('data-review-list')));
    check('Reviews list: the mocked failure was served', failed > 0, String(failed));
    check('Reviews list: the error is announced (role=alert)', (await list.locator('[role=alert]').count()) === 1);
    const retry = list.getByRole('button', { name: 'Retry' });
    check('Reviews list: the error offers Retry', (await retry.count()) === 1);
    check('Reviews list: no read was let through before the Retry click', passed === 0, String(passed));

    failing = false;
    await retry.click();
    check('Reviews list: the Retry click re-reads the reviews', await until(async () => passed > 0, 5000, 25), String(passed));
    check('Reviews list: after Retry the list is ready', await until(async () => (await list.getAttribute('data-review-list')) === 'ready', 10000), String(await list.getAttribute('data-review-list')));
    check('Reviews list: after Retry the Retry button is gone', (await retry.count()) === 0);
    const focused = await until(async () => p.evaluate(() => {
      const a = document.activeElement;
      return !!a && a.hasAttribute('data-review-list-heading') && (a.textContent ?? '').startsWith('Independent review');
    }), 5000, 50);
    check('Reviews list: after Retry the "Independent review" heading has the focus', focused, await p.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? 'none'));
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
