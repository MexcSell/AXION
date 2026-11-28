// api mode: when Settings › AI Chat cannot load the chat model route, the "Could not load the chat model" panel is in the
// shared LiveStatus live region (role=alert), so a screen reader hears it.
// GET /chat-model is answered with a 500.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-model-error-alert.mjs"  (the base URL comes from _base.mjs)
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
  // only the route itself (/chat-model), not /chat-model/usage
  const re = /\/api\/v1\/chat-model(\?|$)/;
  const h = (route) => route.request().method() !== 'GET' ? route.continue()
    : route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) });
  await p.route(re, h);
  await goto('/settings?tab=ai-chat');
  let seen = [];
  const ok = await until(async () => {
    seen = await p.locator('[role=alert]').evaluateAll((els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));
    return seen.some((t) => t.includes('Could not load the chat model'));
  }, 15000);
  check('AI Chat: "Could not load the chat model" is in role=alert', ok, ok ? '' : `saw: ${JSON.stringify(seen).slice(0, 160)}`);
  await p.unroute(re, h).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
