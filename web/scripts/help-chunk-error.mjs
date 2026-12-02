// The help registry chunk fails to load (until Retry): a "?" popover shows a role=alert "Help text could not be loaded" with a
// Retry button ([data-help-retry]) instead of "Loading the help text…" forever. Once the chunk is let through, Retry loads it and
// the popover shows the real help title and text. No page errors (the failed load is not an unhandled rejection).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/help-chunk-error.mjs"  (the base URL comes from _base.mjs)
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
  // the registry module (dev server: /src/help/registry.ts with any query; build: assets/registry-<hash>.js) fails for as long as
  // `failing` is set, so StrictMode's double effects or a hover before the click cannot use up the failure
  const REGISTRY = /\/(src\/help\/registry\.ts|assets\/registry-[\w-]+\.js)(\?|$)/;
  let failed = 0, failing = true, through = 0;
  await p.route(REGISTRY, (route) => {
    if (failing) { failed++; return route.abort('failed'); }
    through++;
    return route.continue();
  });

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.locator('[data-journey="overview-ready"]').first().waitFor({ timeout: 20000 });
  const q = p.locator('button.help-btn[data-help-key="overview.tabs"]').first();
  await q.waitFor({ timeout: 15000 });
  await q.hover();
  await q.click();
  const pop = p.locator('.help-pop');
  const alert = pop.locator('[role=alert]');
  check('the popover shows a role=alert message', await until(async () => (await alert.count()) === 1, 15000));
  check('the mocked chunk failure was served', failed > 0, String(failed));
  check('the alert says the help text could not be loaded', /could not be loaded/i.test(await alert.innerText().catch(() => '')));
  check('the popover no longer says "Loading the help text…"', !/Loading the help text/.test(await pop.innerText().catch(() => '')));
  const retry = alert.locator('[data-help-retry]');
  check('the alert offers a Retry button', (await retry.count()) === 1 && /^Retry$/.test((await retry.innerText()).trim()));
  check('no registry request got through before Retry', through === 0, `through ${through}`);

  failing = false;
  await retry.click();
  check('the Retry click loads the registry chunk', await until(async () => through > 0, 5000, 50), `through ${through}`);
  check('after Retry the popover shows the real help title', await until(async () => (await pop.locator('strong').first().innerText()).trim() === 'Overview views', 10000));
  check('after Retry the popover shows the real help text', await until(async () => /Pulse is the executive summary/.test(await pop.innerText()), 5000));
  check('after Retry the alert is gone', (await alert.count()) === 0);
  check('the "?" is now labelled with the topic', (await q.getAttribute('aria-label')) === 'Help: Overview views');
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
