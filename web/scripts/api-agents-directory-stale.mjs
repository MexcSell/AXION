// api mode: Agents › Directory when a later reload of GET /agents fails, after a good load. The agent cards from the last
// good load stay, a role=alert [data-agents-stale] says "The agent list may be out of date" with a Retry button, and the
// first-load error is not shown. The reload is triggered the real way: an agent edit (PATCH /agents/:id through the page
// session) sends agent.updated on the event stream, and the app reloads the catalog. The failure holds until just before
// the Retry click; after Retry (server answers again) the alert is gone and the cards are still shown.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-agents-directory-stale.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  await p.goto(`${base}/operations?tab=agents&sub=directory`, { waitUntil: 'domcontentloaded' }); await settle(p);
  const cards = p.locator('[data-journey="agents-ready"] .agent-card');
  const stale = p.locator('[data-agents-stale]');
  check('Directory: the agent cards load', await until(async () => (await cards.count()) > 0, 15000));
  const before = await cards.count();
  check('no stale alert after a good load', (await stale.count()) === 0);

  // the agent to edit, read through the page session (not intercepted by page.route)
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const list = await (await p.request.get(base + '/api/v1/agents')).json();
  const agent = (list.agents ?? [])[0];
  check('an agent to edit exists', !!agent);

  // every GET /agents (the catalog) answers 500 while failing is set, until just before the Retry click
  const AG = /\/api\/v1\/agents(\?|$)/;
  let failing = true, failed = 0, through = 0;
  await p.route(AG, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.continue().catch(() => {});
  });

  if (agent) {
    const r = await p.request.patch(`${base}/api/v1/agents/${agent.id}`, {
      data: { description: `${String(agent.description ?? '').slice(0, 1900)} (stale check ${Date.now()})`.trim() },
      headers: { 'x-csrf': me.me.csrf, 'if-match': String(agent.rowVersion ?? 1) },
    });
    check('the agent edit is accepted', r.status() === 200, String(r.status()));
  }
  check('the reload was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));

  check('a "may be out of date" alert appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
  check('the alert says the agent list may be out of date', /may be out of date/.test(text), text.slice(0, 160));
  check('the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
  check('the alert holds a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('the agent cards are still shown', (await cards.count()) === before, `${await cards.count()} of ${before}`);
  check('no fall back to the first-load error', (await p.getByText('The agent catalog could not be loaded.').count()) === 0);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  failing = false;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await p.locator('[data-agents-stale]').count()) === 0, 10000));
  check('after Retry the agent cards are still shown', (await cards.count()) > 0);
  await p.unroute(AG).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
