// api mode: Agents > Development > Playbooks > History when a version's diff fails to load. Every GET
// /agents/:id/playbook/diff answers 500 while a flag is set (StrictMode runs effects twice): the opened diff shows the
// role=alert 'Diff not loaded' banner with a Retry button (data-playbook-diff-retry). The flag is cleared just before the
// click: Retry reads the diff again in place and data-playbook-diff renders its added and removed lines.
// Only one person signs in (Luca, through _session.mjs). Accepting a lesson needs a second administrator, so the playbook
// read of coder-01 is answered with a two-version history and the diff (after Retry) with one added and one removed item.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-playbook-diff-retry.mjs"  (the base URL comes from _base.mjs)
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

const ADDED = 'Run the linter locally before pushing.';
const REMOVED = 'Keep pull requests under 300 changed lines.';
const now = new Date().toISOString();
const item = (lessonId, text, v) => ({ lessonId, text, sources: [{ kind: 'note', id: 'pb-diff-retry', verified: false }], trust: 'reviewed', addedInVersion: v, reviewBy: null, needsReReview: false,
  contradiction: false, contradicts: [], overrideNote: null, originChannel: 'human_entry', originClass: 'human' });
const row = (version, items) => ({ version, kind: 'lesson', items, createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, lessonId: null });
const PLAYBOOK = {
  playbook: { agentId: 'coder-01', agentName: 'Coder-01', role: 'coder', version: 2, items: [item('LC-PBDR-2', ADDED, 2)], kind: 'lesson', createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, activeCap: 25 },
  versions: [row(2, 1), row(1, 1)],
};
const DIFF_BODY = { diff: { from: 1, to: 2, added: [item('LC-PBDR-2', ADDED, 2)], removed: [item('LC-PBDR-1', REMOVED, 1)], kept: 0 } };

try {
  await p.route(/\/api\/v1\/agents\/coder-01\/playbook(\?|$)/, (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLAYBOOK) }) : route.continue()));
  // every diff GET fails while `failing` is set; it is cleared just before the Retry click
  let failing = true, served = 0, diffGets = 0;
  await p.route(/\/api\/v1\/agents\/[^/]+\/playbook\/diff(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    diffGets++;
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(DIFF_BODY) });
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  check('Development: the Playbooks panel is ready', await until(async () => (await panel.getAttribute('data-dev-playbooks')) === 'ready', 15000));
  await panel.getByRole('radio', { name: /History/ }).click();
  const v2 = panel.locator('[data-playbook-version="2"]');
  check('History: version 2 is listed', await until(async () => (await v2.count()) === 1, 10000));
  await v2.getByRole('button', { name: 'Show diff of version 2' }).click();

  const alert = v2.locator('[role=alert]').filter({ hasText: 'Diff not loaded' });
  check('Diff: the failed diff shows the role=alert "Diff not loaded" banner', await until(async () => (await alert.count()) === 1, 10000));
  check('Diff: the mocked failure was served', served > 0, `${served} served`);
  check('Diff: no diff lines while it failed', (await v2.locator('[data-playbook-diff]').count()) === 0);
  const retry = alert.locator('[data-playbook-diff-retry]');
  check('Diff: the banner offers a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');

  const getsBefore = diffGets;
  failing = false;
  await retry.click();
  const diff = v2.locator('[data-playbook-diff="1-2"]');
  check('Diff: after Retry data-playbook-diff renders', await until(async () => (await diff.count()) === 1, 10000));
  check('Diff: Retry read the diff again', diffGets > getsBefore, `${diffGets - getsBefore} GETs`);
  check('Diff: the added line is shown', await until(async () => (await diff.locator('[data-diff="add"]').count()) === 1 && (await diff.locator('[data-diff="add"]').innerText()).includes(ADDED), 5000));
  check('Diff: the removed line is shown', (await diff.locator('[data-diff="rm"]').count()) === 1 && (await diff.locator('[data-diff="rm"]').innerText()).includes(REMOVED));
  check('Diff: after Retry the banner is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
