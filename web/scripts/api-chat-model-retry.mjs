// api mode: Settings › AI Chat when its load of the chat model route fails. GET /chat-model answers 500 for the first
// load: the role=alert "Could not load the chat model" panel offers Retry. Then the route is let through, Retry is clicked,
// and the loaded route panel (its "Chat model order" list) appears and the alert is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-model-retry.mjs"  (the base URL comes from _base.mjs)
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
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };

try {
  // only the route itself (/chat-model), not /chat-model/usage; it fails for the first load (a dev StrictMode double
  // effect may send that load twice), then is let through before Retry
  const re = /\/api\/v1\/chat-model(\?|$)/;
  let failing = true;
  let failed = 0, through = 0;
  await p.route(re, (route) => {
    if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }); }
    if (route.request().method() === 'GET') through++;
    return route.continue();
  });
  await goto('/settings?tab=ai-chat');
  const alert = p.locator('[role=alert]').filter({ hasText: 'Could not load the chat model' });
  check('AI Chat: the failed load shows a role=alert error', await until(async () => (await alert.count()) === 1, 15000));
  check('AI Chat: the mocked failure was served', failed > 0, String(failed));
  check('AI Chat: no model rows while the load failed', (await p.locator('[data-chat-model]').count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('AI Chat: the alert offers Retry', (await retry.count()) === 1);

  // I3: the Retry click itself must send the read: nothing got through before it, and a GET goes through within about 1 s
  check('AI Chat: no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('AI Chat: the Retry click sends the read within about 1 s', await until(async () => through > 0, 1000, 25), `through ${through}`);
  // the loaded route panel: its order list renders even with no model configured (the throw-away e2e server has none, so
  // there may be no [data-chat-model] row at all)
  check('AI Chat: after Retry the chat model order appears', await until(async () => (await p.locator('ol[aria-label="Chat model order"]').count()) === 1, 10000));
  check('AI Chat: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
