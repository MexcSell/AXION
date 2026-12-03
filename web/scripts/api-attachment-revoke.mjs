// api mode: an attachment's preview (a blob: object URL) is freed when the file is removed before sending, and kept for a
// file that was sent. URL.revokeObjectURL is wrapped in a spy (init script). An image is attached in the GM chat composer
// and in the Add mission dialog (DL-01) and removed with its X button: revoke must be called with that file's preview URL.
// An image attached in the dialog that is then closed with Cancel is freed too. Last, a chat image is sent: its URL is not
// revoked and the sent message still shows the image.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-attachment-revoke.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => {
  window.__revoked = [];
  const orig = URL.revokeObjectURL.bind(URL);
  URL.revokeObjectURL = (u) => { window.__revoked.push(String(u)); return orig(u); };
});
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const revoked = () => p.evaluate(() => window.__revoked.slice());
const wasRevoked = async (u) => (await revoked()).includes(u);

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const png = (name) => ({ name, mimeType: 'image/png', buffer: PNG });

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the revoke spy is installed', await p.evaluate(() => Array.isArray(window.__revoked)));

  // ------------------------------------------------------------ chat composer: remove with X
  await p.locator('[data-journey="chat-launch"]').first().click();
  const ta = p.locator('[data-journey="chat-ready"]').first();
  check('GM chat opens', await until(async () => (await ta.count()) === 1 && await ta.isVisible(), 15000));
  const composer = p.locator('.composer:has([data-journey="chat-ready"])').first();
  await composer.locator('input[type="file"][accept="image/*"]').setInputFiles(png('drop-me.png'));
  const chip = composer.locator('.cf', { hasText: 'drop-me.png' });
  check('Chat: the image preview shows', await until(async () => (await chip.locator('img').count()) === 1));
  const chatUrl = await chip.locator('img').getAttribute('src');
  check('Chat: the preview is a blob: URL', !!chatUrl && chatUrl.startsWith('blob:'), String(chatUrl));
  check('Chat: not revoked while attached', !(await wasRevoked(chatUrl)));
  await composer.getByRole('button', { name: 'Remove drop-me.png' }).click();
  check('Chat: the file is gone after X', await until(async () => (await chip.count()) === 0));
  check('Chat: X revoked that file\'s preview URL', await until(() => wasRevoked(chatUrl), 3000), (await revoked()).join(', '));

  // ------------------------------------------------------------ chat composer: a sent image keeps its URL
  const text = `revoke check ${Date.now()}`;
  await ta.fill(text);
  await composer.locator('input[type="file"][accept="image/*"]').setInputFiles(png('keep-me.png'));
  const keep = composer.locator('.cf', { hasText: 'keep-me.png' });
  check('Chat: the image to send shows', await until(async () => (await keep.locator('img').count()) === 1));
  const sentUrl = await keep.locator('img').getAttribute('src');
  await composer.getByRole('button', { name: 'Send message' }).click();
  const sent = p.locator('[data-journey="chat-sent"]', { hasText: text });
  check('Chat: the message is sent', await until(async () => (await sent.count()) === 1, 20000));
  check('Chat: the sent message shows the image', await until(async () => sent.locator('.bubble-atts img').first().evaluate((img) => img.complete && img.naturalWidth > 0), 15000));
  check('Chat: the sent image\'s preview URL was not revoked', !!sentUrl && !(await wasRevoked(sentUrl)), String(sentUrl));

  // ------------------------------------------------------------ Add mission dialog: remove with X
  check('test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
  await p.evaluate(() => window.__axion.openDialog('mission-create', {}));
  const dlg = p.locator('[data-dialog="DL-01"]').first();
  await dlg.waitFor({ timeout: 8000 });
  await dlg.locator('input[type=file]').setInputFiles(png('mission-shot.png'));
  const card = dlg.locator('.ma-file', { hasText: 'mission-shot.png' });
  check('Add mission: the image preview shows', await until(async () => (await card.locator('img').count()) === 1));
  const maUrl = await card.locator('img').getAttribute('src');
  check('Add mission: the preview is a blob: URL', !!maUrl && maUrl.startsWith('blob:'), String(maUrl));
  check('Add mission: not revoked while attached', !(await wasRevoked(maUrl)));
  await dlg.getByRole('button', { name: 'Remove mission-shot.png' }).click();
  check('Add mission: the file is gone after X', await until(async () => (await card.count()) === 0));
  check('Add mission: X revoked that file\'s preview URL', await until(() => wasRevoked(maUrl), 3000), (await revoked()).join(', '));

  // ------------------------------------------------------------ Add mission dialog: closed without adding
  await dlg.locator('input[type=file]').setInputFiles(png('left-behind.png'));
  const left = dlg.locator('.ma-file', { hasText: 'left-behind.png' });
  check('Add mission: a second image shows', await until(async () => (await left.locator('img').count()) === 1));
  const leftUrl = await left.locator('img').getAttribute('src');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  check('Add mission: the dialog closes on Cancel', await until(async () => (await p.locator('[data-dialog="DL-01"]').count()) === 0));
  check('Add mission: Cancel revoked the attached file\'s preview URL', await until(() => wasRevoked(leftUrl), 5000), (await revoked()).join(', '));
  check('Chat: the sent image\'s URL is still not revoked at the end', !(await wasRevoked(sentUrl)));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
