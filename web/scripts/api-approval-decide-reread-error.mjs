// api mode: deciding an approval fails (POST /approvals/:id/decision answers 409) and the follow-up re-read of the
// approval list fails too (GET /approvals answers 500). The error toast must say the approval or mission shown may be
// out of date and offer Retry; until then the store keeps the old (pending) approval. Then GET is let through, Retry is
// clicked, the toast is gone and the store holds the approval as the server has it (approved).
// The approval list is mocked for the script's own mission (_mission.mjs); the decision is started through the test hook.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-approval-decide-reread-error.mjs"  (the base URL comes from _base.mjs)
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

const APPROVALS = /\/api\/v1\/approvals(\?.*)?$/;
const DECISION = /\/api\/v1\/approvals\/[^/]+\/decision(\?.*)?$/;
try {
  const id = await newMission(p, base, 'decide-reread');
  check('a mission of our own exists', !!id, String(id));

  const appr = { id: 'AP-decide-reread', missionId: id, agentId: 'agent-decide-reread', title: 'Decide re-read check approval', detail: 'Mocked for the decide re-read check.', risk: 'low', kind: 'question', expiresMin: 30, agoMin: 1, digest: 'd-decide-reread', canDecide: true };
  // the "server" state of the approval; GET /approvals answers 500 while `failGet` is set (held until just before the Retry click)
  let serverStatus = 'pending', failGet = false, failedGets = 0, passedGets = 0, decisions = 0;
  const list = () => ({ approvals: [{ ...appr, status: serverStatus, state: serverStatus, decidedByName: serverStatus === 'pending' ? null : 'Mara', canDecide: serverStatus === 'pending' }] });
  await p.route(APPROVALS, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failGet) { failedGets++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    passedGets++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(list()) });
  });
  await p.route(DECISION, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    decisions++;
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'DIGEST_MISMATCH', message: 'mocked conflict' }) });
  });

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  check('the test hook offers the data store', await until(() => p.evaluate(() => typeof window.__axion?.data?.getState === 'function' && typeof window.__axion?.refreshApprovals === 'function'), 10000));
  await p.evaluate(() => window.__axion.refreshApprovals());
  const stored = () => p.evaluate((x) => { const s = window.__axion.data.getState(); return { status: s.approvals.find((y) => y.id === x)?.status, decision: s.approvalDecisions[x] ?? null }; }, appr.id);
  check('the store holds the pending approval', await until(async () => (await stored()).status === 'pending', 8000), JSON.stringify(await stored()));

  // someone else decides it on the server meanwhile, so our decision conflicts and the re-read fails
  serverStatus = 'approved';
  failGet = true;
  const ret = await p.evaluate((x) => window.__axion.data.getState().decideApproval(x, 'denied', ''), appr.id);
  check('the decision reports failure', ret === false, String(ret));
  check('the mocked decision conflict was served', decisions > 0, String(decisions));
  check('the mocked re-read failure was served', failedGets > 0, String(failedGets));

  const toastEl = p.locator('.toast', { hasText: 'may be out of date' });
  check('a toast says the approval or mission may be out of date', await until(async () => (await toastEl.count()) === 1, 5000));
  check('the toast keeps the decision error', (await toastEl.count()) === 1 && /mocked conflict/.test(await toastEl.innerText()));
  const retry = toastEl.getByRole('button', { name: 'Retry' });
  check('the toast offers Retry', (await retry.count()) === 1);
  const before = await stored();
  check('before Retry the store still holds the old (pending) approval', before.status === 'pending', JSON.stringify(before));

  failGet = false;
  const passedBefore = passedGets;
  if ((await retry.count()) === 1) await retry.click();
  check('Retry re-reads the approvals', await until(async () => passedGets > passedBefore, 4000, 50), String(passedGets));
  check('after Retry the toast is gone', await until(async () => (await toastEl.count()) === 0, 4000));
  check('after Retry the store matches the server (approved)', await until(async () => { const s = await stored(); return s.status === 'approved' && s.decision === 'approved'; }, 8000), JSON.stringify(await stored()));
  check('no new "may be out of date" toast after Retry', await until(async () => (await toastEl.count()) === 0, 1500) && (await p.waitForTimeout(600), (await toastEl.count()) === 0));

  await p.unroute(APPROVALS).catch(() => {});
  await p.unroute(DECISION).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
