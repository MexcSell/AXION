// api mode: Agents > Development > Version proposals, a failed refresh after an earlier success. GET /version-proposals
// answers one pending proposal (by another administrator, so Luca sees Reject). Then that read answers 500 while a flag is
// set (StrictMode runs effects twice), and a Reject on the card (mocked to succeed, so no record changes) bumps the refresh.
// The role=alert [data-version-proposals-stale] banner says the proposals shown may be out of date, with Retry; the kept card
// stays, no 'No version proposals waiting' shows, and on the Decided filter (empty) no 'No version proposals here' shows
// either. The flag is cleared just before the Retry click: the banner is gone, and the Decided empty state is back.
// Run: ./scripts/api-e2e.sh api-version-proposals-stale.mjs  (the base URL comes from _base.mjs)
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
const later = new Date(Date.now() + 3 * 24 * 3_600_000).toISOString();
const CFG = { model: 'model-a', skills: ['review'], tools: ['git'] };
const PROPOSAL = {
  id: 'VP-STALE-1', agentId: 'coder-01', agentName: 'Coder-01', title: 'Stale refresh proposal', hypothesis: 'A recorded proposal for the stale-refresh check.',
  baseVersionId: 'v-base', baseVersionLabel: 'v1', baseSha: 'a'.repeat(64), base: CFG,
  candidate: { ...CFG, skills: ['review', 'tests'] }, candidateSha: 'b'.repeat(64),
  diff: { skillsAdded: ['tests'], skillsRemoved: [], toolsAdded: [], toolsRemoved: [], model: null, changed: true },
  sha: 'c'.repeat(64), status: 'pending', activeVersionId: 'v-base', stale: false,
  createdBy: 'someone-else', createdByName: 'Mara', createdAt: now, expiresAt: later,
  decidedBy: null, decidedByName: null, decidedAt: null, note: null, promotedVersionId: null, promotedVersionLabel: null,
  evaluation: null, evaluationSha: 'd'.repeat(64), overrideReason: null,
};
const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };

try {
  // the list read fails while `failing` is set; it is set before the refresh and cleared just before the Retry click
  let failing = false, failed = 0, served = 0, decisions = 0;
  await p.route(/\/api\/v1\/version-proposals(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill(FAIL); }
    served++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ proposals: [PROPOSAL] }) });
  });
  await p.route(/\/api\/v1\/version-proposals\/[^/]+\/decision(\?|$)/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    decisions++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ proposal: PROPOSAL }) });
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-dev-proposals]');
  const list = panel.locator('[data-version-proposals]');
  const card = panel.locator('[data-version-proposal="VP-STALE-1"]');
  const stale = panel.locator('[role=alert][data-version-proposals-stale]');
  check('Development: the Version proposals panel is shown', await until(async () => (await panel.count()) === 1, 15000));
  check('the recorded proposal is listed', await until(async () => (await card.count()) === 1, 15000), `served ${served}`);
  check('no stale banner before a failure', (await stale.count()) === 0);

  failing = true;
  await card.getByRole('button', { name: 'Reject' }).click();
  check('the Reject write was sent', await until(async () => decisions > 0, 5000), String(decisions));
  check('the refresh got the mocked failure', await until(async () => failed > 0, 10000), String(failed));

  check('the role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.innerText()).trim();
  check('the banner says the proposals may be out of date', text.includes('may be out of date'), text);
  check('the banner names the failure', text.includes('mocked failure'), text);
  check('the banner does not say "not loaded"', !text.includes('not loaded'), text);
  check('the banner has a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('no "Version proposals not loaded" alert', (await panel.locator('[role=alert]').filter({ hasText: 'Version proposals not loaded' }).count()) === 0);
  check('the kept card stays listed', (await card.count()) === 1);
  check('no "No version proposals waiting" empty state', (await panel.getByText('No version proposals waiting').count()) === 0);

  await panel.getByRole('radio', { name: 'Decided' }).click();
  check('Decided filter: the kept pending card is filtered out', await until(async () => (await card.count()) === 0, 5000));
  check('Decided filter: no "No version proposals here" beside the stale banner', (await panel.getByText('No version proposals here').count()) === 0);
  check('Decided filter: the stale banner still shows', (await stale.count()) === 1);
  await panel.getByRole('radio', { name: /Pending/ }).click();
  check('Pending filter: the kept card is back', await until(async () => (await card.count()) === 1, 5000));

  failing = false;
  const before = served;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('Retry: the read is sent again', await until(async () => served > before, 10000), `served ${served}`);
  check('Retry: the stale banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('Retry: no alert left in the panel', (await panel.locator('[role=alert]').filter({ hasText: /Version proposals/ }).count()) === 0);
  check('Retry: the list is ready', (await list.getAttribute('data-version-proposals')) === 'ready');
  check('Retry: the card is listed', (await card.count()) === 1);
  await panel.getByRole('radio', { name: 'Decided' }).click();
  check('Retry: the Decided empty state is back', await until(async () => (await panel.getByText('No version proposals here').count()) === 1, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
