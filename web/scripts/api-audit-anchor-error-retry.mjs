// api mode: the Audit anchor tile (System Operations > Services) when GET /operations/anchors fails (until Retry).
// The tile ([data-testid=audit-anchor]) stays visible with a role=alert "Audit anchor not checked: <message>" and a Retry
// button; clicking it reads again, the tile shows the real data-status (ok / anchor_missing / ...) and the alert is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-audit-anchor-error-retry.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /operations/anchors answers 500 until just before the Retry click (StrictMode runs effects twice in dev)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/operations\/anchors(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked anchor failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=services', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the server health grid rendered', await until(async () => (await p.locator('[data-testid="server-health"]').count()) === 1, 15000));
  check('the mocked failure was served', await until(async () => failed > 0, 10000), String(failed));
  const tile = p.locator('[data-testid="audit-anchor"]');
  check('the failed check still shows the audit-anchor tile', await until(async () => (await tile.count()) === 1, 8000));
  const alert = tile.locator('[role="alert"]');
  check('the tile shows a role=alert', await until(async () => (await alert.count()) === 1, 5000));
  const text = (await alert.first().innerText().catch(() => '')).trim();
  check('the alert says "Audit anchor not checked: <message>"', /Audit anchor not checked: mocked anchor failure/.test(text), text);
  const retry = tile.getByRole('button', { name: 'Retry' });
  check('the tile has a Retry button', (await retry.count()) === 1);

  failing = false;
  const before = through;
  if ((await retry.count()) === 1) await retry.click();
  check('the Retry click sends the read', await until(async () => through > before, 5000, 25), `through ${through}`);
  const status = async () => (await tile.getAttribute('data-status').catch(() => null)) ?? '';
  check('after Retry the tile shows a real data-status', await until(async () => { const s = await status(); return !!s && s !== 'not_checked'; }, 15000), await status());
  check('after Retry the alert is gone', await until(async () => (await tile.locator('[role="alert"]').count()) === 0 && !/not checked/.test(await tile.innerText().catch(() => '')), 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
