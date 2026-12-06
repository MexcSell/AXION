// api mode: the Notifications Pending and Resolved tabs, when a live re-read of GET /notifications fails.
// The stale alert [data-notices-stale] with its Retry shows, and the "All caught up" / "Nothing archived yet" empty states
// are hidden, so the page does not say "nothing" while it also says the list may be out of date. After a Retry that
// succeeds the alert is gone and the empty state shows again. The failure holds until just before the Retry click (StrictMode safe).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-notices-pending-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle, calm } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

// only non-actionable info notices: nothing is pending and nothing is archived
const notice = (id, title) => ({ id, severity: 'info', category: 'system', title, body: `Pending stale check notice (${id}).`, agoMin: 1, actionable: false, createdAt: Date.now() });
const DATA = { notifications: [notice('nps-a', 'Pending stale notice A'), notice('nps-b', 'Pending stale notice B')], read: [] };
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

  for (const [slug, emptyText] of [['pending', 'All caught up'], ['resolved', 'Nothing archived yet']]) {
    failing = false;
    await p.goto(base + '/notifications?tab=' + slug, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const alert = p.locator('[role="alert"][data-notices-stale]');
    const empty = p.getByText(emptyText, { exact: true });
    check(`${slug}: notices were read`, await until(async () => through >= 1, 20000), `through ${through}`);
    check(`${slug}: test hooks present`, await until(() => p.evaluate(() => typeof window.__axion?.liveEvent === 'function'), 10000));
    check(`${slug}: "${emptyText}" shows before any failure`, await until(async () => empty.isVisible(), 15000));
    check(`${slug}: no stale alert after a good load`, (await alert.count()) === 0);

    failing = true;
    const failedBefore = failed;
    const handed = await p.evaluate((id) => window.__axion.liveEvent('notification.created', { type: 'notification.created', subject: { kind: 'notification', id }, payload: { id } }), `nps-${slug}`);
    check(`${slug}: the notification event reached the sync`, handed === true, String(handed));
    check(`${slug}: the re-read was answered with the mocked failure`, await until(async () => failed > failedBefore, 10000), `failed ${failed}`);
    check(`${slug}: the stale alert is visible`, await until(async () => (await alert.count()) === 1 && (await alert.isVisible()), 10000));
    await calm(p);
    check(`${slug}: "${emptyText}" is absent beside the stale alert`, (await empty.count()) === 0);
    const retry = alert.getByRole('button', { name: 'Retry' });
    check(`${slug}: the alert holds a Retry button`, (await retry.count()) === 1);

    const before = through;
    failing = false;
    if (await retry.count()) {
      await retry.click();
      check(`${slug}: the Retry click sends the read`, await until(async () => through > before, 5000, 25), `through ${through}`);
      check(`${slug}: after Retry the alert is gone`, await until(async () => (await alert.count()) === 0, 10000));
      check(`${slug}: after Retry "${emptyText}" shows again`, await until(async () => empty.isVisible(), 10000));
    }
  }
  await p.unroute(NOTICES).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
