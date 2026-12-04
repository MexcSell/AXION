// api mode: the chat dock's conversation list (GET /channels).
// 1. First load fails: a role=alert "Conversations not loaded: <error>" with Retry, and no "Start a chat with any agent" hint.
//    Retry with the API restored loads the list and the alert goes away.
// 2. A later reload fails: the rows already shown stay, and a role=alert says the conversations and unread counts
//    may be out of date, with Retry; Retry re-reads the list and the alert goes away.
// GET /channels fails while a flag is set (so StrictMode double effects and backoff retries fail too), cleared just before Retry.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-dock-list-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const post = async (text, tag) => {
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const r = await p.request.post(base + '/api/v1/channels/gm/messages', { headers: { 'x-csrf': me.me.csrf, 'idempotency-key': `${tag}-${Date.now()}` }, data: { kind: 'reply', text } });
  return r.status();
};

let fail = false, failed = 0, loads = 0;
const re = /\/api\/v1\/channels(\?.*)?$/;
await p.route(re, (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  if (fail) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
  loads++;
  return route.continue().catch(() => {});
});

try {
  check('a message is in the GM channel', (await post(`dock list stale ${Date.now().toString(16)}`, 'dockstale')) === 201);

  // 1. the first load fails
  fail = true;
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.waitForSelector('[data-journey="chat-launch"]', { state: 'visible', timeout: 20000 });
  await p.locator('[data-journey="chat-launch"]').first().click();
  const dockList = p.locator('.chat-dock-list');
  await dockList.waitFor({ state: 'visible', timeout: 20000 });
  check('the mocked list failure was served', await until(async () => failed > 0, 10000), String(failed));
  const notLoaded = dockList.locator('[role=alert]').filter({ hasText: /not loaded/ });
  check('a role=alert says the conversations are not loaded', await until(async () => (await notLoaded.count()) === 1, 10000), String(await notLoaded.count()));
  check('the alert shows the error', ((await notLoaded.innerText().catch(() => '')) || '').includes('mocked failure'));
  const hint = dockList.getByText('Start a chat with any agent');
  check('no "Start a chat with any agent" hint without a list', (await hint.count()) === 0);
  const retry1 = notLoaded.getByRole('button', { name: 'Retry' });
  check('the not-loaded alert offers Retry', (await retry1.count()) === 1);
  if ((await retry1.count()) === 1) {
    const ok = loads;
    fail = false;
    await retry1.click();
    check('Retry loads the list', await until(async () => loads > ok, 5000, 50), `${ok} → ${loads}`);
    check('after Retry the not-loaded alert goes away', await until(async () => (await notLoaded.count()) === 0, 8000));
  }
  fail = false;
  const rows = dockList.locator('[data-channel-row]');
  check('the list shows rows', await until(async () => (await rows.count()) > 0, 10000), String(await rows.count()));
  const rowCount = await rows.count();

  // 2. a later reload fails
  const stale = dockList.locator('[role=alert]').filter({ hasText: /may be out of date/ });
  check('no stale alert after a good load', (await stale.count()) === 0);
  fail = true;
  const before = failed;
  const started = await p.evaluate(async () => { const c = await import('/src/api/chat.ts'); await c.loadChannels(); return true; }).catch((e) => String(e));
  check('the reload was started', started === true, String(started));
  check('the mocked reload failure was served', await until(async () => failed > before, 8000), String(failed - before));
  check('a role=alert says the list may be out of date', await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
  check('the stale alert mentions unread counts', /unread/.test((await stale.innerText().catch(() => '')) || ''));
  check('the kept rows stay', (await rows.count()) === rowCount, `${rowCount} → ${await rows.count()}`);
  check('no not-loaded alert while rows are kept', (await notLoaded.count()) === 0);
  const retry2 = stale.getByRole('button', { name: 'Retry' });
  check('the stale alert offers Retry', (await retry2.count()) === 1);
  if ((await retry2.count()) === 1) {
    const ok = loads;
    fail = false;
    await retry2.click();
    check('Retry reloads the list', await until(async () => loads > ok, 5000, 50), `${ok} → ${loads}`);
    check('after Retry the stale alert goes away', await until(async () => (await stale.count()) === 0, 8000));
    check('after Retry the rows are shown', (await rows.count()) > 0);
  }
  fail = false;
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
fail = false;
await p.unroute(re).catch(() => {});
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
