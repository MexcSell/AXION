// api mode: the Message details dialog (DL-16) claims a copy only when the clipboard accepted it. With
// navigator.clipboard.writeText stubbed to reject, Copy and Copy trace show no 'Copied' / 'Trace ID copied' toast but the
// select-to-copy info toasts; with a resolving stub the success toasts appear and the right text was written.
// The message is the user's own chat message (GM chat on /overview), so no mission is needed.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-message-copy-error.mjs"  (the base URL comes from _base.mjs)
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
// the clipboard stub: rejects while window.__clipMode is 'reject', resolves otherwise; every write is recorded
await ctx.addInitScript(() => {
  window.__clipMode = 'reject';
  window.__clipWrites = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (t) => { window.__clipWrites.push({ text: t, mode: window.__clipMode }); return window.__clipMode === 'reject' ? Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError')) : Promise.resolve(); } },
  });
});
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const toastTitled = (title) => p.locator('.toast').filter({ has: p.locator('div', { hasText: title }) });
const COPIED = /^Copied$/, TRACE = /^Trace ID copied$/, SEL_TEXT = /^Select the message text to copy it$/, SEL_ID = /^Select the message ID to copy it$/;

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.waitForSelector('[data-journey="chat-launch"]', { state: 'visible', timeout: 20000 });
  await p.locator('[data-journey="chat-launch"]').first().click();
  await p.waitForSelector('[data-journey="chat-ready"]', { state: 'visible', timeout: 20000 });

  const nonce = `copy check ${Date.now().toString(16)}`;
  const box = p.locator('[data-journey="chat-ready"]').first();
  await box.fill(nonce);
  await box.press('Enter');
  const sent = p.locator('[data-journey="chat-sent"]', { hasText: nonce });
  check('the own message is accepted', await until(async () => (await sent.count()) === 1, 15000));

  await sent.getByRole('button', { name: 'Message details' }).click();
  const dlg = p.locator('[role="dialog"]', { hasText: 'Message details' }).last();
  await dlg.waitFor({ timeout: 8000 });
  const msgId = (await dlg.locator('dt', { hasText: /^Message ID$/ }).locator('xpath=following-sibling::dd[1]').innerText()).trim();
  check('the dialog shows the message ID', msgId.length > 0, msgId);
  const copyBtn = dlg.getByRole('button', { name: 'Copy', exact: true });
  const traceBtn = dlg.getByRole('button', { name: 'Copy trace', exact: true });

  // refused clipboard: no success claim, a select-to-copy toast instead
  await copyBtn.click();
  await traceBtn.click();
  check('refused: Copy tells the user to select the text', await until(async () => (await toastTitled(SEL_TEXT).count()) === 1, 5000));
  check('refused: Copy trace tells the user to select the ID', await until(async () => (await toastTitled(SEL_ID).count()) === 1, 5000));
  await p.waitForTimeout(800);
  check('refused: no "Copied" toast', (await toastTitled(COPIED).count()) === 0);
  check('refused: no "Trace ID copied" toast', (await toastTitled(TRACE).count()) === 0);
  const refused = await p.evaluate(() => window.__clipWrites.filter((w) => w.mode === 'reject').map((w) => w.text));
  check('refused: both writes were attempted', refused.includes(nonce) && refused.includes(msgId), JSON.stringify(refused));

  // accepted clipboard: the success toasts still appear
  await p.evaluate(() => { window.__clipMode = 'resolve'; });
  await copyBtn.click();
  check('accepted: Copy shows "Copied"', await until(async () => (await toastTitled(COPIED).count()) === 1, 5000));
  await traceBtn.click();
  check('accepted: Copy trace shows "Trace ID copied"', await until(async () => (await toastTitled(TRACE).count()) === 1, 5000));
  const ok = await p.evaluate(() => window.__clipWrites.filter((w) => w.mode === 'resolve').map((w) => w.text));
  check('accepted: the message text and its ID were written', ok[0] === nonce && ok[1] === msgId, JSON.stringify(ok));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
