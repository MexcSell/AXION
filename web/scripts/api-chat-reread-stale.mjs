// api mode: the General Manager channel is open and loaded, then the re-read after a reconnect (refreshLoadedChannels) fails.
// The chat keeps showing its messages, with a role=alert note: "The messages shown may be out of date", the error and Retry.
// Retry with the API restored re-reads only that channel: the note goes away and a message added meanwhile is shown.
// GET /channels/gm/messages fails while a flag is set (so StrictMode double effects and read marks fail too), cleared just
// before the Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-reread-stale.mjs"  (the base URL comes from _base.mjs)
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

let fail = false, failed = 0, rereads = 0;
const re = /\/api\/v1\/channels\/gm\/messages(\?.*)?$/;
await p.route(re, (route) => {
  if (route.request().method() !== 'GET') return route.continue();
  const reread = route.request().url().includes('mark=0');
  if (fail) { if (reread) failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
  if (reread) rereads++;
  return route.continue().catch(() => {});
});

try {
  const first = `reread stale first ${Date.now().toString(16)}`;
  check('a first message is in the GM channel', (await post(first, 'stale1')) === 201);

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.waitForSelector('[data-journey="chat-launch"]', { state: 'visible', timeout: 20000 });
  await p.locator('[data-journey="chat-launch"]').first().click();
  await p.waitForSelector('[data-journey="chat-ready"]', { state: 'visible', timeout: 20000 });
  const firstRow = p.locator('.dock-thread .bubble-row', { hasText: first });
  check('the GM channel loads with its messages', await until(async () => (await firstRow.count()) > 0, 20000));
  const stale = p.locator('[role=alert][data-channel-stale]').filter({ hasText: /may be out of date/ });
  check('no stale note after a good load', (await stale.count()) === 0);

  fail = true;
  const before = failed;
  const started = await p.evaluate(async () => { const c = await import('/src/api/chat.ts'); await c.refreshLoadedChannels(); return true; }).catch((e) => String(e));
  check('the re-read was started', started === true, String(started));
  check('the mocked re-read failure was served', await until(async () => failed > before, 8000), String(failed - before));
  check('a role=alert says the messages may be out of date', await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
  const note = (await stale.innerText().catch(() => '')) || '';
  check('the note shows the error', note.includes('mocked failure'), note.slice(0, 160));
  check('the messages are still shown', (await firstRow.count()) > 0);
  check('no "Could not load" error replaces the chat', (await p.locator('.dock-thread', { hasText: 'Could not load this conversation' }).count()) === 0);

  const added = `reread stale added ${Date.now().toString(16)}`;
  check('a new message is added on the server', (await post(added, 'stale2')) === 201);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the note offers Retry', (await retry.count()) === 1);
  if ((await retry.count()) === 1) {
    const ok = rereads;
    fail = false;
    await retry.click();
    check('Retry re-reads the channel', await until(async () => rereads > ok, 5000, 50), `${ok} → ${rereads}`);
    check('after Retry the note goes away', await until(async () => (await stale.count()) === 0, 8000));
    check('after Retry the new message is shown', await until(async () => (await p.locator('.dock-thread .bubble-row', { hasText: added }).count()) > 0, 8000));
    check('after Retry the earlier messages are still shown', (await firstRow.count()) > 0);
  }
  fail = false;
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
fail = false;
await p.unroute(re).catch(() => {});
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
