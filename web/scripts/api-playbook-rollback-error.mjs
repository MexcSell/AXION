// api mode: the playbook roll back dialog (DL-94) when its playbook read or its diff read fails. The playbook GET of
// coder-01 is answered with a two-version history; while a flag is set it answers 500 instead (StrictMode runs effects twice,
// so the failure holds until the Retry click). First the playbook GET fails: the dialog shows a role=alert with Retry and
// Roll back stays disabled. Then the playbook read succeeds but every diff GET fails: a second role=alert with Retry, and Roll
// back stays disabled ("Changes not loaded") even with a reason typed. The flag is cleared just before the Retry click: the
// diff renders and Roll back is enabled once a reason is typed. Nothing is rolled back (the history is mocked).
// Only one person signs in (Luca, through _session.mjs).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-playbook-rollback-error.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const KEPT = 'Keep pull requests under 300 changed lines.';
const GONE = 'Run the linter locally before pushing.';
const now = new Date().toISOString();
const item = (lessonId, text, v) => ({ lessonId, text, sources: [{ kind: 'note', id: 'pb-rollback-error', verified: false }], trust: 'reviewed', addedInVersion: v, reviewBy: null, needsReReview: false,
  contradiction: false, contradicts: [], overrideNote: null, originChannel: 'human_entry', originClass: 'human' });
const row = (version, items) => ({ version, kind: 'lesson', items, createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, lessonId: null });
const PLAYBOOK = {
  playbook: { agentId: 'coder-01', agentName: 'Coder-01', role: 'coder', version: 2, items: [item('LC-PBRE-1', KEPT, 1), item('LC-PBRE-2', GONE, 2)], kind: 'lesson', createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, activeCap: 25 },
  versions: [row(2, 2), row(1, 1)],
};
const DIFF_BODY = { diff: { from: 2, to: 1, added: [], removed: [item('LC-PBRE-2', GONE, 2)], kept: 1 } };
const fail500 = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) });

try {
  let pbFailing = false, diffFailing = false, pbServed = 0, diffServed = 0, diffGets = 0;
  await p.route(/\/api\/v1\/agents\/coder-01\/playbook(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (pbFailing) { pbServed++; return fail500(route); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLAYBOOK) });
  });
  await p.route(/\/api\/v1\/agents\/[^/]+\/playbook\/diff(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    diffGets++;
    if (diffFailing) { diffServed++; return fail500(route); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DIFF_BODY) });
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  check('Development: the Playbooks panel is ready', await until(async () => (await panel.getAttribute('data-dev-playbooks')) === 'ready', 15000));
  await panel.getByRole('radio', { name: /History/ }).click();
  const v1 = panel.locator('[data-playbook-version="1"]');
  check('History: version 1 is listed', await until(async () => (await v1.count()) === 1, 10000));

  // 1. the playbook read of the dialog fails
  pbFailing = true; diffFailing = true;
  await p.getByRole('button', { name: 'Roll back to version 1' }).click();
  const dlg = p.locator('[role="dialog"][data-dialog="DL-94"]');
  check('the DL-94 dialog opens', await until(async () => (await dlg.count()) === 1, 8000));
  const rollBtn = dlg.getByRole('button', { name: 'Roll back', exact: true });
  const pbAlert = dlg.locator('[role=alert][data-rollback-playbook-error]');
  check('Playbook: the failed read shows a role=alert', await until(async () => (await pbAlert.count()) === 1, 10000));
  check('Playbook: the mocked failure was served', pbServed > 0, `${pbServed} served`);
  const pbRetry = pbAlert.getByRole('button', { name: 'Retry' });
  check('Playbook: the alert offers Retry', (await pbRetry.count()) === 1);
  await dlg.locator('#pr-why').fill('The linter rule is too slow here.');
  check('Playbook: Roll back is disabled while it failed', await rollBtn.isDisabled());
  check('Playbook: the reason is "Playbook not loaded", not "Loading the playbook"', (await rollBtn.getAttribute('title')) === 'Playbook not loaded');

  // 2. the playbook read succeeds, the diff read fails
  pbFailing = false;
  await pbRetry.click();
  const diffAlert = dlg.locator('[role=alert][data-rollback-diff-error]');
  check('Playbook: after Retry its alert is gone', await until(async () => (await pbAlert.count()) === 0, 10000));
  check('Diff: the failed read shows a role=alert', await until(async () => (await diffAlert.count()) === 1, 10000));
  check('Diff: the mocked failure was served', diffServed > 0, `${diffServed} served`);
  const diffRetry = diffAlert.getByRole('button', { name: 'Retry' });
  check('Diff: the alert offers Retry', (await diffRetry.count()) === 1);
  check('Diff: no changes are shown while it failed', (await dlg.locator('[data-rollback-diff]').count()) === 0);
  check('Diff: Roll back is disabled with a reason typed', await rollBtn.isDisabled());
  check('Diff: the reason is "Changes not loaded"', (await rollBtn.getAttribute('title')) === 'Changes not loaded');

  // 3. the diff read succeeds
  const getsBefore = diffGets;
  diffFailing = false;
  await diffRetry.click();
  check('Diff: after Retry the changes are shown', await until(async () => (await dlg.locator('[data-rollback-diff] .rm').count()) === 1, 10000)
    && (await dlg.locator('[data-rollback-diff] .rm').innerText()).includes(GONE));
  check('Diff: Retry read the diff again', diffGets > getsBefore, `${diffGets - getsBefore} GETs`);
  check('Diff: after Retry its alert is gone', await until(async () => (await diffAlert.count()) === 0, 5000));
  check('Roll back is enabled once a reason is typed', await until(async () => !(await rollBtn.isDisabled()), 5000));
  await dlg.locator('#pr-why').fill('');
  check('Roll back is disabled again without a reason', await until(async () => await rollBtn.isDisabled(), 5000));
  await dlg.locator('#pr-why').fill('The linter rule is too slow here.');
  check('Roll back is enabled again with a reason', await until(async () => !(await rollBtn.isDisabled()), 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
