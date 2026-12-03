// api mode: the chat composer frees the previews (blob: object URLs) of files still waiting in it when it goes away. The
// composer is keyed per conversation, so switching to another conversation partner in a mission chat throws it away.
// URL.revokeObjectURL is wrapped in a spy (init script).
// 1. In a mission of our own, the GM's conversation with the owner: attach an image, do not send it, switch to another
//    partner. revokeObjectURL must have been called with that image's preview URL.
// 2. Back with the owner: attach an image and send it, then switch partners. The sent image's preview URL must not be revoked.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-composer-revoke.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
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
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the revoke spy is installed', await p.evaluate(() => Array.isArray(window.__revoked)));
  const mid = await newMission(p, base, 'composer-revoke');
  check('a mission of our own is created', !!mid, String(mid));
  check('the mission is staffed (GM and at least one more agent)', await until(async () => ((await (await p.request.get(base + `/api/v1/missions/${mid}/hierarchy`)).json()).nodes ?? []).length >= 2, 30000));
  await p.goto(`${base}/missions/${mid}?tab=conversations&agent=gm`, { waitUntil: 'domcontentloaded' }); await settle(p);

  const items = p.locator('.conv-main .cp-item');
  check('the GM has at least two conversation partners', await until(async () => (await items.count()) >= 2, 20000), String(await items.count()));
  const owner = items.filter({ hasText: 'You (Owner)' }).first();
  const other = items.filter({ hasNotText: 'You (Owner)' }).first();
  const composer = p.locator('.conv-main .composer').first();
  const imgInput = composer.locator('input[type="file"][accept="image/*"]');

  // ------------------------------------------------------------ 1. an unsent image is freed when the conversation changes
  await owner.click();
  check('the conversation with the owner opens', await until(async () => (await owner.getAttribute('aria-selected')) === 'true' && (await composer.count()) === 1, 15000));
  await imgInput.setInputFiles(png('left-unsent.png'));
  const chip = composer.locator('.cf', { hasText: 'left-unsent.png' });
  check('the unsent image preview shows', await until(async () => (await chip.locator('img').count()) === 1));
  const unsentUrl = await chip.locator('img').getAttribute('src');
  check('the preview is a blob: URL', !!unsentUrl && unsentUrl.startsWith('blob:'), String(unsentUrl));
  check('not revoked while attached', !(await wasRevoked(unsentUrl)));
  await other.click();
  check('switched to another conversation', await until(async () => (await other.getAttribute('aria-selected')) === 'true', 10000));
  check('the unsent image is gone from the composer', await until(async () => (await p.locator('.conv-main .cf', { hasText: 'left-unsent.png' }).count()) === 0));
  check('switching conversations revoked the unsent image\'s preview URL', await until(() => wasRevoked(unsentUrl), 5000), (await revoked()).join(', '));

  // ------------------------------------------------------------ 2. a sent image's preview is kept
  await owner.click();
  check('back in the conversation with the owner', await until(async () => (await owner.getAttribute('aria-selected')) === 'true' && (await composer.count()) === 1, 15000));
  const text = `composer revoke ${Date.now()}`;
  await composer.locator('textarea').fill(text);
  await imgInput.setInputFiles(png('sent-keep.png'));
  const keep = composer.locator('.cf', { hasText: 'sent-keep.png' });
  check('the image to send shows', await until(async () => (await keep.locator('img').count()) === 1));
  const sentUrl = await keep.locator('img').getAttribute('src');
  check('the image to send has a blob: URL', !!sentUrl && sentUrl.startsWith('blob:'), String(sentUrl));
  await composer.getByRole('button', { name: 'Send message' }).click();
  const sent = p.locator('.conv-main [data-journey="chat-sent"]', { hasText: text });
  check('the message is sent', await until(async () => (await sent.count()) === 1, 20000));
  await other.click();
  check('switched to another conversation after sending', await until(async () => (await other.getAttribute('aria-selected')) === 'true', 10000));
  await p.evaluate(() => new Promise((r) => setTimeout(r, 500))); // give a wrong cleanup the chance to run
  check('the sent image\'s preview URL was not revoked', !!sentUrl && !(await wasRevoked(sentUrl)), (await revoked()).join(', '));
  check('the unsent image\'s preview URL is still the one revoked', await wasRevoked(unsentUrl));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
