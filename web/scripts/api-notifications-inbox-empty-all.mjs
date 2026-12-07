// api mode: the Notifications Inbox empty states.
// With zero notices (filter All) the Inbox says "No notifications yet" and offers no "Show all" button, since it would do nothing.
// With notices, a filter that matches none says "Nothing here" with "Show all"; clicking it brings the list back to All with the rows.
// GET /notifications is mocked (no failure is mocked, so StrictMode double effects are harmless).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-notifications-inbox-empty-all.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

// only system notices: the Mission filter has nothing to show
const notice = (id, title) => ({ id, severity: 'info', category: 'system', title, body: `Empty-all check notice (${id}).`, agoMin: 1, actionable: false, createdAt: Date.now() });
const EMPTY = { notifications: [], read: [] };
const FULL = { notifications: [notice('nea-a', 'Empty all notice A'), notice('nea-b', 'Empty all notice B')], read: [] };
const NOTICES = /\/api\/v1\/notifications(\?.*)?$/;

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  let data = EMPTY;
  await p.route(NOTICES, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }).catch(() => {});
  });

  const list = p.locator('.nt-list');
  const titles = () => list.locator('.nt-row .nt-body b').allInnerTexts();
  const yet = list.getByText('No notifications yet', { exact: true });
  const nothing = list.getByText('Nothing here', { exact: true });
  const showAll = list.getByRole('button', { name: 'Show all' });
  const allTab = p.getByRole('tablist', { name: 'Filter notifications' }).locator('[data-tab="all"]');

  // 1. zero notices
  await p.goto(base + '/notifications', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('zero notices: "No notifications yet" shows', await until(async () => yet.isVisible(), 20000));
  check('zero notices: the All filter is selected', (await allTab.getAttribute('aria-selected')) === 'true');
  check('zero notices: no "Show all" button', (await showAll.count()) === 0);
  check('zero notices: no "Nothing here"', (await nothing.count()) === 0 && (await p.getByText('No notifications match this filter.').count()) === 0);
  check('zero notices: no rows', (await titles()).length === 0, JSON.stringify(await titles()));

  // 2. with notices, a filter that matches none
  data = FULL;
  await p.goto(base + '/notifications', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('with notices: the Inbox shows the rows', await until(async () => (await titles()).length === 2, 20000), JSON.stringify(await titles().catch(() => [])));
  check('with notices: no "No notifications yet"', (await yet.count()) === 0);
  const tile = p.locator('.nt-tile', { hasText: 'Mission Updates' });
  await tile.click();
  check('the Mission filter is on', await until(async () => (await tile.getAttribute('aria-pressed')) === 'true', 5000));
  check('the filtered list is empty', await until(async () => (await titles()).length === 0, 5000), JSON.stringify(await titles()));
  check('"Nothing here" shows', await until(async () => nothing.isVisible(), 10000));
  check('"Show all" is offered', await until(async () => (await showAll.count()) === 1 && (await showAll.isVisible()), 5000));
  check('no "No notifications yet" under a filter', (await yet.count()) === 0);

  if (await showAll.count()) {
    await showAll.click();
    check('after Show all the All filter is selected', await until(async () => (await allTab.getAttribute('aria-selected')) === 'true', 5000));
    check('after Show all the rows are back', await until(async () => (await titles()).length === 2, 10000), JSON.stringify(await titles()));
    check('after Show all the Mission tile is off', (await tile.getAttribute('aria-pressed')) === 'false');
    check('after Show all no empty state', (await nothing.count()) === 0 && (await yet.count()) === 0);
  }
  await p.unroute(NOTICES).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
