// Settings › Users › All users (web/src/features/settings/UsersSettings.tsx): a user row's subtitle uses the singular for
// exactly one owned mission: "… · 0 missions", "… · 1 mission", "… · 2 missions"; no row ever reads "1 missions".
// Demo data only, the way the demo-* scripts do it: the app is signed in through _session.mjs, then three sample users
// (owning 0, 1 and 2 missions, copied from the built-in mission fixtures) are put into the browser's stores. Nothing is
// created or saved on the server, so the script leaves no data behind. Only Luca (an administrator) signs in.
// Run: ./scripts/api-e2e.sh settings-users-mission-plural.mjs  (the base URL comes from _base.mjs)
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
  { id: 'plural-user-0', name: 'Plural Zero', n: 0, want: '0 missions' },
  { id: 'plural-user-1', name: 'Plural One', n: 1, want: '1 mission' },
  { id: 'plural-user-2', name: 'Plural Two', n: 2, want: '2 missions' },
];

/** Puts the sample users and their missions into the browser stores (idempotent; a store refresh may drop them). */
const seed = () => p.evaluate(async (cases) => {
  const useData = window.__axion?.data;
  if (!useData) return 'the test hook (window.__axion) is not ready';
  const { useAuth } = await import('/src/store/auth.ts');
  const { MISSIONS } = await import('/src/data/missions.ts');
  const tpl = MISSIONS?.[0];
  const accounts = useAuth.getState().accounts;
  const me = accounts[0];
  if (!me || !tpl) return 'no account or fixture mission to copy';
  const real = accounts.filter((a) => !a.id.startsWith('plural-user-'));
  const fake = cases.map((c) => ({ ...me, id: c.id, name: c.name, role: 'member', status: 'approved', devices: [], createdAt: Date.now() }));
  useAuth.setState({ accounts: [...real, ...fake] });
  const missions = useData.getState().missions.filter((m) => !String(m.id).startsWith('plural-mission-'));
  const extra = [];
  cases.forEach((c) => { for (let k = 0; k < c.n; k++) extra.push({ ...tpl, id: `plural-mission-${c.id}-${k}`, title: `${c.name} mission ${k + 1}`, ownerId: c.id, shared: false, demo: false }); });
  useData.setState({ missions: [...missions, ...extra] });
  return 'ok';
}, CASES).catch((e) => String(e));

try {
  await p.goto(base + '/settings?tab=users', { waitUntil: navWait() });
  await settle(p);
  check('the Settings page is ready', await until(async () => (await p.locator('[data-journey="settings-ready"]').count()) > 0, 15000));
  check('the test hook is ready', await until(async () => p.evaluate(() => !!window.__axion?.data), 15000));
  const panel = p.locator('.us-admin');
  check('the All users panel shows for the administrator', await until(async () => (await panel.count()) > 0, 15000));

  let seeded = '';
  const rowOf = (c) => p.locator('.us-user').filter({ has: p.locator('b', { hasText: new RegExp(`^${c.name}$`) }) });
  const subOf = async (c) => {
    const sub = rowOf(c).locator('div.grow > div.dim');
    return (await sub.count()) === 1 ? ((await sub.innerText()) ?? '').replace(/\s+/g, ' ').trim() : `(${await sub.count()} subtitles)`;
  };
  const shown = () => until(async () => {
    for (const c of CASES) if (!(await subOf(c)).endsWith(` · ${c.want}`)) { seeded = await seed(); return false; }
    return true;
  }, 15000, 300);
  seeded = await seed();
  check('the sample users and missions are in the browser stores', seeded === 'ok', seeded);
  const ok = await shown();
  check('the three sample user rows show their mission counts', ok);
  for (const c of CASES) {
    const text = await subOf(c);
    check(`${c.name} (owns ${c.n}) reads "${c.want}"`, text.endsWith(` · ${c.want}`), JSON.stringify(text));
  }
  const one = await subOf(CASES[1]);
  check('the one-mission user does not read "1 missions"', !/\b1 missions\b/.test(one), JSON.stringify(one));
  const all = ((await panel.first().innerText().catch(() => '')) ?? '').replace(/\s+/g, ' ');
  check('no row in All users reads "1 missions"', !/(^|[^\d.,])1 missions\b/.test(all), all.slice(0, 200));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
