// api mode: opening an agent profile while the agent catalog GET /agents fails. The page shows a role=alert message
// with a Retry button. Then the request is let through, Retry is clicked, the profile loads and the alert is gone.
// On a fresh page load the sign-in gate (AuthGate) is what waits for the catalog, so its alert may be the one shown;
// AgentProfile.tsx shows the same kind of announced alert + Retry when it renders with a failed catalog.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-agent-profile-retry.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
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
  // an agent to open (read through the API request context, which page.route does not intercept)
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const agent = list.agents?.[0];
  check('an agent exists', !!agent?.id);
  if (agent?.id) {
    // block the catalog GET (only /agents itself, not /agents/:id/...) until the script lets it through
    const CATALOG = /\/api\/v1\/agents(\?|$)/;
    let blocked = true;
    let served = 0;
    await p.route(CATALOG, (route) => {
      if (route.request().method() === 'GET' && blocked) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      return route.continue();
    });

    await p.goto(base + `/agents/${agent.id}`, { waitUntil: 'domcontentloaded' });
    const alert = p.locator('[role=alert]').filter({ hasText: /The agent (catalog|directory) could not be loaded/ });
    check('the failed catalog load shows a role=alert message', await until(async () => (await alert.count()) === 1, 15000));
    check('the mocked failure was served', served > 0, String(served));
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('the alert offers a Retry button', (await retry.count()) === 1);
    check('the profile is not shown while the catalog failed', (await p.getByRole('heading', { name: agent.name, exact: true }).count()) === 0);

    blocked = false;
    await retry.click();
    await settle(p);
    check('after Retry the profile loads', await until(async () => (await p.getByRole('heading', { name: agent.name, exact: true }).count()) === 1, 15000));
    check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
