// api mode: the Overview KPI tiles "Staffed Agents" and "Verified Success" when their read fails (until Retry).
// The tile text is 'unavailable' with role=alert and a small Retry button ([data-kpi-retry]); clicking it reads again,
// the tile shows its number, the Retry button is gone and the URL does not change (the click never reaches the tile).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-kpi-tile-retry.mjs"  (the base URL comes from _base.mjs)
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

/** Fails every GET matching `re` with a 500 until `state.failing` is cleared (StrictMode and events may re-read). */
const failUntilRetry = async (re) => {
  const state = { failing: true, failed: 0, through: 0 };
  await p.route(re, (route) => {
    if (route.request().method() === 'GET' && state.failing) { state.failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') state.through++;
    return route.continue();
  });
  return state;
};

/** One tile: shows 'unavailable' + role=alert + Retry; Retry reads again, fills the tile and keeps the URL. */
const tileCase = async (label, re, filled) => {
  const st = await failUntilRetry(re);
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  const tile = p.locator(`.kt[aria-label^="${label}:"]`);
  check(`${label}: the failed read shows 'unavailable'`, await until(async () => (await tile.getAttribute('aria-label')) === `${label}: unavailable`, 15000), String(await tile.getAttribute('aria-label').catch(() => '')));
  check(`${label}: the mocked failure was served`, st.failed > 0, String(st.failed));
  check(`${label}: the text is a role=alert`, (await tile.locator('[role=alert]', { hasText: 'unavailable' }).count()) === 1);
  const retry = tile.locator('[data-kpi-retry]');
  check(`${label}: the tile offers a Retry button [data-kpi-retry]`, (await retry.count()) === 1);
  check(`${label}: no request got through before the Retry click`, st.through === 0, `through ${st.through}`);
  const url = p.url();
  st.failing = false;
  await retry.click();
  check(`${label}: the Retry click sends the read within about 2 s`, await until(async () => st.through > 0, 2000, 25), `through ${st.through}`);
  await settle(p);
  check(`${label}: after Retry the tile shows a number`, await until(async () => (await tile.getAttribute('aria-label')) !== `${label}: unavailable` && (await tile.locator(filled).count()) === 1, 15000), String(await tile.getAttribute('aria-label').catch(() => '')));
  check(`${label}: after Retry the alert and the Retry button are gone`, await until(async () => (await tile.locator('[role=alert]').count()) === 0 && (await retry.count()) === 0, 5000));
  check(`${label}: the Retry click did not change the page`, p.url() === url, `${url} -> ${p.url()}`);
  await p.unroute(re);
};

try {
  await tileCase('Staffed Agents', /\/api\/v1\/agent-instances(\?|$)/, '[data-kpi-staffed]');
  await tileCase('Verified Success', /\/api\/v1\/company\/scorecard(\?|$)/, '[data-kpi-n]');
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
