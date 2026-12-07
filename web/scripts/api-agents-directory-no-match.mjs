// api mode: Operations › Agents › Directory empty states (web/src/pages/Agents.tsx).
// 1. A search (plus a department) that matches no agent: "No matching agents" shows with a Clear filters button, no cards.
// 2. Clear filters: the search box and the department filter are empty again and the agent cards come back.
// 3. An empty catalog (GET /agents answered with no agents, mocked on a second page) and no filter set: "No agents yet"
//    shows, "No matching agents" and Clear filters do not.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-agents-directory-no-match.mjs  (the base URL comes from _base.mjs)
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
const NO_MATCH = 'No matching agents';
const NO_AGENTS = 'No agents yet';
const QUERY = 'zz-no-agent-matches-this-qq';

try {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`${base}/operations?tab=agents&sub=directory`, { waitUntil: 'domcontentloaded' }); await settle(p);
  const cards = p.locator('[data-journey="agents-ready"] .agent-card');
  const noMatch = p.getByText(NO_MATCH, { exact: true });
  const noAgents = p.getByText(NO_AGENTS, { exact: true });
  const clear = p.getByRole('button', { name: 'Clear filters', exact: true });
  const search = p.getByLabel('Search agents');
  const dept = p.getByLabel('Filter by department');

  check('Directory: the seeded agent cards load', await until(async () => (await cards.count()) > 0, 15000), `${await cards.count()} cards`);
  const before = await cards.count();
  check('no empty state while agents show', (await noMatch.count()) === 0 && (await noAgents.count()) === 0);

  // 1. a department plus a search that matches nothing
  const firstDept = await dept.locator('option').nth(1).getAttribute('value').catch(() => null)
    ?? await dept.locator('option').nth(1).textContent().catch(() => null);
  if (firstDept) await dept.selectOption({ index: 1 });
  check('a department is selected', !!firstDept && (await dept.inputValue()) !== '', String(firstDept));
  await search.fill(QUERY);
  check('the search hides every agent card', await until(async () => (await cards.count()) === 0, 5000), `${await cards.count()} cards`);
  check('"No matching agents" shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 5000));
  check('"No agents yet" does not show while a filter is set', (await noAgents.count()) === 0);
  check('a Clear filters button shows', (await clear.count()) === 1 && await clear.isVisible());

  // 2. Clear filters resets both
  if (await clear.count()) await clear.click();
  check('the search box is empty after Clear filters', await until(async () => (await search.inputValue()) === '', 5000));
  check('the department filter is empty after Clear filters', await until(async () => (await dept.inputValue()) === '', 5000));
  check('the agent cards come back', await until(async () => (await cards.count()) >= before, 8000), `${await cards.count()} of ${before}`);
  check('"No matching agents" is gone', await until(async () => (await noMatch.count()) === 0, 5000));
  check('no page errors with the seeded catalog', errors.length === 0, errors.join(' | ').slice(0, 200));
  await p.close();

  // 3. an empty catalog, no filter set
  const q = await ctx.newPage();
  const emptyErrors = [];
  q.on('pageerror', (e) => emptyErrors.push(e.message));
  const AG = /\/api\/v1\/agents(\?|$)/;
  let served = 0;
  await q.route(AG, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    served++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents: [] }) }).catch(() => {});
  });
  await q.goto(`${base}/operations?tab=agents&sub=directory`, { waitUntil: 'domcontentloaded' }); await settle(q);
  check('the catalog read was answered with no agents', await until(async () => served > 0, 15000), String(served));
  check('"No agents yet" shows for an empty catalog', await until(async () => (await q.getByText(NO_AGENTS, { exact: true }).count()) === 1, 15000));
  check('"No matching agents" does not show', (await q.getByText(NO_MATCH, { exact: true }).count()) === 0);
  check('no Clear filters button without a filter', (await q.getByRole('button', { name: 'Clear filters', exact: true }).count()) === 0);
  check('the search box and the department filter are empty', (await q.getByLabel('Search agents').inputValue()) === '' && (await q.getByLabel('Filter by department').inputValue()) === '');
  check('no agent cards', (await q.locator('.agent-card').count()) === 0);
  if (emptyErrors.length) console.log(`note: page errors with the mocked empty catalog: ${emptyErrors.join(' | ').slice(0, 200)}`);
  await q.unroute(AG).catch(() => {});
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
