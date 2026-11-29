// api mode: the Review a task dialog (DL-80) when its review data fails to load. GET /tasks/:id/reviews answers 500 while
// the failure flag is set (a dev StrictMode double effect may send the first load twice): the role=alert banner offers
// Retry and the form stays in 'loading'. The flag is cleared just before the Retry click; the next read goes through,
// data-review-dialog leaves 'loading' and the load-failure alert is gone.
// The script creates its own mission with one task (_mission.mjs).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-task-review-retry.mjs"  (the base URL comes from _base.mjs)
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
  const fx = await missionWithTask(p, base, 'task-review-retry');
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
    await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
    await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
    await p.evaluate(() => window.__axion.closeAll());
    await p.evaluate(([missionId, taskId]) => window.__axion.openDialog('task-review', { missionId, taskId }), [fx.mission, fx.task]);
    const root = p.locator('[data-review-dialog]').first();
    await root.waitFor({ timeout: 10000 });
    const alert = root.locator('[role=alert][data-review-load-error]');
    check('Review dialog: the failed load shows a role=alert banner', await until(async () => (await alert.count()) === 1, 15000));
    check('Review dialog: the mocked failure was served', failed > 0, String(failed));
    check('Review dialog: the form stays loading while the load failed', (await root.getAttribute('data-review-dialog')) === 'loading');
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('Review dialog: the alert offers Retry', (await retry.count()) === 1);
    check('Review dialog: no read was let through before the Retry click', passed === 0, String(passed));

    failing = false;
    await retry.click();
    check('Review dialog: the Retry click re-reads the reviews', await until(async () => passed > 0, 5000, 25), String(passed));
    check('Review dialog: after Retry data-review-dialog leaves loading', await until(async () => ((await root.getAttribute('data-review-dialog')) ?? 'loading') !== 'loading', 10000), String(await root.getAttribute('data-review-dialog')));
    check('Review dialog: after Retry the load-failure alert is gone', (await alert.count()) === 0 && (await root.locator('[role=alert]', { hasText: 'mocked failure' }).count()) === 0);
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
