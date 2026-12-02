// api mode: a mission action fails (POST /missions/:id/actions/archive answers 409) and the follow-up re-read of the
// mission fails too (GET /missions/:id answers 500). The error toast must say the mission could not be re-read (the copy
// shown may be out of date) and offer Retry. Meanwhile the mission's title is changed on the server; the page keeps the
// old copy until Retry. Then GET is let through, Retry is clicked, and the page shows the server's title.
// The script creates its own mission (_mission.mjs), as the seeded DEMO missions are hidden.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-action-reread-error.mjs"  (the base URL comes from _base.mjs)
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
  const mid = await newMission(p, base, 'action-reread');
  check('a mission of our own was created', !!mid);
  if (mid) {
    await p.goto(base + `/missions/${mid}`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await p.locator('[data-journey="mission-ready"]').first().waitFor({ timeout: 15000 });

    await p.getByRole('button', { name: 'More mission actions' }).first().click();
    await p.getByRole('menuitem', { name: 'Archive / delete' }).click();
    const dlg = p.locator('[role="dialog"]').first();
    await dlg.waitFor({ timeout: 8000 });

    // the action answers 409; GET /missions/:id answers 500 while `failGet` is set (held until just before the Retry click)
    let failGet = true, failedGets = 0, passedGets = 0, failedActions = 0;
    const actionRe = new RegExp(`/api/v1/missions/${mid}/actions/`);
    const getRe = new RegExp(`/api/v1/missions/${mid}(\\?.*)?$`);
    await p.route(actionRe, (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      failedActions++;
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'ILLEGAL_TRANSITION', message: 'mocked conflict' }) });
    });
    await p.route(getRe, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failGet) { failedGets++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      passedGets++;
      return route.continue().catch(() => {});
    });

    await dlg.getByRole('button', { name: 'Archive', exact: true }).click();
    const toastEl = p.locator('.toast', { hasText: 'could not be re-read' });
    check('the error toast says the mission could not be re-read', await until(async () => (await toastEl.count()) === 1, 8000));
    check('the mocked action conflict was served', failedActions > 0, String(failedActions));
    check('the mocked re-read failure was served', failedGets > 0, String(failedGets));
    check('the toast says the mission shown may be out of date', (await toastEl.count()) === 1 && /may be out of date/.test(await toastEl.innerText()));
    check('the toast keeps the action error', (await toastEl.count()) === 1 && /mocked conflict/.test(await toastEl.innerText()));
    const retry = toastEl.getByRole('button', { name: 'Retry' });
    check('the toast offers Retry', (await retry.count()) === 1);

    // the server's state changes meanwhile (written through the page session; page.route does not see these requests)
    const me = await (await p.request.get(base + '/api/v1/me')).json();
    const cur = await (await p.request.get(base + `/api/v1/missions/${mid}`)).json();
    const newTitle = `Re-read check ${Date.now()}`;
    const patched = await p.request.patch(base + `/api/v1/missions/${mid}`, { data: { title: newTitle }, headers: { 'x-csrf': me.me.csrf, 'if-match': String(cur.mission?.rowVersion) } });
    check('the title was changed on the server', patched.status() === 200, String(patched.status()));
    await p.waitForTimeout(800);
    const shown = p.getByText(newTitle);
    check('before Retry the page still shows the old copy', (await shown.count()) === 0);
    check('no re-read got through before Retry', passedGets === 0, String(passedGets));

    failGet = false;
    if ((await retry.count()) === 1) await retry.click();
    check('Retry re-reads the mission', await until(async () => passedGets > 0, 4000, 50), String(passedGets));
    check('after Retry the page shows the server\'s title', await until(async () => (await shown.count()) > 0, 8000));
    check('after Retry no "could not be re-read" toast remains', await until(async () => (await toastEl.count()) === 0, 4000));
    await p.unroute(actionRe).catch(() => {});
    await p.unroute(getRe).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
