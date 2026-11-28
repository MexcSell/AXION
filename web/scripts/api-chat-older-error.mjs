// api mode: a failed 'load older messages' page in a direct channel is announced in the shared LiveStatus live region
// (role=alert) at the top of the thread with a Retry; when the retry succeeds the older messages render and the alert is gone.
// A member's administrators line gets 55 messages, so it has two pages (the page size is 50).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-older-error.mjs"  (the base URL comes from _base.mjs)
import { chromium, request } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const NAME = 'Olderchat';
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, NAME);
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

// message writes are limited per session (60 a minute): when one answers 429, sign in again as a fresh session
const writers = [];
const writer = async () => {
  const rc = await request.newContext();
  const r = await rc.post(base + '/api/v1/auth/connect', { data: { name: NAME, password: 'script-pass-1', device: { name: 'Chrome on Linux (script)', kind: 'desktop', browser: 'Chrome' } } });
  const body = await r.json().catch(() => ({}));
  if (r.status() !== 200) throw new Error('writer sign-in failed: ' + r.status());
  writers.push(rc);
  return { rc, csrf: body.me.csrf };
};
const dock = p.locator('[data-dialog="chat-dock"]');
const body = dock.locator('.thread-body').first();
const olderAlert = () => dock.locator('[role=alert]', { hasText: 'Could not load older messages' });
const countOf = async () => Number(((await dock.locator('.thread-count').first().innerText()).match(/\d+/) ?? ['0'])[0]);

try {
  const tag = `older-${Date.now()}`;
  const label = (i) => `${tag} n${String(i).padStart(3, '0')}`;
  let w = await writer();
  let saved = 0, sessions = 1;
  while (saved < 55 && sessions <= 6) {
    const r = await w.rc.post(base + '/api/v1/channels/admin/messages', { data: { kind: 'reply', text: label(saved + 1) }, headers: { 'x-csrf': w.csrf, 'idempotency-key': `${tag}-${saved + 1}` } });
    if (r.status() === 201) saved++;
    else if (r.status() === 429) { w = await writer(); sessions++; }
    else break;
  }
  check('55 messages are in the administrators line (two pages)', saved === 55, `saved ${saved}`);

  // the older page (?before=) answers 500 until released
  const OLDER = /\/api\/v1\/channels\/admin\/messages\?before=/;
  let failing = true;
  await p.route(OLDER, (route) => (failing && route.request().method() === 'GET'
    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) })
    : route.continue()));

  await p.goto(base + '/?chat=admin', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the administrators line opens in the chat dock', await until(async () => (await body.innerText()).includes(label(55)), 15000));
  check('the thread offers older messages', await until(async () => (await body.getAttribute('data-has-older')) === '1', 10000));
  check('no older-page alert before scrolling up', (await olderAlert().count()) === 0);
  const before = await countOf();

  const toTop = () => body.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await toTop();
  check('the failed older page is announced in role=alert', await until(async () => (await olderAlert().count()) === 1, 10000));
  const retry = olderAlert().getByRole('button', { name: 'Retry' });
  check('the alert offers a Retry button', (await retry.count()) === 1);
  check('no older messages were added after the failure', (await countOf()) === before, `count ${await countOf()} vs ${before}`);

  failing = false;
  await retry.click();
  check('after the retry the older messages are loaded', await until(async () => (await countOf()) > before, 10000), `count ${await countOf().catch(() => -1)} vs ${before}`);
  check('after the retry the alert is gone', await until(async () => (await olderAlert().count()) === 0, 10000));
  check('the oldest message renders at the top', await until(async () => { await toTop(); return (await body.locator('[data-mid]', { hasText: label(1) }).count()) > 0; }, 10000));
  check('no alert after all pages are loaded', (await olderAlert().count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
for (const rc of writers) await rc.dispose().catch(() => {});
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
