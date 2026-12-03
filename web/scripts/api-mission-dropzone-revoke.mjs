// api mode: removing an image from a mission drop zone frees its preview (a blob: object URL) right away, not at reload.
// URL.revokeObjectURL is wrapped in a spy (init script).
// 1. Create Mission dialog (DL-01): attach an image, click 'Remove <name>'. revokeObjectURL must be called with that
//    thumbnail's src, and the thumbnail must be gone.
// 2. The shared DropZone (missions.tsx, used by DL-09 'Attach source, image or file' and the command dialog): the same
//    check on a mission of our own. This is the code path the fix changes.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-dropzone-revoke.mjs"  (the base URL comes from _base.mjs)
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
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the revoke spy is installed', await p.evaluate(() => Array.isArray(window.__revoked)));
  check('test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));

  // ------------------------------------------------------------ Create Mission (DL-01): remove the image
  await p.evaluate(() => window.__axion.openDialog('mission-create', {}));
  const create = p.locator('[data-dialog="DL-01"]').first();
  await create.waitFor({ timeout: 8000 });
  await create.locator('input[type=file]').setInputFiles(png('create-shot.png'));
  const card = create.locator('.ma-file', { hasText: 'create-shot.png' });
  check('Create Mission: the thumbnail shows', await until(async () => (await card.locator('img').count()) === 1));
  const createUrl = await card.locator('img').getAttribute('src');
  check('Create Mission: the thumbnail src is a blob: URL', !!createUrl && createUrl.startsWith('blob:'), String(createUrl));
  check('Create Mission: not revoked while attached', !(await wasRevoked(createUrl)));
  await create.getByRole('button', { name: 'Remove create-shot.png' }).click();
  check('Create Mission: the thumbnail is gone after Remove', await until(async () => (await card.count()) === 0));
  check('Create Mission: Remove revoked that thumbnail\'s src', await until(() => wasRevoked(createUrl), 3000), (await revoked()).join(', '));
  await create.getByRole('button', { name: 'Cancel' }).click();
  check('Create Mission: the dialog closes', await until(async () => (await p.locator('[data-dialog="DL-01"]').count()) === 0));

  // ------------------------------------------------------------ shared DropZone (DL-09) on our own mission
  const mid = await newMission(p, base, 'dropzone-revoke');
  check('a mission of our own is created', !!mid, String(mid));
  await p.goto(base + `/missions/${mid}?tab=overview`, { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the mission opens', await until(async () => (await p.locator('[data-journey="mission-ready"]').count()) > 0, 20000));
  check('test hook is available on the mission', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
  await p.evaluate((id) => window.__axion.openDialog('attach-files', { missionId: id }), mid);
  const dz = p.locator('[data-dialog="DL-09"]').first();
  await dz.waitFor({ timeout: 8000 });
  await dz.locator('input[type=file]').setInputFiles(png('zone-shot.png'));
  const thumb = dz.locator('.thumb', { hasText: 'zone-shot.png' });
  check('DropZone: the thumbnail shows', await until(async () => (await thumb.locator('img').count()) === 1));
  const zoneUrl = await thumb.locator('img').getAttribute('src');
  check('DropZone: the thumbnail src is a blob: URL', !!zoneUrl && zoneUrl.startsWith('blob:'), String(zoneUrl));
  check('DropZone: not revoked while attached', !(await wasRevoked(zoneUrl)));
  await dz.getByRole('button', { name: 'Remove zone-shot.png' }).click();
  check('DropZone: the thumbnail is gone after Remove', await until(async () => (await thumb.count()) === 0));
  check('DropZone: Remove revoked that thumbnail\'s src', await until(() => wasRevoked(zoneUrl), 3000), (await revoked()).join(', '));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
