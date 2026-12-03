// api mode: Agents > Development > Playbooks > Candidates when the playbook read fails. Every GET /agents/coder-01/playbook
// answers 500 while a flag is set (StrictMode runs effects twice): the Candidates tab shows the role=alert 'Playbook not loaded'
// banner with a Retry button, and Accept on a proposed lesson is disabled with the tooltip 'The playbook version is not loaded
// yet' (it never sends a made-up baseVersion 0). The flag is cleared just before the Retry click: the playbook loads, Accept is
// enabled, and its dialog (DL-93) opens with the real version (v2: 'as version 3'). The dialog is cancelled; nothing is decided.
// Only one person signs in (Luca, through _session.mjs). A lesson Luca may decide needs a second administrator, so the lessons
// read of coder-01 is answered with one proposed lesson (canDecide true) and the playbook read (once it succeeds) with version 2.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-playbook-candidates-unloaded.mjs"  (the base URL comes from _base.mjs)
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

const TEXT = 'Write the failing test before the fix.';
const now = new Date().toISOString();
const LESSON = {
  id: 'LC-PBCU-1', agentId: 'coder-01', agentName: 'Coder-01', role: 'coder', text: TEXT, sources: [{ kind: 'note', id: 'pb-unloaded', verified: false }],
  proposedBy: 'someone-else', proposedByName: 'Mara', proposedByKind: 'human', submittedBy: null, status: 'proposed', sha256: 'x', reviewBy: null, createdAt: now,
  decidedBy: null, decidedByName: null, decidedAt: null, decisionNote: null, overrideNote: null, acceptedInVersion: null, withdrawnInVersion: null, inPlaybook: false,
  conflicts: [], canDecide: true, cannotDecideWhy: null, originChannel: 'human_entry', originClass: 'human',
};
const item = (lessonId, text, v) => ({ lessonId, text, sources: [{ kind: 'note', id: 'pb-unloaded', verified: false }], trust: 'reviewed', addedInVersion: v, sha256: 'x', reviewBy: null, needsReReview: false,
  contradiction: false, contradicts: [], overrideNote: null, originChannel: 'human_entry', originClass: 'human' });
const row = (version) => ({ version, kind: 'accept', items: 1, createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, lessonId: null });
const PLAYBOOK = {
  playbook: { agentId: 'coder-01', agentName: 'Coder-01', role: 'coder', version: 2, items: [item('LC-PBCU-0', 'Keep pull requests small.', 1)], kind: 'accept', createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, activeCap: 25 },
  versions: [row(2), row(1)],
};

try {
  await p.route(/\/api\/v1\/lessons\?agentId=coder-01(&|$)/, (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ lessons: [LESSON] }) }) : route.continue()));
  // every playbook GET fails while `failing` is set; it is cleared just before the Retry click
  let failing = true, served = 0, pbGets = 0;
  await p.route(/\/api\/v1\/agents\/coder-01\/playbook(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    pbGets++;
    if (failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLAYBOOK) });
  });
  // a decision must never be sent by this script
  let decisions = 0;
  await p.route(/\/api\/v1\/lessons\/[^/]+\/decision/, (route) => { decisions++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'not expected' }) }); });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  check('Development: the Playbooks panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  await panel.getByRole('radio', { name: /Candidates/ }).click();
  const card = panel.locator('[data-lesson="LC-PBCU-1"]');
  check('Candidates: the proposed lesson is listed', await until(async () => (await card.count()) === 1, 10000));

  const alert = panel.locator('[role=alert][data-playbook-unloaded]');
  check('Candidates: the failed playbook read shows the role=alert "Playbook not loaded" banner', await until(async () => (await alert.count()) === 1 && (await alert.innerText()).includes('Playbook not loaded'), 10000));
  check('Candidates: the mocked failure was served', served > 0, `${served} served`);
  const retry = alert.locator('[data-playbook-unloaded-retry]');
  check('Candidates: the banner offers a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
  const accept = card.getByRole('button', { name: `Accept lesson: ${TEXT}` });
  check('Candidates: Accept is disabled while the playbook is not loaded', (await accept.count()) === 1 && await accept.isDisabled());
  check('Candidates: Accept says the version is not loaded yet', (await accept.getAttribute('title')) === 'The playbook version is not loaded yet', String(await accept.getAttribute('title')));
  check('Candidates: Accept carries no made-up version', (await accept.getAttribute('data-accept-base')) === 'unloaded');

  const getsBefore = pbGets;
  failing = false;
  await retry.click();
  check('Retry: the playbook was read again', await until(async () => pbGets > getsBefore, 10000), `${pbGets - getsBefore} GETs`);
  check('Retry: Accept is enabled once the playbook loads', await until(async () => await accept.isEnabled(), 10000));
  check('Retry: the banner is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('Retry: Accept carries the real version 2', (await accept.getAttribute('data-accept-base')) === '2');
  await accept.click();
  const dlg = p.locator('[role=dialog][data-dialog="DL-93"]');
  check('Accept: the decide dialog opens', await until(async () => (await dlg.count()) === 1, 10000));
  check('Accept: the dialog uses the real baseVersion (adds version 3)', await until(async () => (await dlg.innerText()).includes('as version 3.'), 5000));
  check('Accept: the dialog is for the lesson', (await dlg.locator('[data-decide-lesson="LC-PBCU-1"]').count()) === 1);
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  check('Accept: Cancel closes the dialog', await until(async () => (await dlg.count()) === 0, 5000));
  check('no decision was sent', decisions === 0, `${decisions} sent`);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
