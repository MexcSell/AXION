// api mode: the Missions list's empty state. A search that matches nothing shows the "No missions match" empty state,
// and its 'Add Mission' button has aria-describedby pointing at the empty state's body text.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-missions-empty-add-describedby.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const list = p.locator('aside.mw-list');
  await list.getByLabel('Search missions').fill('zz-no-mission-matches-this-7d2q');
  const empty = list.locator('.mission-list .empty');
  check('List: a search with no match shows the empty state', await until(async () => (await empty.locator('h4', { hasText: 'No missions match' }).count()) === 1, 15000));
  const add = empty.getByRole('button', { name: 'Add Mission', exact: true });
  check('List: the empty state offers one Add Mission button', (await add.count()) === 1, String(await add.count()));
  const ref = await add.getAttribute('aria-describedby').catch(() => null);
  check('List: the Add Mission button has aria-describedby', typeof ref === 'string' && ref.length > 0, String(ref));
  const target = ref ? empty.locator(`[id="${ref}"]`) : null;
  check('List: aria-describedby points at one element inside the empty state', target !== null && (await target.count()) === 1, ref ? String(await target.count()) : 'no id');
  const text = target ? (await target.innerText().catch(() => '')).trim() : '';
  check('List: the described-by element is the empty state body text', text === 'Write what you want done and attach files. The General Manager staffs it.', text);
  const body = (await empty.locator('p').first().innerText().catch(() => '')).trim();
  check('List: the described-by text is the body paragraph', body === text, body);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
