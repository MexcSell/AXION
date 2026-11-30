// api mode: Agents > Development > Playbooks when a lesson's contribution log fails to load. Every GET
// /lessons/:id/contributions answers 500 while a flag is set (StrictMode runs effects twice): the opened Log shows the
// role=alert 'Log not loaded' banner with a Retry button (data-contrib-log-retry). The flag is cleared just before the
// click: Retry reads the log again in place and data-contrib-log renders its lines.
// Only one person signs in (Luca, through _session.mjs). Accepting a lesson needs a second administrator, so the playbook
// read of coder-01 is answered with a one-item playbook and the log (after Retry) with one 'accepted' line.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-contrib-log-retry.mjs"  (the base URL comes from _base.mjs)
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

const LESSON = 'LC-CLR-1';
const TEXT = 'Run the linter locally before pushing.';
const now = new Date().toISOString();
const item = { lessonId: LESSON, text: TEXT, sources: [{ kind: 'note', id: 'contrib-log-retry', verified: false }], trust: 'reviewed', addedInVersion: 1, reviewBy: null, needsReReview: false,
  contradiction: false, contradicts: [], overrideNote: null, originChannel: 'human_entry', originClass: 'human' };
const PLAYBOOK = {
  playbook: { agentId: 'coder-01', agentName: 'Coder-01', role: 'coder', version: 1, items: [item], kind: 'lesson', createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, activeCap: 25 },
  versions: [{ version: 1, kind: 'lesson', items: 1, createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, lessonId: LESSON }],
};
const LOG_BODY = { contributions: [{ seq: 1, recordKind: 'lesson', recordId: LESSON, action: 'accepted', actor: 'script', actorName: 'Luca', actorKind: 'human', actorAsserted: true,
  filedBy: null, filedByName: null, originChannel: 'human_entry', originClass: 'human', sources: [], version: 1, note: null, at: now }] };

try {
  await p.route(/\/api\/v1\/agents\/coder-01\/playbook(\?|$)/, (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLAYBOOK) }) : route.continue()));
  // every contributions GET fails while `failing` is set; it is cleared just before the Retry click
  let failing = true, served = 0, logGets = 0;
  await p.route(/\/api\/v1\/lessons\/[^/]+\/contributions(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    logGets++;
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(LOG_BODY) });
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  check('Development: the Playbooks panel is ready', await until(async () => (await panel.getAttribute('data-dev-playbooks')) === 'ready', 15000));
  const row = panel.locator(`[data-playbook-item="${LESSON}"]`);
  check('Playbook: the item is listed', await until(async () => (await row.count()) === 1, 10000));
  await row.getByRole('button', { name: 'Show the contribution log of playbook item 1' }).click();

  const alert = row.locator('[role=alert]').filter({ hasText: 'Log not loaded' });
  check('Log: the failed log shows the role=alert "Log not loaded" banner', await until(async () => (await alert.count()) === 1, 10000));
  check('Log: the mocked failure was served', served > 0, `${served} served`);
  check('Log: no log lines while it failed', (await row.locator('[data-contrib-log]').count()) === 0);
  const retry = alert.locator('[data-contrib-log-retry]');
  check('Log: the banner offers a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');

  const getsBefore = logGets;
  failing = false;
  await retry.click();
  const log = row.locator(`[data-contrib-log="${LESSON}"]`);
  check('Log: after Retry data-contrib-log renders', await until(async () => (await log.count()) === 1, 10000));
  check('Log: Retry read the log again', logGets > getsBefore, `${logGets - getsBefore} GETs`);
  check('Log: the accepted line is shown', await until(async () => (await log.locator('[data-contrib="accepted"]').count()) === 1 && (await log.innerText()).includes('Luca'), 5000));
  check('Log: after Retry the banner is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
