// api mode, evolution step 4 (Task 7): the Strategy section of the Evolution page and Settings › Evolution (self-improvement, rollback).
// The e2e-only harness server/src/cli/e2e-strategy-fixture.ts (it refuses any database that is not axion_e2e*) seeds v1 active (seed),
// v2 refused and v3 retired (both by the GM), and five bench runs. An administrator then sees:
//  - Evolution › Scorecard: the Strategy section shows v1 active, its guidance collapsed until "Show guidance"; the history lists v2
//    refused and v3 retired; at most 5 bench runs; the page fits one screen at 1440×900;
//  - a failed strategies load shows a role=alert with Retry, and the Retry click itself re-reads (the mocked failure holds until then);
//  - Settings › Evolution: the "Active strategy" select offers v1 and v3 (active before, S4-R17) and never v2 (refused);
//  - the Self-improvement switch is off by default (S4-R9), turns on, is stored on the server and stays on after a reload;
//  - Activate v3 asks first; after the confirm v3 is active and v1 is retired.
// Run: ./scripts/api-e2e.sh api-evolve-strategy.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
const get = async (path) => { const r = await p.request.get(base + '/api/v1' + path); return { status: r.status(), body: await r.json().catch(() => ({})) }; };
const list = (body) => (Array.isArray(body) ? body : []); // the server answers bare arrays (StrategyDto[])
const fits = () => p.evaluate(() => { const m = document.querySelector('main'); return m ? m.scrollHeight - m.clientHeight : 999; });

