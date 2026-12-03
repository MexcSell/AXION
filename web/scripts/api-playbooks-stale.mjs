// api mode: Agents > Development > Playbooks and skills, a failed refresh after an earlier success. GET /skills answers one
// recorded draft skill and GET /agents/coder-01/playbook an empty playbook (so 'No playbook for Coder-01 yet' shows first).
// Then both reads answer 500 while a flag is set (StrictMode runs effects twice), and an Approve on the skill (mocked to
// succeed, so no record changes) bumps the refresh. Skills: the role=alert [data-playbooks-stale] banner says the skills
// shown may be out of date, with Retry; the skill stays listed and no 'No skills yet' shows. Playbook: the same banner (for
// the items) shows and 'No playbook for Coder-01 yet' is hidden. The flag is cleared just before the Retry click: the
// banner is gone and the empty state is back.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-playbooks-stale.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const now = new Date().toISOString();
const SKILL = {
  id: 'SK-PBSTALE-1', name: 'Stale refresh skill', version: 1, description: 'A recorded skill for the stale-refresh check.', steps: [], preconditions: [],
  sources: [{ kind: 'note', id: 'pb-stale', verified: false }], status: 'draft', proposedBy: 'someone-else', proposedByName: 'Mara', createdAt: now,
  approvedBy: null, approvedByName: null, approvedAt: null, retiredBy: null, retiredAt: null, retireNote: null,
  canDecide: true, cannotDecideWhy: null, originChannel: 'human_entry', originClass: 'human',
};
const PLAYBOOK = {
  playbook: { agentId: 'coder-01', agentName: 'Coder-01', role: 'coder', version: 0, items: [], kind: 'accept', createdBy: 'script', createdByName: 'Luca', createdAt: now, rollbackTo: null, note: null, activeCap: 25 },
  versions: [],
};
const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };

try {
  // both reads fail while `failing` is set; it is set before the refresh and cleared just before the Retry click
  let failing = false, failedSk = 0, failedPb = 0, servedSk = 0, approves = 0;
  await p.route(/\/api\/v1\/skills(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failedSk++; return route.fulfill(FAIL); }
    servedSk++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ skills: [SKILL] }) });
  });
  await p.route(/\/api\/v1\/agents\/coder-01\/playbook(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failedPb++; return route.fulfill(FAIL); }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PLAYBOOK) });
  });
  await p.route(/\/api\/v1\/skills\/[^/]+\/approve(\?|$)/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    approves++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ skill: SKILL }) });
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-playbooks]');
  check('Development: the Playbooks panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  check('Playbook: the empty playbook shows its empty state first', await until(async () => (await panel.getByText('No playbook for Coder-01 yet').count()) === 1, 10000));

  await panel.getByRole('radio', { name: /Skills/ }).click();
  const row = panel.locator('[data-skill="SK-PBSTALE-1"]');
  check('Skills: the recorded skill is listed', await until(async () => (await row.count()) === 1, 10000), `served ${servedSk}`);
  const stale = panel.locator('[role=alert][data-playbooks-stale]');
  check('Skills: no stale banner before a failure', (await stale.count()) === 0);

  failing = true;
  await row.getByRole('button', { name: 'Approve skill Stale refresh skill' }).click();
  check('the Approve write was sent', await until(async () => approves > 0, 5000), String(approves));
  check('the refresh got the mocked skills failure', await until(async () => failedSk > 0, 10000), String(failedSk));
  check('the refresh got the mocked playbook failure', await until(async () => failedPb > 0, 10000), String(failedPb));

  check('Skills: the role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const skText = (await stale.innerText()).trim();
  check('Skills: the banner says the skills may be out of date', skText.includes('may be out of date'), skText);
  check('Skills: the banner names the failure', skText.includes('mocked failure'), skText);
  check('Skills: the banner does not say "Not loaded"', !skText.includes('Not loaded'), skText);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('Skills: the banner has a Retry button', (await retry.count()) === 1);
  check('Skills: the kept skill stays listed', (await row.count()) === 1);
  check('Skills: no "No skills yet" empty state', (await panel.getByText('No skills yet').count()) === 0);

  await panel.getByRole('radio', { name: /Playbook/ }).click();
  check('Playbook: the stale banner shows', await until(async () => (await stale.count()) === 1 && (await stale.innerText()).includes('may be out of date'), 10000));
  check('Playbook: the banner has a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('Playbook: no "No playbook" empty state', (await panel.getByText(/No playbook for/).count()) === 0);
  check('Playbook: no "Not loaded" alert', (await panel.locator('[role=alert]').filter({ hasText: 'Not loaded' }).count()) === 0);

  failing = false;
  const before = servedSk;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('Retry: the reads are sent again', await until(async () => servedSk > before, 10000), `served ${servedSk}`);
  check('Retry: the stale banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('Retry: the empty playbook state is back', await until(async () => (await panel.getByText('No playbook for Coder-01 yet').count()) === 1, 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
