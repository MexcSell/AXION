// api mode: the Attach dialog (DL-09, missions.tsx AttachDialog) success toast uses singular/plural wording:
// attaching one file shows 'Added 1 file to <id>', attaching two shows 'Added 2 files to <id>'. Neither says '(s)'.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-attach-toast-plural.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function openMission(mid) {
  await p.goto(base + `/missions/${mid}?tab=overview`, { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the mission opens', await until(async () => (await p.locator('[data-journey="mission-ready"]').count()) > 0, 20000));
  check('test hook is available on the mission', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
}

/** Opens DL-09, drops the named images, clicks Attach; returns the success toast title seen. */
async function attach(mid, names, label) {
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
  for (const n of names) check(`${label}: ${n} is listed`, await until(async () => (await dz.locator('.thumb', { hasText: n }).count()) === 1));
  const btn = dz.getByRole('button', { name: 'Attach', exact: true });
  check(`${label}: the Attach button is enabled`, await until(async () => btn.isEnabled()));
  await btn.click();
  let title = '';
  const toast = p.locator('.toast', { hasText: `to ${mid}` });
  await until(async () => {
    if ((await toast.count()) === 0) return false;
    title = (await toast.last().locator('div[style*="font-weight"]').first().textContent()) ?? '';
    return title.startsWith('Added');
  }, 20000, 100);
  check(`${label}: the dialog closes`, await until(async () => (await p.locator('[data-dialog="DL-09"]').count()) === 0, 20000));
  check(`${label}: the files are on the mission`, await until(async () => {
    const r = await (await p.request.get(base + `/api/v1/missions/${mid}`)).json();
    const files = (r.mission?.content?.files ?? []).map((f) => f.name);
    return names.every((n) => files.includes(n));
  }, 10000));
  return title.trim();
}

try {
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' }); await settle(p);
  const mid = await newMission(p, base, 'attach-toast-plural');
  check('a mission of our own is created', !!mid, String(mid));

  await openMission(mid);
  const one = await attach(mid, ['plural-one.png'], 'One file');
  check(`One file: the toast title is 'Added 1 file to ${mid}'`, one === `Added 1 file to ${mid}`, JSON.stringify(one));
  check('One file: the toast title has no "(s)"', !!one && !one.includes('(s)'), JSON.stringify(one));

  await openMission(mid); // fresh mission data (row version) before the second attach
  const two = await attach(mid, ['plural-two-a.png', 'plural-two-b.png'], 'Two files');
  check(`Two files: the toast title is 'Added 2 files to ${mid}'`, two === `Added 2 files to ${mid}`, JSON.stringify(two));
  check('Two files: the toast title has no "(s)"', !!two && !two.includes('(s)'), JSON.stringify(two));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
