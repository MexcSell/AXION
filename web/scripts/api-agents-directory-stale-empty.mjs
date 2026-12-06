// api mode: Agents › Directory with a filter that matches nothing, when a later reload of GET /agents fails after a good
// load. The [data-agents-stale] role=alert with Retry shows, and "No matching agents" is not shown beside it (the empty
// result comes from a list that may be out of date). The reload is triggered the real way: an agent edit (PATCH
// /agents/:id through the page session) sends agent.updated on the event stream and the app reloads the catalog. The
// failure holds until just before the Retry click (StrictMode runs effects twice); after Retry the alert is gone and
// "No matching agents" is back for the same filter. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-agents-directory-stale-empty.mjs  (the base URL comes from _base.mjs)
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
  const empty = () => p.getByText('No matching agents', { exact: true }).count();
  check('Directory: the agent cards load', await until(async () => (await cards.count()) > 0, 15000));
  check('no stale alert after a good load', (await stale.count()) === 0);

  // a filter that matches nothing: the empty state shows after a good load
  const search = p.getByLabel('Search agents');
  await search.fill('zz-no-agent-matches-this-qq');
  check('"No matching agents" shows for a filter that matches nothing', await until(async () => (await empty()) === 1, 5000));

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
      data: { description: `${String(agent.description ?? '').slice(0, 1900)} (stale empty check ${Date.now()})`.trim() },
      headers: { 'x-csrf': me.me.csrf, 'if-match': String(agent.rowVersion ?? 1) },
    });
    check('the agent edit is accepted', r.status() === 200, String(r.status()));
  }
  check('the reload was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));

  check('the [data-agents-stale] alert appears', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
  check('the alert says the agent list may be out of date', /may be out of date/.test(text), text.slice(0, 160));
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('"No matching agents" is not shown beside the stale alert', await until(async () => (await empty()) === 0, 5000));
  check('no fall back to the first-load error', (await p.getByText('The agent catalog could not be loaded.').count()) === 0);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  failing = false;
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry "No matching agents" is back for the same filter', await until(async () => (await empty()) === 1, 5000));
  await p.unroute(AG).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
