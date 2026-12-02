// api mode: two overlapping refreshes of the approvals list (and of the notifications list) answer out of order.
// The first GET /approvals is held; a second one, where the approval is already decided, answers first. Once the held
// (older) answer arrives it must be dropped: the approval stays decided in the Notifications > Resolved "Decisions" panel.
// The same for GET /notifications: the newer list (with the script's notice) stays after the older empty list arrives.
// Both lists are mocked for the script's own mission (_mission.mjs); the refreshes are started through the test hook.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-approvals-refresh-order.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle, calm } from './_session.mjs';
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

/**
 * Serves GET requests matching `re` once armed: the first is held until release(), every later one answers at once.
 * old / fresh are the JSON bodies of the held (older) and the later (newer) answers.
 */
async function outOfOrder(re, old, fresh) {
  const s = { armed: false, calls: 0, oldServed: false, release: () => {} };
  const held = new Promise((r) => { s.release = r; });
  await p.route(re, async (route) => {
    if (route.request().method() !== 'GET' || !s.armed) return route.continue();
    const n = ++s.calls;
    if (n === 1) { await held; await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(old) }); s.oldServed = true; return; }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) });
  });
  return s;
}

try {
  const id = await newMission(p, base, 'refresh-order');
  check('a mission of our own exists', !!id, String(id));

  /* ---------------------------------------------------------------- approvals */
  const title = 'Refresh order check approval';
  const appr = { id: 'AP-refresh-order', missionId: id, agentId: 'agent-refresh-order', title, detail: 'Mocked for the refresh-order check.', risk: 'low', kind: 'question', expiresMin: 30, agoMin: 1, digest: 'd-refresh-order', canDecide: false };
  const APPROVALS = /\/api\/v1\/approvals(\?.*)?$/;
  const a = await outOfOrder(APPROVALS,
    { approvals: [{ ...appr, status: 'pending', state: 'pending', decidedByName: null }] },
    { approvals: [{ ...appr, status: 'approved', state: 'approved', decidedByName: 'Luca' }] });

  await p.goto(base + '/notifications?tab=resolved', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the test hook offers refreshApprovals and refreshNotices', await until(() => p.evaluate(() => typeof window.__axion?.refreshApprovals === 'function' && typeof window.__axion?.refreshNotices === 'function'), 10000));
  const decided = p.locator('.nt-appr', { hasText: title });

  a.armed = true;
  await p.evaluate(() => { window.__firstApprovals = window.__axion.refreshApprovals().catch(() => undefined); });
  check('Approvals: the first refresh is held', await until(async () => a.calls >= 1, 5000, 25), `calls ${a.calls}`);
  await p.evaluate(() => window.__axion.refreshApprovals());
  check('Approvals: the newer refresh answered while the older one is held', a.calls >= 2 && !a.oldServed, `calls ${a.calls}`);
  check('Approvals: the Decisions panel shows the approval as approved', await until(async () => (await decided.count()) === 1 && /approved by Luca/.test((await decided.textContent()) ?? ''), 10000));

  a.release();
  check('Approvals: the held (older) answer was served', await until(async () => a.oldServed, 5000, 25));
  await p.evaluate(() => window.__firstApprovals);
  await calm(p); // any exit animation has finished, so the panel shows what the store holds
  const state = await p.evaluate((x) => { const s = window.__axion.data.getState(); return { status: s.approvals.find((y) => y.id === x)?.status, decision: s.approvalDecisions[x] }; }, appr.id);
  check('Approvals: after the older answer the store still holds the approval as approved', state.status === 'approved' && state.decision === 'approved', JSON.stringify(state));
  check('Approvals: after the older answer the Decisions panel still shows it as approved', (await decided.count()) === 1 && /approved by Luca/.test((await decided.textContent()) ?? ''));
  a.armed = false;
  await p.unroute(APPROVALS).catch(() => {});

  /* ------------------------------------------------------------ notifications */
  const ntTitle = 'Refresh order check notice';
  const notice = { id: 'N-refresh-order', severity: 'info', category: 'mission', title: ntTitle, body: 'Mocked for the refresh-order check.', agoMin: 1, missionId: id };
  const NOTICES = /\/api\/v1\/notifications(\?.*)?$/;
  const n = await outOfOrder(NOTICES, { notifications: [], read: [] }, { notifications: [notice], read: [] });

  await p.goto(base + '/notifications', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await until(() => p.evaluate(() => typeof window.__axion?.refreshNotices === 'function'), 10000);
  const row = p.locator('.nt-row', { hasText: ntTitle });

  n.armed = true;
  await p.evaluate(() => { window.__firstNotices = window.__axion.refreshNotices().catch(() => undefined); });
  check('Notifications: the first refresh is held', await until(async () => n.calls >= 1, 5000, 25), `calls ${n.calls}`);
  await p.evaluate(() => window.__axion.refreshNotices());
  check('Notifications: the newer refresh answered while the older one is held', n.calls >= 2 && !n.oldServed, `calls ${n.calls}`);
  check('Notifications: the inbox shows the newer notice', await until(async () => (await row.count()) === 1, 10000));

  n.release();
  check('Notifications: the held (older) answer was served', await until(async () => n.oldServed, 5000, 25));
  await p.evaluate(() => window.__firstNotices);
  await calm(p);
  const has = await p.evaluate((x) => window.__axion.data.getState().serverNotices.some((y) => y.id === x), notice.id);
  check('Notifications: after the older answer the store still holds the newer notice', has);
  check('Notifications: after the older answer the inbox still shows the newer notice', (await row.count()) === 1);
  n.armed = false;
  await p.unroute(NOTICES).catch(() => {});

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
