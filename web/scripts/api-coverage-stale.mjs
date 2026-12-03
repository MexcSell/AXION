// api mode: the Org Coverage card (Agents > Policies) when a refresh of GET /organization/coverage fails after a good
// load. The facts of the earlier load stay ([data-coverage="active"]), a role=alert says "Coverage refresh failed: ...
// The facts below may be out of date." with a Retry button; Retry reads again and, on success, the alert is gone.
// The refresh is triggered the way the app does it on an org.* event: bumpProposals (api/orgProposals.ts).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-coverage-stale.mjs"  (the base URL comes from _base.mjs)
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
  // every GET /organization/coverage answers 500 while `failing` is set, until just before the Retry click (StrictMode
  // runs the effect twice in the dev server, so the failure holds instead of failing once)
  let failing = false, failed = 0, through = 0;
  await p.route(/\/api\/v1\/organization\/coverage(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (failed > 0) through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=policies', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const card = p.locator('[data-coverage-card]');
  const facts = card.locator('[data-coverage="active"]');
  const alert = card.locator('[role=alert]');
  check('the first load shows the coverage facts [data-coverage="active"]', await until(async () => (await facts.count()) === 1, 20000));
  check('no alert after a good load', (await alert.count()) === 0);
  const factLines = await facts.locator('[data-cov-fact]').count();

  // a later refresh fails
  failing = true;
  await p.evaluate(async () => { (await import('/src/api/orgProposals.ts')).bumpProposals(); });
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('a role=alert appears', await until(async () => (await alert.count()) === 1, 10000));
  const text = (await alert.count()) ? await alert.innerText() : '';
  check('the alert says the refresh failed', /Coverage refresh failed/.test(text), text);
  check('the alert says the facts may be out of date', /may be out of date/.test(text), text);
  check('the alert does not say "not loaded"', !/Coverage not loaded/.test(text), text);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('the facts of the earlier load stay', (await facts.count()) === 1 && (await facts.locator('[data-cov-fact]').count()) === factLines);
  check('the card does not fall back to Loading', (await card.getByText('Loading coverage').count()) === 0);

  // the route works again; Retry reads again and the alert clears
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the facts are shown', (await facts.count()) === 1);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
