// api mode: the Notifications Inbox with a filter that has no notices, when a live re-read of GET /notifications fails.
// The stale alert [data-notices-stale] with its Retry is then the only thing shown: the "Nothing here" empty state is hidden,
// so the page does not say "nothing here" while it also says the list may be out of date. After a Retry that succeeds
// the alert is gone and "Nothing here" shows again. The failure holds until just before the Retry click (StrictMode safe).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-notifications-inbox-empty-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle, calm } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

// only system notices: the Mission filter has nothing to show
const notice = (id, title) => ({ id, severity: 'info', category: 'system', title, body: `Empty stale check notice (${id}).`, agoMin: 1, actionable: false, createdAt: Date.now() });
const DATA = { notifications: [notice('nes-a', 'Empty stale notice A'), notice('nes-b', 'Empty stale notice B')], read: [] };
const NOTICES = /\/api\/v1\/notifications(\?.*)?$/;

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /notifications answers DATA, but 500 while failing is set (until just before the Retry click)
  let failing = false, failed = 0, through = 0;
  await p.route(NOTICES, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DATA) }).catch(() => {});
  });

  await p.goto(base + '/notifications', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const list = p.locator('.nt-list');
  const alert = p.locator('[role="alert"][data-notices-stale]');
  const empty = list.getByText('Nothing here', { exact: true });
  const titles = () => list.locator('.nt-row .nt-body b').allInnerTexts();
  check('the Inbox shows the notices', await until(async () => (await titles()).includes('Empty stale notice A'), 20000), JSON.stringify(await titles().catch(() => [])));
  check('test hooks present', await until(() => p.evaluate(() => typeof window.__axion?.liveEvent === 'function'), 10000));

  // choose the Mission filter: it has no notices
  const tile = p.locator('.nt-tile', { hasText: 'Mission Updates' });
  await tile.click();
  check('the Mission filter is on', await until(async () => (await tile.getAttribute('aria-pressed')) === 'true', 5000));
  check('the filtered list is empty', await until(async () => (await titles()).length === 0, 5000), JSON.stringify(await titles()));
  check('"Nothing here" shows before any failure', await until(async () => empty.isVisible(), 10000));
  check('no stale alert after a good load', (await alert.count()) === 0);

  failing = true;
  const handed = await p.evaluate(() => window.__axion.liveEvent('notification.created', { type: 'notification.created', subject: { kind: 'notification', id: 'nes-c' }, payload: { id: 'nes-c' } }));
  check('the notification event reached the sync', handed === true, String(handed));
  check('the re-read was answered with the mocked failure', await until(async () => failed >= 1, 10000), `failed ${failed}`);
  check('the stale alert is visible', await until(async () => (await alert.count()) === 1 && (await alert.isVisible()), 10000));
  await calm(p);
  check('"Nothing here" is absent beside the stale alert', (await empty.count()) === 0 && (await p.getByText('No notifications match this filter.').count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);

  const before = through;
  failing = false;
  if (await retry.count()) {
    await retry.click();
    check('the Retry click sends the read', await until(async () => through > before, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
    check('after Retry "Nothing here" shows again', await until(async () => empty.isVisible(), 10000));
  }
  await p.unroute(NOTICES).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
