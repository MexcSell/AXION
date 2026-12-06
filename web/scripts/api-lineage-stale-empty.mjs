// api mode: Agents › Lineage with a catalog that has no derived agents, when a reload of the catalog GET /agents fails.
// Only the role=alert [data-lineage-stale] with Retry shows (plus a hedged "None in the last successful load"), never the
// plain "No derived agents" empty state, which would state as fact what the alert says may be out of date.
// After a successful Retry the alert is gone and "No derived agents" comes back.
// GET /agents is answered by the script with the real catalog minus every parentId, so no agent is derived. The reload is
// triggered the real way: an agent edit sends agent.updated and the app reloads the catalog. The failure holds until just
// before the Retry click (StrictMode runs effects twice in dev).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-lineage-stale-empty.mjs"  (the base URL comes from _base.mjs)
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
  // read through the page session (not intercepted by page.route)
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const list = await (await p.request.get(base + '/api/v1/agents')).json();
  const agents = list.agents ?? [];
  const agent = agents[0];
  check('an agent to edit exists', !!agent);
  // the same catalog with no parent links: nothing is derived
  const flat = { ...list, agents: agents.map((a) => { const c = { ...a }; delete c.parentId; return c; }) };

  const AG = /\/api\/v1\/agents(\?|$)/;
  let failing = false, failed = 0, through = 0;
  await p.route(AG, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(flat) }).catch(() => {});
  });

  // ---- a good load with no derived agents
  await p.goto(`${base}/operations?tab=agents&sub=lineage`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  const empty = p.getByText('No derived agents', { exact: true });
  const stale = p.locator('[data-lineage-stale]');
  check('the first load shows "No derived agents"', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 20000));
  check('no Lineage trees are shown', (await p.locator('.lin-trees .lin-tree').count()) === 0);
  check('no stale alert after a good load', (await stale.count()) === 0);

  // ---- a reload fails
  failing = true; failed = 0; through = 0;
  if (agent) {
    const r = await p.request.patch(`${base}/api/v1/agents/${agent.id}`, {
      data: { description: `${String(agent.description ?? '').slice(0, 1900)} (lineage stale empty check ${Date.now()})`.trim() },
      headers: { 'x-csrf': me.me.csrf, 'if-match': String(agent.rowVersion ?? 1) },
    });
    check('the agent edit is accepted', r.status() === 200, String(r.status()));
  }
  check('the reload was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('a [data-lineage-stale] alert is visible', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
  check('the alert says the lineage may be out of date', /may be out of date/.test(text), text.slice(0, 160));
  check('the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('"No derived agents" is not shown beside the alert', (await p.getByText('No derived agents').count()) === 0);
  check('a neutral "None in the last successful load" note is shown', (await p.locator('[data-lineage-stale-empty]').filter({ hasText: 'None in the last successful load' }).count()) === 1);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  // ---- Retry succeeds
  failing = false;
  if (await retry.count()) await retry.click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry "No derived agents" comes back', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 10000));
  check('after Retry the neutral note is gone', (await p.locator('[data-lineage-stale-empty]').count()) === 0);
  await p.unroute(AG).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
