// Settings › Users › All users (web/src/features/settings/UsersSettings.tsx): a user row's subtitle uses the singular for
// exactly one registered device: "1/1 device · …", "2/2 devices · …"; no row with one device ever reads "1/1 devices".
// Demo data only, the way settings-users-mission-plural.mjs does it: the app is signed in through _session.mjs, then two
// sample users (one with one approved device, one with two) are put into the browser's auth store. Nothing is created or
// saved on the server, so the script leaves no data behind. Only Luca (an administrator) signs in.
// Run: ./scripts/api-e2e.sh settings-users-device-plural.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle, navWait } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const CASES = [
  { id: 'devplural-user-1', name: 'Device One', n: 1, want: '1/1 device ·' },
  { id: 'devplural-user-2', name: 'Device Two', n: 2, want: '2/2 devices ·' },
];

/** Puts the sample users into the auth store (idempotent; a store refresh may drop them). */
const seed = () => p.evaluate(async (cases) => {
  const { useAuth } = await import('/src/store/auth.ts');
  const accounts = useAuth.getState().accounts;
  const me = accounts[0];
  if (!me) return 'no account to copy';
  const real = accounts.filter((a) => !a.id.startsWith('devplural-user-'));
  const now = Date.now();
  const fake = cases.map((c) => ({
    ...me, id: c.id, name: c.name, role: 'member', status: 'approved', createdAt: now,
    devices: Array.from({ length: c.n }, (_, k) => ({ id: `${c.id}-dev-${k}`, name: `${c.name} laptop ${k + 1}`, kind: 'laptop', browser: 'Chrome', status: 'approved', addedAt: now, lastSeenAt: now })),
  }));
  useAuth.setState({ accounts: [...real, ...fake] });
  return 'ok';
}, CASES).catch((e) => String(e));

try {
  await p.goto(base + '/settings?tab=users', { waitUntil: navWait() });
  await settle(p);
  check('the Settings page is ready', await until(async () => (await p.locator('[data-journey="settings-ready"]').count()) > 0, 15000));
  const panel = p.locator('.us-admin');
  check('the All users panel shows for the administrator', await until(async () => (await panel.count()) > 0, 15000));

  let seeded = '';
  const rowOf = (c) => p.locator('.us-user').filter({ has: p.locator('b', { hasText: new RegExp(`^${c.name}$`) }) });
  const subOf = async (c) => {
    const sub = rowOf(c).locator('div.grow > div.dim');
    return (await sub.count()) === 1 ? ((await sub.innerText()) ?? '').replace(/\s+/g, ' ').trim() : `(${await sub.count()} subtitles)`;
  };
  seeded = await seed();
  check('the sample users are in the browser store', seeded === 'ok', seeded);
  const ok = await until(async () => {
    for (const c of CASES) if (!(await subOf(c)).startsWith(c.want)) { seeded = await seed(); return false; }
    return true;
  }, 15000, 300);
  check('the two sample user rows show their device counts', ok);

  const one = await subOf(CASES[0]);
  check('the one-device user reads "1/1 device ·"', one.includes('1/1 device ·'), JSON.stringify(one));
  check('the one-device user row does not contain "devices"', !one.includes('devices'), JSON.stringify(one));
  const two = await subOf(CASES[1]);
  check('the two-device user reads "2/2 devices"', two.includes('2/2 devices'), JSON.stringify(two));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
