// api mode: the Results page (Library and Releases tabs) when GET /artifacts or GET /releases fails (until Retry).
// Each panel shows a role=alert message ([data-artifacts-error] / [data-releases-error]) with a Retry button inside it;
// clicking it reads again, the list or its empty-state text appears and the alert is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-results-retry.mjs"  (the base URL comes from _base.mjs)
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

const cases = [
  { name: 'artifacts', tab: 'library', path: /\/api\/v1\/artifacts(\?|$)/, empty: 'No artifacts have been recorded.' },
  { name: 'releases', tab: 'releases', path: /\/api\/v1\/releases(\?|$)/, empty: 'No releases have been recorded.' },
];

try {
  for (const c of cases) {
    // every GET answers 500 until just before the Retry click (StrictMode runs effects twice in the dev server,
    // so a fail-once mock would be used up early)
    let failed = 0, failing = true, through = 0;
    const handler = (route) => {
      if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (route.request().method() === 'GET') through++;
      return route.continue();
    };
    await p.route(c.path, handler);

    await p.goto(base + '/results?tab=' + c.tab, { waitUntil: 'domcontentloaded' });
    const alert = p.locator(`[data-${c.name}-error]`);
    check(`${c.name}: the failed load shows the error`, await until(async () => (await alert.count()) === 1, 15000));
    check(`${c.name}: the error has role=alert`, (await alert.getAttribute('role')) === 'alert');
    const retry = p.locator(`[role="alert"][data-${c.name}-error] button`, { hasText: 'Retry' });
    check(`${c.name}: the alert holds a Retry button`, (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
    check(`${c.name}: the mocked failure was served`, failed > 0, String(failed));

    failing = false;
    const before = through;
    await retry.click();
    check(`${c.name}: the Retry click sends the read within about 2 s`, await until(async () => through > before, 2000, 25), `through ${through}`);
    await settle(p);
    const shown = async () => (await p.locator('.subpanel').count()) > 0 || (await p.getByText(c.empty).count()) > 0;
    check(`${c.name}: after Retry the list or the empty-state text renders`, await until(shown, 15000));
    check(`${c.name}: after Retry the alert is gone`, await until(async () => (await alert.count()) === 0, 5000));
    await p.unroute(c.path, handler);
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
