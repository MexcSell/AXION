// api mode: a failed read's error belongs to the agent it was asked for. useMentoringPlans (api/mentoring.ts) and
// useTickedRead (api/playbooks.ts) return the error only while it is for the current path (as api/forecasts.ts does), so
// switching agent after a failure shows "Loading…" for the new agent, not the previous agent's "not loaded" banner.
// 1. Agents > Development > Playbooks: GET /agents/A/playbook always answers 500 (the 'Not loaded' alert shows), then the
//    Agent select switches to B, whose playbook GET is held: the panel shows 'Loading…' and no alert; once released, B's
//    playbook renders. The select changes the hook's path without a remount, so this is where a stale error showed.
// 2. Agent A > Mentoring: GET /agents/A/mentoring always answers 500 ('Mentoring plans not loaded' alert), then a client-side
//    navigation to agent B, whose mentoring GET is held: 'Loading plans…' shows with no alert; once released, B's plan renders.
// Mocked failures hold for the whole run (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mentoring-error-scope.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { wait: p, open }; };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const now = new Date().toISOString();
const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const A = 'coder-01';

try {
  // ---- 1. Playbooks panel: the Agent select switches path without a remount ----
  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  const select = panel.getByRole('combobox', { name: 'Agent' });
  check('Playbooks: the Agent select is shown', await until(async () => (await select.count()) === 1, 15000));
  const ids = await select.locator('option').evaluateAll((os) => os.map((o) => o.value));
  const B = ids.find((x) => x && x !== A);
  check('Playbooks: a second agent to switch to', !!B, ids.join(','));

  const pbGate = gate();
  let pbFailed = 0, pbHeld = 0;
  const item = { lessonId: 'LC-SCOPE-1', text: 'Scoped error lesson for agent B.', sources: [{ kind: 'note', id: 'scope', verified: false }], trust: 'reviewed', addedInVersion: 1, reviewBy: null, needsReReview: false,
    contradiction: false, contradicts: [], overrideNote: null, originChannel: 'human_entry', originClass: 'human' };
  const PLAYBOOK_B = {
    playbook: { agentId: B, agentName: B, role: 'coder', version: 1, items: [item], kind: 'lesson', createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, activeCap: 25 },
    versions: [{ version: 1, kind: 'lesson', items: 1, createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, lessonId: null }],
  };
  await p.route(new RegExp(`/api/v1/agents/${esc(A)}/playbook(\\?|$)`), (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    pbFailed++; return route.fulfill(FAIL);
  });
  await p.route(new RegExp(`/api/v1/agents/${esc(B)}/playbook(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    pbHeld++; await pbGate.wait;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLAYBOOK_B) });
  });
  // the panel already read A's playbook before the routes were set: reload so that read fails
  await p.reload({ waitUntil: 'domcontentloaded' });
  await settle(p);
  const pbAlert = panel.locator('[role=alert]').filter({ hasText: 'Not loaded' });
  check('Playbooks: agent A failed: the "Not loaded" alert shows', await until(async () => (await pbAlert.count()) === 1, 15000));
  check('Playbooks: the mocked failure was served', pbFailed > 0, `${pbFailed} served`);

  await select.selectOption(B);
  const pbLoading = panel.getByText('Loading…', { exact: true });
  check('Playbooks: agent B shows "Loading…" while its read is held', await until(async () => (await pbLoading.count()) === 1, 8000));
  check('Playbooks: no "Not loaded" alert for agent B while it loads', (await pbAlert.count()) === 0);
  check('Playbooks: the panel says loading, not error', (await panel.getAttribute('data-dev-playbooks')) === 'loading');
  check('Playbooks: B\'s playbook read was held', pbHeld > 0, `${pbHeld} held`);
  pbGate.open();
  check('Playbooks: B\'s playbook renders after its read', await until(async () => (await panel.locator('[data-playbook-version-now="1"]').count()) === 1 && (await panel.innerText()).includes(item.text), 10000));
  check('Playbooks: still no alert after B loaded', (await pbAlert.count()) === 0);

  // ---- 2. Agent profile > Mentoring: A fails, switch to B whose read is delayed ----
  const mGate = gate();
  let mFailed = 0, mHeld = 0;
  const PLAN_B = { id: 'MP-SCOPE-B', menteeId: B, menteeName: B, mentorId: A, mentorName: A, skill: 'Scoped error skill', reevalOn: '2099-01-01', status: 'active',
    milestones: [{ id: 'MS-SCOPE-1', seq: 1, text: 'First milestone', doneBy: null, doneByName: null, doneAt: null }], milestonesDone: 0, milestonesTotal: 1,
    createdBy: 'script', createdByName: 'Luca', createdAt: now, closedBy: null, closedByName: null, closedAt: null, note: null, evaluation: null };
  await p.route(new RegExp(`/api/v1/agents/${esc(A)}/mentoring(\\?|$)`), (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    mFailed++; return route.fulfill(FAIL);
  });
  await p.route(new RegExp(`/api/v1/agents/${esc(B)}/mentoring(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    mHeld++; await mGate.wait;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ plans: [PLAN_B] }) });
  });
  await p.goto(base + `/agents/${encodeURIComponent(A)}?tab=mentoring`, { waitUntil: 'domcontentloaded' });
  await settle(p);
  const mAlert = p.locator('[role=alert]').filter({ hasText: 'Mentoring plans not loaded' });
  check('Mentoring: agent A failed: the "Mentoring plans not loaded" alert shows', await until(async () => (await mAlert.count()) === 1, 15000));
  check('Mentoring: the mocked failure was served', mFailed > 0, `${mFailed} served`);

  // switch agent inside the app (no page load)
  await p.evaluate((url) => { history.pushState({}, '', url); dispatchEvent(new PopStateEvent('popstate')); }, `/agents/${encodeURIComponent(B)}?tab=mentoring`);
  const mLoading = p.getByText('Loading plans…', { exact: true });
  check('Mentoring: agent B shows "Loading plans…" while its read is held', await until(async () => (await mLoading.count()) === 1, 8000));
  check('Mentoring: no "Mentoring plans not loaded" alert for agent B while it loads', (await mAlert.count()) === 0);
  check('Mentoring: B\'s mentoring read was held', mHeld > 0, `${mHeld} held`);
  mGate.open();
  const plan = p.locator('[data-mentoring-plan="MP-SCOPE-B"]');
  check('Mentoring: B\'s plan renders after its read', await until(async () => (await plan.count()) === 1 && (await plan.getAttribute('data-agent')) === B, 10000));
  check('Mentoring: still no alert after B loaded', (await mAlert.count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
