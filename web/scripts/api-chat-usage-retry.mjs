// api mode: Settings › AI Chat, the admin-only Chat usage panel when its load fails. GET /chat-model/usage answers 500
// while a flag is set: the role=alert "Could not load the chat usage" offers Retry. Then the read is let through (answered
// with one mocked row, since the throw-away e2e server has no chat usage), Retry is clicked and the usage table appears.
// Last, the period is switched while the read fails again: the previous period's rows must not stay under the new label.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-usage-retry.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator: only administrators see the Chat usage panel
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };

const MODEL = 'mock-usage-model';
try {
  // only the usage read; it fails while `failing` is set (a dev StrictMode double effect may send a load twice)
  const re = /\/api\/v1\/chat-model\/usage(\?|$)/;
  let failing = true;
  let failed = 0, through = 0;
  const failedDays = [];
  await p.route(re, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const days = Number(new URL(route.request().url()).searchParams.get('days'));
    if (failing) { failed++; failedDays.push(days); return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    through++;
    const row = { day: '2026-11-30', modelId: MODEL, calls: 3, errors: 0, answered: 3, inputTokens: 120, outputTokens: 45 };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ days, rows: [row], fallbacks: 0 }) });
  });
  await goto('/settings?tab=ai-chat');
  const alert = p.locator('[role=alert]').filter({ hasText: 'Could not load the chat usage' });
  const table = p.locator('table.chatm-usage');
  const rows = p.locator('table.chatm-usage tbody tr').filter({ hasText: MODEL });
  check('Chat usage: the failed load shows a role=alert error', await until(async () => (await alert.count()) === 1, 15000));
  check('Chat usage: the mocked failure was served', failed > 0, String(failed));
  check('Chat usage: no usage table while the load failed', (await table.count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Chat usage: the alert offers Retry', (await retry.count()) === 1);

  // the Retry click itself must send the read: nothing got through before it
  check('Chat usage: no request got through before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('Chat usage: the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('Chat usage: after Retry the usage table appears with its row', await until(async () => (await rows.count()) === 1, 10000));
  check('Chat usage: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));

  // switch the period while the read fails: the 7-day rows must not stay under the 30-day label, and the error shows
  failing = true;
  const before = failed;
  await p.getByRole('radiogroup', { name: 'Period' }).getByRole('radio', { name: '30 days' }).click();
  check('Chat usage: the 30-day read was failed', await until(async () => failedDays.slice(before).includes(30), 5000), failedDays.join(','));
  check('Chat usage: after the failed period switch the alert shows', await until(async () => (await alert.count()) === 1, 10000));
  check('Chat usage: the previous period\'s rows are not shown', (await rows.count()) === 0 && (await table.count()) === 0);
  check('Chat usage: the new period is selected', (await p.getByRole('radio', { name: '30 days' }).getAttribute('aria-checked')) === 'true');
  check('Chat usage: the alert offers Retry after the switch', (await alert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
