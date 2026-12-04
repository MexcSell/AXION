// api mode: Agents › Proposals (ServerProposals.tsx ProposalsPanel) never reports an empty list it did not read.
// 1. GET /organization/proposals fails on first load: only the "Proposals not loaded" alert with Retry shows, no "No proposals waiting".
// 2. Retry (failure cleared just before the click) loads the list; a proposal made through the page session appears as a card.
// 3. The next refresh fails (a second proposal's org.* event re-reads the list): the cards stay and the alert says they
//    may be out of date, with Retry. Retry clears the alert and the cards stay.
// Mocked failures hold while a flag is set (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-org-proposals-stale.mjs  (the base URL comes from _base.mjs)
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

  let failing = true, failed = 0;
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

  // 1. first load fails
  check('first load failed: the "Proposals not loaded" alert shows', await until(async () => (await alert.count()) === 1 && /Proposals not loaded/.test(await alert.innerText()), 15000));
  check('the mocked failure was served', failed > 0, `${failed} served`);
  check('the alert has a visible Retry', await retry.isVisible());
  check('no "No proposals waiting" beside the alert', (await empty.count()) === 0);
  check('no "may be out of date" wording before anything loaded', !/may be out of date/.test(await alert.innerText()));

  // 2. Retry loads; make a proposal through the page session
  failing = false;
  await retry.click();
  check('Retry clears the alert', await until(async () => (await alert.count()) === 0, 10000));
  const g = await (await p.request.get(base + '/api/v1/organization/graph')).json();
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf;
  check('graph and csrf read through the page session', !!g?.revision && Array.isArray(g?.edges) && !!csrf);
  const propose = async (title, sub, key) => p.request.fetch(base + '/api/v1/organization/proposals', { method: 'POST', headers: { 'x-csrf': csrf, 'idempotency-key': key }, data: {
    title, why: '', baseRevision: g.revision.seq, edges: g.edges.map((e) => (e.subordinateId === sub ? { ...e, supervisorId: 'ops-01' } : e)),
    baseline: 'No change: keep the current chart.', expectedCost: 'One extra hop for escalations from the moved agent.' } });
  const subs = g.edges.map((e) => e.subordinateId).filter((s) => s !== 'ops-01' && g.edges.some((e) => e.subordinateId === s && e.supervisorId !== 'ops-01'));
  const s1 = subs.includes('tester-01') ? 'tester-01' : subs[0];
  const s2 = subs.find((s) => s !== s1);
  check('two agents to move under ops-01', !!s1 && !!s2, subs.join(','));
  const r1 = await propose('Stale check one', s1, 'stale-1-' + Date.now());
  check('first proposal created', r1.status() === 201, String(r1.status()));
  const id1 = (await r1.json()).proposal?.id;
  const card1 = panel.locator(`[data-proposal="${id1}"]`);
  check('the first proposal shows as a card', await until(async () => (await card1.count()) === 1, 15000));

  // 3. the next refresh fails: cards stay, the alert says they may be out of date
  failing = true;
  const before = failed;
  const r2 = await propose('Stale check two', s2, 'stale-2-' + Date.now());
  check('second proposal created (its event re-reads the list)', r2.status() === 201, String(r2.status()));
  check('the refresh read failed', await until(async () => failed > before, 15000), `${failed - before} served`);
  check('the alert says the cards may be out of date', await until(async () => (await alert.count()) === 1 && /may be out of date/.test(await alert.innerText()), 10000));
  check('the alert is the stale kind', (await alert.getAttribute('data-proposals-error')) === 'stale');
  check('the alert has a visible Retry', await retry.isVisible());
  check('the cards already shown stay', (await card1.count()) === 1 && await card1.isVisible());
  check('no "No proposals waiting" while cards are kept', (await empty.count()) === 0);

  failing = false;
  await retry.click();
  check('Retry clears the out-of-date alert', await until(async () => (await alert.count()) === 0, 10000));
  const id2 = (await r2.json()).proposal?.id;
  check('after Retry both proposals show', await until(async () => (await card1.count()) === 1 && (await panel.locator(`[data-proposal="${id2}"]`).count()) === 1, 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
