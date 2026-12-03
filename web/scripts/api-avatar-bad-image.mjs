// api mode: Settings › Users › My profile. An avatar upload that is typed image/png but holds invalid bytes fails to decode:
// an error toast 'Could not read that image' shows, the avatar stays as it was (Save profile stays disabled), and the
// preview object URL created for that file is revoked exactly once. A valid PNG still becomes the avatar and its URL is
// revoked exactly once too. URL.createObjectURL / URL.revokeObjectURL are wrapped in spies (init script).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-avatar-bad-image.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await ctx.addInitScript(() => {
  window.__created = []; window.__revoked = [];
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (o) => { const u = create(o); window.__created.push(u); return u; };
  URL.revokeObjectURL = (u) => { window.__revoked.push(String(u)); return revoke(u); };
});
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const spies = () => p.evaluate(() => ({ created: window.__created.slice(), revoked: window.__revoked.slice() }));
const resetSpies = () => p.evaluate(() => { window.__created.length = 0; window.__revoked.length = 0; });
const toastTitled = (title) => p.locator('.toast').filter({ has: p.locator('div', { hasText: title }) });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const BROKEN = Buffer.from('this is not a png at all, just some bytes');

try {
  await p.goto(base + '/settings?tab=users', { waitUntil: 'domcontentloaded' }); await settle(p);
  const avatar = p.getByRole('button', { name: 'Avatar preview' });
  check('My profile shows the avatar', await until(async () => (await avatar.count()) === 1, 15000));
  const input = p.locator('input[type=file][aria-label="Upload avatar image"]');
  const save = p.getByRole('button', { name: 'Save profile' });
  check('the spies are installed', await p.evaluate(() => Array.isArray(window.__created) && Array.isArray(window.__revoked)));
  const before = await avatar.innerHTML();
  check('Save profile starts disabled', await save.isDisabled());

  // ------------------------------------------------------------ invalid bytes typed image/png
  await resetSpies();
  await input.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: BROKEN });
  check('bad image: the error toast shows', await until(async () => (await toastTitled('Could not read that image').count()) >= 1, 8000));
  const s1 = await spies();
  check('bad image: one preview URL was created', s1.created.length === 1, JSON.stringify(s1));
  check('bad image: that URL was revoked exactly once', s1.created.length === 1 && s1.revoked.filter((u) => u === s1.created[0]).length === 1, JSON.stringify(s1));
  check('bad image: the avatar is unchanged', (await avatar.innerHTML()) === before);
  check('bad image: no image in the avatar', (await avatar.locator('img').count()) === 0);
  check('bad image: Save profile stays disabled', await save.isDisabled());

  // ------------------------------------------------------------ a valid PNG still works
  await resetSpies();
  await input.setInputFiles({ name: 'good.png', mimeType: 'image/png', buffer: PNG });
  check('good image: the avatar shows the cropped image', await until(async () => ((await avatar.locator('img').getAttribute('src')) ?? '').startsWith('data:image/jpeg'), 8000));
  const s2 = await spies();
  check('good image: one preview URL was created', s2.created.length === 1, JSON.stringify(s2));
  check('good image: that URL was revoked exactly once', s2.created.length === 1 && s2.revoked.filter((u) => u === s2.created[0]).length === 1, JSON.stringify(s2));
  check('good image: Save profile is enabled', await until(async () => !(await save.isDisabled()), 3000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
