// api mode: the Notifications Inbox when a live re-read of GET /notifications fails after the notices are on screen.
// The sync's refreshNotices records noticesError, so the Inbox keeps the earlier rows and shows a role=alert
// [data-notices-stale] "Notifications not re-read; the list shown may be out of date" with a Retry button.
// The re-read is triggered the way the stream does it: a notification.created event handed to the running sync
// (window.__axion.liveEvent). A snapshot (as on a reconnect) re-reading at the same time and failing too must not hide
// the alert. The failure holds until just before the Retry click; after Retry the alert is gone and the new notice shows.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-notifications-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle, calm } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

const notice = (id, title) => ({ id, severity: 'info', category: 'system', title, body: `Stale check notice (${id}).`, agoMin: 1, actionable: false, createdAt: Date.now() });
const FIRST = { notifications: [notice('nst-a', 'Stale check notice A'), notice('nst-b', 'Stale check notice B')], read: [] };
const NEW_TITLE = 'Stale check notice C (new)';
const SECOND = { notifications: [notice('nst-c', NEW_TITLE), ...FIRST.notifications], read: [] };
const NOTICES = /\/api\/v1\/notifications(\?.*)?$/;

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /notifications answers FIRST, then 500 while failing is set (until just before Retry), then SECOND
  let phase = 'first', failed = 0, through = 0;
  await p.route(NOTICES, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    if (phase === 'second') through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(phase === 'first' ? FIRST : SECOND) }).catch(() => {});
  });

  await p.goto(base + '/notifications', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const list = p.locator('.nt-list');
  const alert = p.locator('[role="alert"][data-notices-stale]');
  const titles = () => list.locator('.nt-row .nt-body b').allInnerTexts();
  const has = async (t) => (await titles()).includes(t);
  check('the Inbox shows the first notices', await until(async () => (await has('Stale check notice A')) && (await has('Stale check notice B')), 20000), JSON.stringify(await titles().catch(() => [])));
  check('no stale alert after a good load', (await alert.count()) === 0);
  check('test hooks present', await until(() => p.evaluate(() => typeof window.__axion?.liveEvent === 'function' && typeof window.__axion?.loadSnapshot === 'function'), 10000));

  phase = 'fail';
  const handed = await p.evaluate(() => window.__axion.liveEvent('notification.created', { type: 'notification.created', subject: { kind: 'notification', id: 'nst-c' }, payload: { id: 'nst-c' } }));
  check('the notification event reached the sync', handed === true, String(handed));
  check('the re-read was answered with the mocked failure', await until(async () => failed >= 1, 10000), `failed ${failed}`);
  // a snapshot (as on a reconnect) re-reads the notices too and fails as well: the alert must still show
  await p.evaluate(() => { void window.__axion.loadSnapshot().catch(() => undefined); });
  check('the snapshot read failed too', await until(async () => failed >= 2, 10000), `failed ${failed}`);

  check('a role=alert stale line appears', await until(async () => (await alert.count()) === 1, 10000));
  await calm(p);
  const text = (await alert.count()) ? (await alert.innerText()).replace(/\s+/g, ' ') : '';
  check('the alert says the list may be out of date', /Notifications not re-read; the list shown may be out of date/.test(text), text.slice(0, 160));
  check('the earlier notices are kept', (await has('Stale check notice A')) && (await has('Stale check notice B')) && !(await has(NEW_TITLE)), JSON.stringify(await titles()));
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('no successful read before the Retry click', through === 0, `through ${through}`);

  phase = 'second';
  if (await retry.count()) {
    await retry.click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
    check('after Retry the new notice appears', await until(async () => has(NEW_TITLE), 10000), JSON.stringify(await titles()));
  }
  await p.unroute(NOTICES).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
