// api mode: Agents › Lineage and the agent catalog GET /agents.
// 1) GET /agents fails on first load (until Retry): an alert "could not be loaded" with Retry is shown, and never
//    "No derived agents". (The sign-in gate keeps the shell closed until the first load works, so its alert is the one shown;
//    Lineage itself also has its own failed/loading branches.) Retry with GET /agents OK opens the Lineage trees.
// 2) Load OK, then a reload fails (triggered the real way: an agent edit sends agent.updated and the app reloads the
//    catalog): the trees stay, a role=alert [data-lineage-stale] "may be out of date" with Retry appears, and Retry with
//    GET /agents OK clears it. Failures hold until just before each Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-lineage-catalog-stale.mjs"  (the base URL comes from _base.mjs)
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
  const agent = (list.agents ?? [])[0];
  check('an agent to edit exists', !!agent);

  // every GET /agents (the catalog) answers 500 while failing is set
  const AG = /\/api\/v1\/agents(\?|$)/;
  let failing = true, failed = 0, through = 0;
  await p.route(AG, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.continue().catch(() => {});
  });

  // ---- 1) first load fails
  await p.goto(`${base}/operations?tab=agents&sub=lineage`, { waitUntil: 'domcontentloaded' });
  const firstAlert = p.locator('[role=alert]').filter({ hasText: /could not be loaded/ });
  check('first load failed: an alert says the catalog could not be loaded', await until(async () => (await firstAlert.count()) >= 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  const firstRetry = firstAlert.first().getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await firstRetry.count()) === 1);
  check('no "No derived agents" while the catalog failed', (await p.getByText('No derived agents').count()) === 0);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  failing = false;
  await firstRetry.click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  await settle(p);
  const trees = p.locator('.lin-trees .lin-tree');
  check('after Retry the Lineage trees load', await until(async () => (await trees.count()) > 0, 15000));
  check('after Retry no failure alert', (await p.locator('[role=alert]').filter({ hasText: /could not be loaded\./ }).count()) === 0);
  check('no "No derived agents" with trees shown', (await p.getByText('No derived agents').count()) === 0);
  const before = await trees.count();
  const stale = p.locator('[data-lineage-stale]');
  check('no stale alert after a good load', (await stale.count()) === 0);

  // ---- 2) a reload after a good load fails
  failing = true; failed = 0; through = 0;
  if (agent) {
    const r = await p.request.patch(`${base}/api/v1/agents/${agent.id}`, {
      data: { description: `${String(agent.description ?? '').slice(0, 1900)} (lineage stale check ${Date.now()})`.trim() },
      headers: { 'x-csrf': me.me.csrf, 'if-match': String(agent.rowVersion ?? 1) },
    });
    check('the agent edit is accepted', r.status() === 200, String(r.status()));
  }
  check('the reload was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('a [data-lineage-stale] alert appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
  check('the alert says the lineage may be out of date', /may be out of date/.test(text), text.slice(0, 160));
  check('the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
  check('the alert holds a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('the trees are still shown', (await trees.count()) === before, `${await trees.count()} of ${before}`);
  check('no "No derived agents"', (await p.getByText('No derived agents').count()) === 0);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  failing = false;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the stale alert is gone', await until(async () => (await p.locator('[data-lineage-stale]').count()) === 0, 10000));
  check('after Retry the trees are still shown', (await trees.count()) > 0);
  await p.unroute(AG).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
