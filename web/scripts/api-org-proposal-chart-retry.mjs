// api mode: the New organisation proposal dialog (DL-66) when GET /organization/graph fails (until Retry).
// The dialog shows a role=alert banner "Organisation chart not loaded: …" with a Retry button ([data-org-chart-retry]) and an
// error chip instead of "loading chart…"; clicking Retry reads again and the "from org revision N" chip appears. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-proposal-chart-retry.mjs"  (the base URL comes from _base.mjs)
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

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const open = p.getByRole('button', { name: 'New proposal', exact: true });
  check('the admin sees the "New proposal" button', await until(async () => (await open.count()) > 0, 15000));
  await open.click();
  const dlg = p.locator('[role="dialog"]').first();
  const alert = dlg.locator('[role=alert][data-org-chart-error]');
  const revChip = dlg.getByText(/from org revision \d+/);
  check('the failed load shows a role=alert banner in the dialog', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  check('the alert says the organisation chart was not loaded, with the error', /Organisation chart not loaded: mocked failure/.test(await alert.innerText().catch(() => '')), await alert.innerText().catch(() => 'none'));
  const retry = alert.locator('[data-org-chart-retry]');
  check('the alert offers a Retry button ([data-org-chart-retry])', (await retry.count()) === 1 && /Retry/.test(await retry.innerText()));
  check('no "loading chart…" while the read fails', (await dlg.getByText('loading chart…').count()) === 0);
  check('an error chip stands in place of the loading chip', (await dlg.locator('[data-org-chart-error-chip]').count()) === 1);
  check('no revision chip while the read fails', (await revChip.count()) === 0);

  check('no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the "from org revision N" chip appears', await until(async () => (await revChip.count()) === 1, 15000), await revChip.first().innerText().catch(() => 'none'));
  check('after Retry the alert and the error chip are gone', await until(async () => (await alert.count()) === 0 && (await dlg.locator('[data-org-chart-error-chip]').count()) === 0, 5000));
  await p.unroute(re).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
