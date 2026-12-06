// api mode: the agent profile's "Mission threads" panel (Conversations tab) when its missions' threads fail to load.
// GET /missions/:id/threads answers 500 while a flag is set (so StrictMode double effects and the automatic retries fail
// too): the panel shows a role=alert naming the failure with Retry, and no "No threads". The flag is cleared just before
// the Retry click: Retry reads the threads again and the panel shows them, or the real "No threads" empty state.
// The script creates its own mission (_mission.mjs) and opens the profile of that mission's lead agent.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-agent-threads-error.mjs"  (the base URL comes from _base.mjs)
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
  const mid = await newMission(p, base, 'agent-threads-error');
  check('a mission of our own', !!mid, `mission ${mid ?? 'none'}`);
  // wait for staffing, then take the mission's lead (it is in the mission's agentIds, so the profile lists the mission)
  let lead = null;
  if (mid) {
    await until(async () => ((await (await p.request.get(base + `/api/v1/missions/${mid}/hierarchy`)).json()).nodes ?? []).length > 0, 30000, 300);
    const m = (await (await p.request.get(base + `/api/v1/missions/${mid}`)).json()).mission;
    lead = m?.leadId && (m.agentIds ?? []).includes(m.leadId) ? m.leadId : (m?.agentIds ?? [])[0] ?? null;
  }
  check('the mission has a lead agent', !!lead, String(lead));
  if (mid && lead) {
    let fail = true, failed = 0, passed = 0;
    const re = /\/api\/v1\/missions\/[^/]+\/threads(\?.*)?$/;
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (fail) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      passed++;
      return route.continue().catch(() => {});
    });

    await p.goto(base + `/agents/${encodeURIComponent(lead)}?tab=conversations`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const panel = p.locator('section[aria-label="Mission threads"]');
    check('the Mission threads panel is shown', await until(async () => (await panel.count()) === 1, 20000));
    const alert = panel.locator('[role=alert]');
    const empty = panel.getByText('No threads', { exact: true });
    check('the mocked threads failure was served', await until(async () => failed > 0, 10000), String(failed));
    check('the panel shows a role=alert for the failed load', await until(async () => (await alert.count()) === 1, 15000));
    const txt = (await alert.innerText().catch(() => '')) || '';
    check('the alert names the failure', txt.includes('mocked failure'), txt.slice(0, 160));
    check('no "No threads" while the load failed', (await empty.count()) === 0);
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('the alert offers Retry', (await retry.count()) === 1);

    if ((await retry.count()) === 1) {
      const ok = passed;
      fail = false;
      await retry.click();
      check('Retry reads the threads again', await until(async () => passed > ok, 4000, 50), `${ok} → ${passed}`);
      check('after Retry the alert goes away', await until(async () => (await alert.count()) === 0, 10000));
      const shown = await until(async () => (await panel.locator('.oa-thread').count()) > 0 || (await empty.count()) === 1, 10000);
      check('after Retry the threads or the real empty state are shown', shown);
      check('after Retry no "Loading threads…" remains', (await panel.getByText('Loading threads…').count()) === 0);
    }
    fail = false;
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
