// api mode: the Missions list's empty state. A search that matches nothing shows the "No missions match" empty state,
// and its decorative icon is aria-hidden so screen readers skip it.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-missions-empty-icon-hidden.mjs"  (the base URL comes from _base.mjs)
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
  await list.getByLabel('Search missions').fill('zz-no-mission-matches-this-4k9w');
  const empty = list.locator('.mission-list .empty');
  check('List: a search with no match shows the empty state', await until(async () => (await empty.locator('h4', { hasText: 'No missions match' }).count()) === 1, 15000));
  const icon = empty.locator('.empty-icon');
  check('List: the empty state has one icon', (await icon.count()) === 1, String(await icon.count()));
  const hidden = await icon.getAttribute('aria-hidden').catch(() => null);
  check('List: the empty state icon is aria-hidden="true"', hidden === 'true', String(hidden));
  check('List: the empty state title is still exposed to screen readers', (await empty.getByRole('heading', { name: 'No missions match' }).count()) === 1);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
