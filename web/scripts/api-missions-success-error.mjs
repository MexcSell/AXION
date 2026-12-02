// api mode: the Missions list header when GET /company/scorecard fails (until Retry).
// Three missions of our own are started and canceled first, so the server has enough evidence (n=3) for the
// verified-success figure. While the read fails, the header shows a role=alert "success rate not loaded" with a
// Retry button ([data-list-success-retry]) and no figure; after Retry the figure ([data-list-success]) appears
// and the alert is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-missions-success-error.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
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
  // evidence: three of our own missions reach a final state (canceled) through the page session
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const csrf = me.me.csrf;
  const act = async (id, action) => {
    for (let i = 0; i < 8; i++) {
      const r = await p.request.post(base + `/api/v1/missions/${id}/actions/${action}`, { data: {}, headers: { 'x-csrf': csrf, 'idempotency-key': `mse-${id}-${action}-${i}-${Date.now()}` } });
      if (r.status() === 200) return true;
      if (r.status() === 409 && action === 'start' && (await (await p.request.get(base + `/api/v1/missions/${id}`)).json()).mission?.serverStatus === 'running') return true; // staffing started it
      await new Promise((res) => setTimeout(res, 250));
    }
    return false;
  };
  let made = 0;
  for (let i = 0; i < 3; i++) {
    const id = await newMission(p, base, `success-error-${i + 1}`);
    if (id && await act(id, 'start') && await act(id, 'cancel')) made++;
  }
  check('three missions of our own were started and canceled', made === 3, String(made));
  const sc = await (await p.request.get(base + '/api/v1/company/scorecard')).json();
  const row = sc.rows?.find((r) => r.key === 'verified_success_rate');
  check('the server has enough evidence for the verified success rate', row?.state === 'ok' && row?.n >= 3, JSON.stringify(row ?? null));

  // every GET /company/scorecard answers 500 until just before the Retry click (StrictMode runs the effect twice in
  // the dev server, and events may re-read, so a fail-once mock would be used up by a discarded run)
  let failed = 0, failing = true, through = 0;
  await p.route(/\/api\/v1\/company\/scorecard(\?|$)/, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });

  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' });
  const head = p.locator('.mw-list-head');
  const alert = head.locator('[role=alert][data-list-success-error]');
  check('the Missions list header shows a role=alert', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked failure was served', failed > 0, String(failed));
  check('the alert says "success rate not loaded"', (await alert.innerText()).includes('success rate not loaded'));
  const retry = alert.locator('[data-list-success-retry]');
  check('the alert offers a Retry button [data-list-success-retry]', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
  check('no verified-success figure while the read fails', (await head.locator('[data-list-success]').count()) === 0);

  check('no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  await settle(p);
  check('after Retry the verified-success figure appears with its n', await until(async () => (await head.locator(`[data-list-success][data-n="${row?.n}"]`).count()) === 1 && (await head.innerText()).includes(`verified success (n=${row?.n})`), 15000));
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
