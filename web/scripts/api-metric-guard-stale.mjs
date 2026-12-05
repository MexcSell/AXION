// api mode: the Goodhart guard when a refresh of GET /company/metric-guard fails after a good load. The guard buttons of the
// earlier read stay on the Company Scorecard rows ([data-guard-key]), a role=alert "Metric guard refresh failed: ... The
// gameable marks may be out of date." with a Retry button ([data-guard-stale], [data-guard-stale-retry]) appears, and no
// "not loaded" alert shows; Retry reads again and, once the API recovers, the alert is gone. No page errors.
// The refresh is triggered the way the app does it on events: bumpScorecard.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-metric-guard-stale.mjs"  (the base URL comes from _base.mjs)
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
  // every GET /company/metric-guard answers 500 while `failing` is set, until just before the Retry click (StrictMode runs
  // the effect twice in the dev server, and events may re-read, so the failure holds instead of failing once)
  let failing = false, failed = 0, okReads = 0, through = 0;
  await p.route(/\/api\/v1\/company\/metric-guard(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    okReads++;
    if (failed > 0) through++;
    return route.continue();
  });

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('section[data-scorecard]');
  const rows = panel.locator('[data-row]');
  const guards = panel.locator('[data-row] [data-guard-key]');
  const stale = panel.locator('[role=alert][data-guard-stale]');
  const notLoaded = p.locator('[data-guard-error]');
  check('the scorecard rows render', await until(async () => (await rows.count()) > 0, 20000));
  check('the first metric-guard read went through', await until(async () => okReads > 0, 15000), String(okReads));
  check('the first load shows a guard button on every scorecard row', await until(async () => { const n = await rows.count(); return n > 0 && (await guards.count()) === n; }, 15000));
  check('no stale guard alert after a good load', (await stale.count()) === 0);
  check('no "not loaded" guard alert after a good load', (await notLoaded.count()) === 0);
  const guardCount = await guards.count();

  // a later refresh fails
  failing = true;
  await p.evaluate(async () => { (await import('/src/api/scorecard.ts')).bumpScorecard(); });
  check('the metric-guard refresh was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('a role=alert [data-guard-stale] appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the refresh failed and the marks may be out of date', /Metric guard refresh failed/.test(text) && /The gameable marks may be out of date/.test(text), text);
  check('the alert carries the error text', text.includes('mocked failure'), text);
  const retry = stale.locator('[data-guard-stale-retry]');
  check('the alert holds a Retry button [data-guard-stale-retry]', (await retry.count()) === 1 && /Retry/.test((await retry.textContent()) ?? ''));
  check('the guard buttons of the earlier read stay', (await guards.count()) === guardCount && guardCount > 0, `${await guards.count()} of ${guardCount}`);
  check('no "not loaded" guard alert while rows are held', (await notLoaded.count()) === 0);

  // the API recovers; Retry reads again and the alert clears
  check('no successful metric-guard read before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the guard buttons are shown', (await guards.count()) === guardCount);
  check('after Retry no "not loaded" guard alert', (await notLoaded.count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
