// api mode: a deep link to an agent profile while the agent catalog GET /agents fails. The sign-in gate (AuthGate) keeps
// the shell closed until the catalog is loaded, so its own alert "The agent directory could not be loaded." with Retry is
// what the user gets (M-155's Retry inside AgentProfile.tsx could never render: a failed catalog is never loaded, and
// AuthGate does not render the pages until it is; G1 removed that branch and pointed this script at the real one). Then the
// request is let through, Retry is clicked, the shell opens on the profile and the alert is gone.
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
    let served = 0, through = 0;
    await p.route(CATALOG, (route) => {
      if (route.request().method() === 'GET' && blocked) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (route.request().method() === 'GET') through++;
      return route.continue();
    });

    await p.goto(base + `/agents/${agent.id}`, { waitUntil: 'domcontentloaded' });
    // AuthGate's card, not any alert: the old regex also matched a page-level "catalog" message
    const alert = p.locator('.auth-screen .auth-card[role=alert]').filter({ hasText: 'The agent directory could not be loaded.' });
    check('the sign-in gate announces the failed catalog load in role=alert', await until(async () => (await alert.count()) === 1, 15000));
    check('the mocked failure was served', served > 0, String(served));
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('the alert offers a Retry button', (await retry.count()) === 1);
    check('the shell stays closed while the catalog failed (no navigation rail)', (await p.locator('.rail-nav').count()) === 0);
    check('the profile is not shown while the catalog failed', (await p.getByRole('heading', { name: agent.name, exact: true }).count()) === 0);

    // I3: the Retry click itself must send the read: nothing got through before it, and a GET goes through within about 1 s
    check('no request got through before the Retry click', through === 0, `through ${through}`);
    blocked = false;
    await retry.click();
    check('the Retry click sends the read within about 1 s', await until(async () => through > 0, 1000, 25), `through ${through}`);
    await settle(p);
    check('after Retry the shell opens on the profile', await until(async () => (await p.getByRole('heading', { name: agent.name, exact: true }).count()) === 1, 15000));
    check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
    check('after Retry the URL is still the profile', new URL(p.url()).pathname === `/agents/${agent.id}`, p.url());
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
