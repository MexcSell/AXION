// api mode: the AXION server panel (System Operations > Services) when GET /operations/health fails after a good load.
// The anchor read is mocked bad ("rewritten"). After a good load, the health read answers 500 (until the Retry click):
// a role=alert [data-server-health-error] says "Server tiles may be out of date: <error>" with a Retry button, the chip
// says "unreachable", the [data-testid=audit-anchor] tile stays with its bad data-status, and Retry reads BOTH
// /operations/health and /operations/anchors; once they succeed the alert is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-server-health-stale.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // the anchor check always answers a bad (rewritten) result; it is served by the mock, so the server's rate limit is not hit
  let anchorCalls = 0;
  const now = new Date().toISOString();
  const badAnchor = { configured: true, ok: false, lastAnchorAt: now, restartedAt: null, reason: null, checkedAt: now,
    tenants: [{ tenant: 'demo', status: 'rewritten', anchoredSeq: 7, anchoredAt: now, reason: 'mocked rewrite' }] };
  await p.route(/\/api\/v1\/operations\/anchors(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    anchorCalls++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(badAnchor) });
  });
  // GET /operations/health answers 500 while failing is set, until just before the Retry click (StrictMode runs effects
  // twice in dev and the panel polls every 15 s, so the failure holds instead of failing once)
  let failing = false, failed = 0, through = 0;
  await p.route(/\/api\/v1\/operations\/health(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=services', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('.ops-server-health').first();
  const grid = panel.locator('[data-testid="server-health"]');
  const tile = panel.locator('[data-testid="audit-anchor"]');
  const alert = panel.locator('[data-server-health-error]');
  check('the first load shows the health grid', await until(async () => (await grid.count()) === 1 && (await grid.locator('.svc-card').count()) > 2, 15000));
  check('the anchor tile shows the mocked bad status', await until(async () => (await tile.getAttribute('data-status')) === 'rewritten', 10000), String(await tile.getAttribute('data-status').catch(() => null)));
  check('the anchor tile says History was rewritten', /History was rewritten/.test(await tile.innerText().catch(() => '')));
  check('no health error after a good load', (await alert.count()) === 0);
  const cardsBefore = await grid.locator('.svc-card').count();

  // the next health read fails; the Refresh button triggers it at once
  failing = true;
  await panel.getByRole('button', { name: 'Refresh now' }).first().click();
  check('the health read was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('a role=alert error appears', await until(async () => (await alert.count()) === 1, 10000));
  check('the error has role=alert', (await alert.getAttribute('role')) === 'alert');
  const text = (await alert.count()) ? await alert.innerText() : '';
  check('the error says the server tiles may be out of date', /may be out of date:\s*mocked failure/.test(text), text);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the error holds a Retry button', (await retry.count()) === 1);
  check('the chip says unreachable', (await panel.getByText('unreachable', { exact: true }).count()) === 1);
  check('the audit-anchor tile stays visible', (await tile.count()) === 1);
  check('the audit-anchor tile keeps its bad status', (await tile.getAttribute('data-status')) === 'rewritten' && /History was rewritten/.test(await tile.innerText()));
  check('the earlier tiles are still shown', (await grid.locator('.svc-card').count()) === cardsBefore, String(await grid.locator('.svc-card').count()));

  // both reads work again; Retry reads both and the error clears
  await until(async () => !(await retry.isDisabled()), 5000);
  failing = false;
  const h0 = through, a0 = anchorCalls;
  await retry.click();
  check('the Retry click reads /operations/health', await until(async () => through > h0, 3000, 25), `through ${through - h0}`);
  check('the Retry click reads /operations/anchors', await until(async () => anchorCalls > a0, 3000, 25), `anchors ${anchorCalls - a0}`);
  check('after Retry the error is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the chip says live data', await until(async () => (await panel.getByText('live data', { exact: true }).count()) === 1, 5000));
  check('after Retry the anchor tile still shows the bad status', (await tile.getAttribute('data-status')) === 'rewritten');
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