try {
  // the fixture writes the strategy and bench rows (plain inserts, e2e database only)
  let fx = null;
  try {
    const out = execFileSync('node', ['--env-file=.env', '--import', 'tsx', 'src/cli/e2e-strategy-fixture.ts'], {
      cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60000,
    });
    fx = JSON.parse(out.trim().split('\n').pop());
  } catch (e) { check('the strategy fixture ran', false, String(e.message ?? e).split('\n')[0]); }
  check('the strategy fixture seeded v1, v2 and v3', JSON.stringify(fx?.versions) === '[1,2,3]');
  const s0 = await get('/evolve/strategies');
  const states = Object.fromEntries(list(s0.body).map((s) => [s.version, s.state]));
  check('GET /evolve/strategies: v1 active, v2 refused, v3 retired', s0.status === 200 && states[1] === 'active' && states[2] === 'refused' && states[3] === 'retired', `${s0.status} ${JSON.stringify(states)}`);

  // 1. the Strategy section on the Evolution page. The e2e database has no runner report and no changes, which is the shortest
  // scorecard; the fit is checked against a full one (a paused runner with every line, 14 busy days, a test sparkline)
  const now = new Date().toISOString();
  const fullScorecard = {
    days: 14, perDay: Array.from({ length: 14 }, (_, i) => ({ day: new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10), live: i % 3, rolledBack: i % 4 === 0 ? 1 : 0, rejected: i % 5 === 0 ? 2 : 0, needsOwner: 0 })),
    rollback: { count: 3, medianS: 130, maxS: 400 }, tests: Array.from({ length: 8 }, (_, i) => ({ at: now, passed: 4900 + i * 7 })), liveRate7d: 0.6, thumbs: { up: 4, down: 1 }, changes: [],
    runner: { at: now, paused: 'quota: usage limit reached on Claude 1', quotaUntil: now, streak: 1, changesToday: 3, limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true }, blockedAreas: ['server', 'evolve', 'web/src/features/mission'], lastIdeaAt: now },
  };
  const scoreRe = /\/api\/v1\/evolve\/scorecard(\?|$)/;
  await p.route(scoreRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fullScorecard) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  check('Evolution: the full scorecard rendered (runner card with its lines)', await until(async () => (await p.locator('.evo-runner[data-paused="1"]').count()) === 1, 15000));
  const sec = p.locator('section[data-strategy]');
  check('Evolution: the Strategy section renders', await until(async () => (await sec.count()) === 1, 15000));
  const active = sec.locator('[data-active-version]');
  check('Strategy: v1 is shown as the active version', await until(async () => (await active.getAttribute('data-active-version')) === '1', 10000), String(await active.getAttribute('data-active-version', { timeout: 500 }).catch(() => null)));
  check('Strategy: the section has a ? help', (await sec.locator('[data-help-key="evolve.strategy"]').count()) === 1);
  check('Strategy: history and bench runs each have a ? help', (await sec.locator('[data-help-key="evolve.strategy.history"]').count()) === 1 && (await sec.locator('[data-help-key="evolve.strategy.bench"]').count()) === 1);
  const guidance = sec.locator('[data-guidance]');
  check('Strategy: the guidance text is collapsed by default', !(await guidance.isVisible()));
  await sec.locator('[data-guidance-toggle]').click();
  check('Strategy: Show guidance reveals the active guidance', await until(async () => (await guidance.isVisible()) && (await guidance.innerText()).includes(fx?.guidanceMarker ?? 'E2E-STRATEGY-GUIDANCE-v1')));
  await sec.locator('[data-guidance-toggle]').click();
  check('Strategy: Hide guidance collapses it again', await until(async () => !(await guidance.isVisible())));
  const row = (v) => sec.locator(`tr[data-version="${v}"]`);
  check('History: v2 is listed as refused', (await row(2).getAttribute('data-state')) === 'refused' && /Refused/.test(await row(2).innerText()));
  check('History: v3 is listed as retired, v1 as active', (await row(3).getAttribute('data-state')) === 'retired' && (await row(1).getAttribute('data-state')) === 'active');
  check('History: v1 shows its train · holdout scores (7/12 · 3/5)', /7\/12\s*·\s*3\/5/.test(await row(1).innerText({ timeout: 5000 }).catch(() => '')), await row(1).innerText({ timeout: 500 }).catch(() => ''));
  check('History: v2 shows its decision reason', (await row(2).innerText()).includes('not better than v1'));
  check('History: the scroll box is a keyboard-focusable region', (await sec.locator('[role=region][tabindex="0"][aria-label^="Strategy history"]').count()) === 1);
  const reason = row(2).locator('button[data-reason]');
  await reason.press('Enter').catch(() => {});
  check('History: Enter on a reason opens its whole text', (await reason.getAttribute('aria-expanded', { timeout: 500 }).catch(() => null)) === 'true');
  await reason.press('Enter').catch(() => {});
  const runs = sec.locator('li[data-run]');
  check('Bench runs: the last 5 runs are listed (state, split, solved/total)', (await runs.count()) === 5 && (await sec.locator('li[data-run="e2e-run-v1-train"]').innerText()).includes('7/12'), String(await runs.count()));
  check('Bench runs: a stopped run is shown as stopped', (await sec.locator('li[data-run="e2e-run-v3-holdout"][data-run-state="stopped"]').count()) === 1);
  check('Evolution: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const box = await sec.boundingBox();
  check('Evolution: the Strategy section is on screen without scrolling', !!box && box.y + box.height <= 900 + 1, box ? `bottom ${Math.round(box.y + box.height)}` : 'no box');
  const region = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Evolution: the scorecard and the Strategy section need no scrolling in the page body', region >= 0 && region <= 2, String(region));
  await p.unroute(scoreRe).catch(() => {});

  // 2. a failed strategies load: role=alert with Retry; the Retry click itself re-reads (the failure holds until then: StrictMode)
  const re = /\/api\/v1\/evolve\/strategies(\?|$)/;
  let mode = 'fail', failed = 0, after = 0;
  await p.route(re, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (mode === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    after++;
    return route.continue().catch(() => {});
  });
  await goto('/evolve?tab=scorecard');
  const alert = sec.locator('[role=alert][data-strategy-error]');
  check('Strategy: a failed load shows a role=alert error', await until(async () => (await alert.count()) >= 1, 15000));
  check('Strategy: the mocked failure was served', failed > 0, String(failed));
  const retry = alert.first().getByRole('button', { name: 'Retry' });
  check('Strategy: the alert offers Retry', (await retry.count()) === 1);
  check('Strategy: no read was let through before the Retry click', after === 0, String(after));
  mode = 'pass';
  await retry.click();
  check('Strategy: the Retry click re-reads the strategies within about 2 s', await until(async () => after > 0, 2000, 25), String(after));
  check('Strategy: after Retry v1 is shown and the alert is gone', await until(async () => (await active.getAttribute('data-active-version')) === '1' && (await alert.count()) === 0, 10000));
  await p.unroute(re).catch(() => {});

  // 2b. step 13: a `screen` run (the active's train run on the reserve tasks) is titled "Screening run", a manual one "Manual run"
  const runsRe = /\/api\/v1\/evolve\/bench-runs(\?|$)/;
  const stub = (id, purpose) => ({ id, strategyVersion: 1, split: 'train', benchBase: 'b'.repeat(40), state: 'done', purpose, solved: 3, total: 6, engineerSeconds: 600, startedAt: now, endedAt: now, results: null });
  await p.route(runsRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([stub('e2e-run-screen', 'screen'), stub('e2e-run-manual', 'manual')]) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  check('Bench runs: a screen run is titled "Screening run", a manual run "Manual run"', await until(async () => (await sec.locator('li[data-run="e2e-run-screen"]').getAttribute('title', { timeout: 500 }).catch(() => ''))?.startsWith('Screening run') && (await sec.locator('li[data-run="e2e-run-manual"]').getAttribute('title', { timeout: 500 }).catch(() => ''))?.startsWith('Manual run'), 10000));
  await p.unroute(runsRe).catch(() => {});

  // 2c. step 13 (final review): a strategy without stored bench numbers falls back to its newest done train run of a FULL-SET purpose
  // (cycle, manual, aa, seed), never to a newer screening chunk's numbers
  const stratsRe = /\/api\/v1\/evolve\/strategies(\?|$)/;
  const older = new Date(Date.parse(now) - 3_600_000).toISOString();
  const fbStrategy = { version: 1, parentVersion: null, engineerGuidance: 'g', ideaGuidance: 'g', rationale: 'r', proposedBy: 'seed', state: 'active', createdAt: older, decidedAt: older, decisionReason: null, bench: null, canActivate: false };
  const fbRuns = [{ ...stub('e2e-run-fb-screen', 'screen'), solved: 3, total: 6 }, { ...stub('e2e-run-fb-cycle', 'cycle'), solved: 5, total: 9, startedAt: older, endedAt: older }];
  await p.route(stratsRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([fbStrategy]) }) : route.continue()));
  await p.route(runsRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fbRuns) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  check('History: a strategy without stored bench numbers shows its newest full-set train run (5/9), not the newer screening run (3/6)', await until(async () => { const t = await row(1).innerText({ timeout: 500 }).catch(() => ''); return /5\/9\s*·/.test(t) && !/3\/6\s*·/.test(t); }, 10000), await row(1).innerText({ timeout: 500 }).catch(() => ''));
  await p.unroute(stratsRe).catch(() => {});
  await p.unroute(runsRe).catch(() => {});

  // 3. Settings › Evolution: the rollback select and the self-improvement switch
  await goto('/settings?tab=evolution');
  const sel = p.locator('#evo-strategy-select');
  check('Settings: the Active strategy select renders', await until(async () => (await sel.count()) === 1, 15000));
  const opts = async () => (await sel.locator('option').evaluateAll((os) => os.map((o) => o.value))).sort();
  check('Settings: the select offers only versions that were active before (v1, v3), never v2', JSON.stringify(await opts()) === '["1","3"]', JSON.stringify(await opts()));
  check('Settings: the select starts on the active version (v1)', (await sel.inputValue()) === '1');
  check('Settings: Self-improvement and Active strategy each have a ? help', (await p.locator('[data-help-key="settings.evolution.selfimprove"]').count()) >= 1 && (await p.locator('[data-help-key="settings.evolution.strategy"]').count()) >= 1);
  const sw = p.getByRole('switch', { name: 'Self-improvement' });
  check('Settings: the Self-improvement switch is off by default', (await sw.getAttribute('aria-checked')) === 'false');
  await sw.click();
  check('Settings: the switch turns on', await until(async () => (await sw.getAttribute('aria-checked')) === 'true'));
  check('Settings: the server stored selfImproveEnabled = true', await until(async () => (await get('/evolve/settings')).body?.settings?.selfImproveEnabled === true));
  check('Settings: Benchmark cycles per day is a number field (1 by default, 0..20) and Bench minutes per week sits next to it (240)', (await p.getByLabel('Benchmark cycles per day').inputValue()) === '1'
    && (await p.getByLabel('Bench minutes per week').inputValue()) === '240' && (await p.getByRole('radio').count()) === 0);
  check('Settings: the page fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  // step 9: the owner's path page → API → DB: 20 cycles a day and 0 (no limit) minutes a week, saved from the form
  await p.getByLabel('Benchmark cycles per day').fill('20');
  await p.getByLabel('Bench minutes per week').fill('0');
  await p.getByRole('form', { name: 'Benchmark limits' }).getByRole('button', { name: 'Save' }).click();
  check('Settings: Save stores benchCyclesPerDay 20 and benchWeeklyMinutes 0 on the server', await until(async () => { const s = (await get('/evolve/settings')).body?.settings; return s?.benchCyclesPerDay === 20 && s?.benchWeeklyMinutes === 0; }, 10000));
  await goto('/settings?tab=evolution');
  check('Settings: after a reload the form shows 20 and 0', await until(async () => (await p.getByLabel('Benchmark cycles per day').inputValue()) === '20' && (await p.getByLabel('Bench minutes per week').inputValue()) === '0', 15000));
  check('Settings: after a reload the switch is still on', await until(async () => (await p.getByRole('switch', { name: 'Self-improvement' }).getAttribute('aria-checked')) === 'true', 15000));

  // 4. the rollback: Activate v3 asks first; after the confirm v3 is active and v1 retired
  await until(async () => (await sel.count()) === 1, 10000);
  await sel.selectOption('3');
  await p.locator('[data-activate]').click();
  const dlg = p.locator('[role="dialog"]');
  check('Rollback: Activate opens a confirm dialog', await until(async () => (await dlg.count()) === 1 && (await dlg.innerText()).includes('v3'), 5000));
  check('Rollback: nothing changed before the confirm', states[3] === 'retired' && list((await get('/evolve/strategies')).body).find((s) => s.version === 3)?.state === 'retired');
  await dlg.locator('[data-activate-confirm]').click();
  check('Rollback: the dialog closes after the server accepted', await until(async () => (await dlg.count()) === 0, 10000), (await p.locator('[data-activate-error]').innerText({ timeout: 500 }).catch(() => '')));
  const s1 = Object.fromEntries(list((await get('/evolve/strategies')).body).map((s) => [s.version, s.state]));
  check('Rollback: v3 is active and v1 retired on the server', s1[3] === 'active' && s1[1] === 'retired' && s1[2] === 'refused', JSON.stringify(s1));
  check('Rollback: the select now starts on v3 and still never offers v2', await until(async () => (await sel.inputValue()) === '3' && JSON.stringify(await opts()) === '["1","3"]'));
  await goto('/evolve?tab=scorecard');
  check('Rollback: the Strategy section shows v3 active', await until(async () => (await active.getAttribute('data-active-version')) === '3', 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
// Always put the bench numbers back to their defaults (1 cycle a day, 240 minutes a week), pass or fail: the next script on this
// e2e database starts its API by migrating down to 0, and 0072's down step (on purpose) refuses a stored cycles value above 2.
// Left at 20, the next API never starts and that script's sign-in fails (go-live of step 10, attempt 1, 2026-12-03).
try {
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const r = await p.request.put(base + '/api/v1/evolve/settings', { headers: { 'x-csrf': me.me.csrf }, data: { benchCyclesPerDay: 1, benchWeeklyMinutes: 240 } });
  const s = (await get('/evolve/settings')).body?.settings;
  check('cleanup: the bench numbers are back to 1 and 240 (the next API start can migrate down)', r.status() === 200 && s?.benchCyclesPerDay === 1 && s?.benchWeeklyMinutes === 240, String(r.status()));
} catch (e) { check('cleanup: the bench numbers are back to 1 and 240', false, String(e.message ?? e).split('\n')[0]); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
