// api mode: the Agent hierarchy (Agents > Directory > Hierarchy) when GET /organization/graph fails (until Retry).
// The hierarchy shows a role=alert banner with a Retry button ([data-org-graph-retry], aria-label); clicking it reads
// again, the hierarchy draws with its "Org revision N" note ([data-org-revision]) and the alert is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-hierarchy-retry.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /organization/graph answers 500 until just before the Retry click (StrictMode runs the effect twice in
  // the dev server, so a fail-once mock would be used up by a discarded run)
  let failed = 0, failing = true, through = 0;
  const re = /\/api\/v1\/organization\/graph(\?|$)/;
  await p.route(re, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=directory&view=hierarchy', { waitUntil: 'domcontentloaded' });
  const alert = p.locator('[role=alert][data-org-graph-error]');
  const note = p.locator('[data-org-revision]');
  const nodes = p.locator('.ah-node');
  check('the failed load shows a role=alert banner in place of the hierarchy', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  check('the alert says the reporting lines were not loaded', /Reporting lines not loaded/.test(await alert.innerText().catch(() => '')));
  const retry = alert.getByRole('button', { name: 'Retry loading the reporting lines' });
  check('the alert offers a Retry button with its aria-label', (await retry.count()) === 1);
  check('the Retry button carries [data-org-graph-retry]', (await alert.locator('[data-org-graph-retry]').count()) === 1);
  check('no hierarchy is drawn while the read fails', (await nodes.count()) === 0 && (await note.count()) === 0);

  check('no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  await settle(p);
  check('after Retry the hierarchy draws its agents', await until(async () => (await nodes.count()) > 0, 15000), String(await nodes.count()));
  check('after Retry the hierarchy shows its "Org revision N" note', await until(async () => (await note.count()) === 1 && /^Org revision \d+/.test(await note.innerText()), 15000), await note.first().innerText().catch(() => 'none'));
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  await p.unroute(re).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
