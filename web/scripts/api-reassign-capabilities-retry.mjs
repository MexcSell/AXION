// api mode: the Delegate / reassign dialog (DL-12) when its capability kinds fail to load. GET /missions/:id/delegation-briefs
// answers 500 until the Retry click: the hand-off brief shows a role=alert "Capabilities not loaded: …" with Retry, no capability
// chips, and Submit Reassignment stays disabled (with a title) even with every required field filled. After Retry the chips
// render, the alert is gone and Submit is enabled. Nothing is submitted.
// The script creates its own mission with one task (_mission.mjs) and waits for a second agent to join, so there is someone to pick.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-reassign-capabilities-retry.mjs"  (the base URL comes from _base.mjs)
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
const get = async (path) => { const r = await p.request.get(base + '/api/v1' + path); return r.json().catch(() => ({})); };

try {
  const fx = await missionWithTask(p, base, 'reassign-caps');
  const mid = fx?.mission;
  check('a mission of our own has a task', !!fx?.task, `mission ${mid ?? 'none'}`);
  if (fx?.task) {
    // the dialog offers joined agents other than the GM and the task owner: wait for one to join (staffing runs on its own)
    const joined = await until(async () => ((await get(`/missions/${mid}/hierarchy`)).nodes ?? []).some((n) => n.agentId !== 'gm' && n.agentId !== fx.owner), 60000, 500);
    check('another agent joined the mission', joined);

    // fail every read while `failing` (a dev StrictMode double effect may send the first load twice); cleared just before Retry
    const re = /\/api\/v1\/missions\/[^/]+\/delegation-briefs/;
    let failing = true, failed = 0, afterRetry = 0;
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }); }
      afterRetry++;
      return route.continue().catch(() => {});
    });

    await p.goto(`${base}/missions/${mid}?tab=task-flow`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await p.locator(`[aria-label^="${fx.task} "]`).first().click({ timeout: 15000 });
    await p.locator('[role="dialog"]').first().waitFor({ timeout: 8000 });
    const reassign = p.getByTestId('reassign-btn');
    await reassign.waitFor({ timeout: 8000 });
    await reassign.click();

    const form = p.getByTestId('brief-form');
    await form.waitFor({ timeout: 8000 });
    const dlg = p.locator('[role="dialog"]', { has: form });
    const alert = dlg.locator('[role=alert][data-caps-error]');
    const retry = alert.getByRole('button', { name: 'Retry' });
    const chips = dlg.locator('[role=group][aria-label="Allowed capabilities"] button');
    const submit = dlg.getByRole('button', { name: 'Submit Reassignment' });

    check('Reassign: the failed load shows a role=alert "Capabilities not loaded"', await until(async () => (await alert.count()) === 1, 15000)
      && /^Capabilities not loaded: /.test((await alert.innerText()).trim()), await alert.innerText().catch(() => ''));
    check('Reassign: the mocked failure was served', failed > 0, String(failed));
    check('Reassign: the alert offers Retry', (await retry.count()) === 1);
    check('Reassign: no capability chips while the load failed', (await chips.count()) === 0);

    // fill every required field, so only the missing capabilities can keep Submit disabled
    const pick = dlg.locator('.team-pick').first();
    check('Reassign: an agent can be picked', await until(async () => (await dlg.locator('.team-pick').count()) > 0, 20000));
    await pick.click();
    await dlg.getByPlaceholder(/needs browser specialist/).fill('capabilities retry check');
    await dlg.getByLabel('Acceptance criteria').fill('The capability chips render after Retry');
    check('Reassign: Submit is disabled while the capabilities are not loaded', await submit.isDisabled());
    check('Reassign: the disabled Submit says why', /Capabilities not loaded/.test((await submit.getAttribute('title')) ?? ''), (await submit.getAttribute('title')) ?? '');

    failing = false;
    await retry.click();
    check('Reassign: the Retry click re-reads the capabilities', await until(async () => afterRetry > 0, 5000, 50), String(afterRetry));
    check('Reassign: after Retry the capability chips render', await until(async () => (await chips.count()) > 0, 10000), String(await chips.count()));
    check('Reassign: after Retry the alert is gone', (await alert.count()) === 0 && (await dlg.locator('[role=alert]', { hasText: 'mocked failure' }).count()) === 0);
    check('Reassign: after Retry Submit is enabled with the required fields filled', await until(async () => await submit.isEnabled(), 5000));
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
