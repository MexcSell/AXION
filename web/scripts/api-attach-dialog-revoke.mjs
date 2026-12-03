// api mode: the Attach dialog (DL-09 'Attach source, image or file', missions.tsx AttachDialog) frees every image preview
// (a blob: object URL) still listed when it closes, whether the files were attached or the dialog was cancelled.
// URL.revokeObjectURL is wrapped in a spy (init script). On a mission of our own:
// (a) open Attach, drop 2 images, Cancel: both thumbnails' src must be revoked;
// (b) open Attach, drop 2 images, Attach: the files reach the mission and both thumbnails' src must be revoked.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-attach-dialog-revoke.mjs"  (the base URL comes from _base.mjs)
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

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Opens DL-09 on the mission, drops the named images on its drop zone; returns the dialog and the thumbnails' src. */
async function openAndDrop(mid, names, label) {
  await p.evaluate((id) => window.__axion.openDialog('attach-files', { missionId: id }), mid);
  const dz = p.locator('[data-dialog="DL-09"]').first();
  await dz.waitFor({ timeout: 8000 });
  const dataTransfer = await p.evaluateHandle(({ b64, list }) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dt = new DataTransfer();
    for (const n of list) dt.items.add(new File([bytes], n, { type: 'image/png' }));
    return dt;
  }, { b64: PNG_B64, list: names });
  await dz.locator('.dropzone').dispatchEvent('drop', { dataTransfer });
  const urls = [];
  for (const n of names) {
    const img = dz.locator('.thumb', { hasText: n }).locator('img');
    check(`${label}: the ${n} thumbnail shows`, await until(async () => (await img.count()) === 1));
    const src = await img.getAttribute('src').catch(() => null);
    check(`${label}: the ${n} thumbnail src is a blob: URL`, !!src && src.startsWith('blob:'), String(src));
    urls.push(src);
  }
  for (const u of urls) check(`${label}: ${u} is not revoked while listed`, !!u && !(await wasRevoked(u)));
  return { dz, urls };
}

try {
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the revoke spy is installed', await p.evaluate(() => Array.isArray(window.__revoked)));
  const mid = await newMission(p, base, 'attach-dialog-revoke');
  check('a mission of our own is created', !!mid, String(mid));
  await p.goto(base + `/missions/${mid}?tab=overview`, { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the mission opens', await until(async () => (await p.locator('[data-journey="mission-ready"]').count()) > 0, 20000));
  check('test hook is available on the mission', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));

  // ------------------------------------------------------------ (a) Cancel
  const a = await openAndDrop(mid, ['cancel-one.png', 'cancel-two.png'], 'Cancel');
  await a.dz.getByRole('button', { name: 'Cancel', exact: true }).click();
  check('Cancel: the dialog closes', await until(async () => (await p.locator('[data-dialog="DL-09"]').count()) === 0));
  for (const u of a.urls) check(`Cancel: ${u} is revoked`, !!u && await until(() => wasRevoked(u), 5000), (await revoked()).join(', '));

  // ------------------------------------------------------------ (b) attach successfully
  const s = await openAndDrop(mid, ['attach-one.png', 'attach-two.png'], 'Attach');
  const btn = s.dz.getByRole('button', { name: 'Attach', exact: true });
  check('Attach: the Attach button is enabled', await until(async () => btn.isEnabled()));
  await btn.click();
  check('Attach: the dialog closes after attaching', await until(async () => (await p.locator('[data-dialog="DL-09"]').count()) === 0, 20000));
  const names = await until(async () => {
    const r = await (await p.request.get(base + `/api/v1/missions/${mid}`)).json();
    const files = (r.mission?.content?.files ?? []).map((f) => f.name);
    return files.includes('attach-one.png') && files.includes('attach-two.png');
  }, 10000);
  check('Attach: both files are on the mission', names);
  for (const u of s.urls) check(`Attach: ${u} is revoked`, !!u && await until(() => wasRevoked(u), 5000), (await revoked()).join(', '));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
