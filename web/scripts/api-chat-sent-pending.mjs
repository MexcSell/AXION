// api mode: the user's own chat bubble carries data-journey="chat-sent" only once the server has accepted the message.
// The message POST is held: while the bubble shows 'sending' there is no chat-sent marker; after the POST is released and
// the bubble is settled, the marker is on it. (A change that breaks posting must not look like a sent message.)
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-sent-pending.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

// every chat message POST waits until `release` is called
let release = () => {};
const gate = new Promise((r) => { release = r; });
let held = 0;
await p.route(/\/api\/v1\/.*\/messages(\?|$)/, async (route) => {
  if (route.request().method() !== 'POST') return route.continue();
  held++;
  await gate;
  return route.continue();
});

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.waitForSelector('[data-journey="chat-launch"]', { state: 'visible', timeout: 20000 });
  await p.locator('[data-journey="chat-launch"]').first().click();
  await p.waitForSelector('[data-journey="chat-ready"]', { state: 'visible', timeout: 20000 });

  const nonce = `pending check ${Date.now().toString(16)}`;
  const box = p.locator('[data-journey="chat-ready"]').first();
  await box.fill(nonce);
  await box.press('Enter');

  const bubble = p.locator('.bubble-row.right.human', { hasText: nonce });
  check('the own message renders while its POST is held', await until(async () => (await bubble.count()) === 1, 10000));
  check('the message POST is being held', await until(async () => held > 0, 5000), `held ${held}`);
  check('the pending bubble shows "sending"', await until(async () => (await bubble.locator('.bubble-status').innerText()).includes('sending'), 5000));
  check('the pending bubble has no chat-sent marker', (await bubble.getAttribute('data-journey')) === null, String(await bubble.getAttribute('data-journey')));
  check('no chat-sent marker carries the message while it is pending', (await p.locator('[data-journey="chat-sent"]', { hasText: nonce }).count()) === 0);

  release();
  const sent = p.locator('[data-journey="chat-sent"]', { hasText: nonce });
  check('after the server accepts it the bubble carries chat-sent', await until(async () => (await sent.count()) === 1, 15000));
  check('the accepted bubble no longer shows "sending"', !(await sent.locator('.bubble-status').innerText()).includes('sending'));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
release();
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
