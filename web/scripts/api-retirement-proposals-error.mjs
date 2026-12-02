// api mode: Agents › Development › Skills (administrator) when GET /skills/retirement-proposals fails (until Retry).
// The retirement strip shows data-retirement="error" and a role=alert "Retirement proposals not loaded: …" with a Retry button,
// instead of the normal empty strip; clicking Retry reads again, the alert is gone and data-retirement shows the real state.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-retirement-proposals-error.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /skills/retirement-proposals answers 500 until just before the Retry click (StrictMode runs effects twice in the
  // dev server, so a fail-once mock would be used up early)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/skills\/retirement-proposals(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.getByRole('radio', { name: /Skills/ }).click();

  const strip = p.locator('[data-retirement]');
  check('the failed read sets data-retirement="error"', await until(async () => (await strip.getAttribute('data-retirement')) === 'error', 15000),
    String(await strip.getAttribute('data-retirement').catch(() => null)));
  const alert = strip.getByRole('alert');
  check('the strip shows a role=alert saying the proposals are "not loaded"', await until(async () => (await alert.count()) === 1 && (await alert.innerText()).includes('not loaded'), 5000));
  check('the alert names the failure', (await alert.innerText()).includes('mocked failure'));
  const retry = alert.getByRole('button', { name: /Retry/ });
  check('the alert has a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
  check('the mocked failure was served', failed > 0, String(failed));
  check('the strip is never "none" while the read fails', (await p.locator('[data-retirement="none"]').count()) === 0);

  failing = false;
  const before = through;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > before, 2000, 25), `through ${through}`);
  check('after Retry data-retirement shows the real state (none or a count)', await until(async () => /^(none|\d+)$/.test((await strip.getAttribute('data-retirement')) ?? ''), 15000),
    String(await strip.getAttribute('data-retirement').catch(() => null)));
  check('after Retry the alert is gone', await until(async () => (await strip.getByRole('alert').count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
