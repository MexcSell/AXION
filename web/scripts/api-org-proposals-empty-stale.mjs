// api mode: Agents › Proposals (ServerProposals.tsx ProposalsPanel) does not say "No proposals waiting" when it could not
// re-read the list.
// 1. The Pending filter loads empty: "No proposals waiting" shows, no alert.
// 2. GET /organization/proposals starts failing; a proposal is made and withdrawn through the page session (their org.*
//    events re-read the list): the stale alert [data-proposals-error=stale] shows with Retry, and "No proposals waiting" is absent.
// 3. Retry (failure cleared just before the click) clears the alert and the empty state comes back (the proposal was withdrawn).
// Mocked failures hold while a flag is set (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-org-proposals-empty-stale.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };
try {
  const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
  await signIn(ctx, 'Luca');
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));

  let failing = false, failed = 0;
  await p.route(/\/api\/v1\/organization\/proposals(\?|$)/, (route) => {
    if (route.request().method() !== 'GET' || !failing) return route.continue();
    failed++; return route.fulfill(FAIL);
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-proposals]').first();
  const alert = panel.locator('[role=alert][data-proposals-error]');
  const retry = alert.getByRole('button', { name: 'Retry' });
  const empty = panel.getByText('No proposals waiting', { exact: true });

  // 1. the Pending filter loads empty
  check('the Pending filter shows "No proposals waiting"', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 15000));
  check('no alert after a good load', (await alert.count()) === 0);

  // 2. the next reads fail; a proposal made and withdrawn re-reads the list twice
  const g = await (await p.request.get(base + '/api/v1/organization/graph')).json();
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf;
  check('graph and csrf read through the page session', !!g?.revision && Array.isArray(g?.edges) && !!csrf);
  const subs = g.edges.map((e) => e.subordinateId).filter((s) => s !== 'ops-01' && g.edges.some((e) => e.subordinateId === s && e.supervisorId !== 'ops-01'));
  const s1 = subs.includes('tester-01') ? 'tester-01' : subs[0];
  check('an agent to move under ops-01', !!s1, subs.join(','));

  failing = true;
  const before = failed;
  const r1 = await p.request.fetch(base + '/api/v1/organization/proposals', { method: 'POST', headers: { 'x-csrf': csrf, 'idempotency-key': 'empty-stale-' + Date.now() }, data: {
    title: 'Empty stale check', why: '', baseRevision: g.revision.seq, edges: g.edges.map((e) => (e.subordinateId === s1 ? { ...e, supervisorId: 'ops-01' } : e)),
    baseline: 'No change: keep the current chart.', expectedCost: 'One extra hop for escalations from the moved agent.' } });
  check('proposal created', r1.status() === 201, String(r1.status()));
  const id1 = (await r1.json()).proposal?.id;
  const w = await p.request.fetch(base + `/api/v1/organization/proposals/${id1}/withdraw`, { method: 'POST', headers: { 'x-csrf': csrf, 'idempotency-key': 'empty-stale-w-' + Date.now() } });
  check('proposal withdrawn (Pending is empty again on the server)', w.ok(), String(w.status()));
  check('the refresh read failed', await until(async () => failed > before, 15000), `${failed - before} served`);
  check('the stale alert shows', await until(async () => (await alert.count()) === 1 && (await alert.getAttribute('data-proposals-error')) === 'stale', 10000));
  check('the alert has a visible Retry', await retry.isVisible());
  check('no "No proposals waiting" beside the stale alert', (await empty.count()) === 0);
  check('no "No proposals here" beside the stale alert', (await panel.getByText('No proposals here', { exact: true }).count()) === 0);

  // 3. Retry succeeds: the empty state comes back
  failing = false;
  await retry.click();
  check('Retry clears the alert', await until(async () => (await alert.count()) === 0, 10000));
  check('the empty state comes back', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 10000));
  check('the withdrawn proposal is not listed under Pending', (await panel.locator(`[data-proposal="${id1}"]`).count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
