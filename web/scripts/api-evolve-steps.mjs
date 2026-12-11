// api mode, evolution step 15 (Task 11): the Steps tab of the Evolution page (S15-R3, R7, R8).
// The data is stubbed at the network (synthetic steps, no task content: the benchmark stays out of the page); the real server answers the
// member's 403 and the owner check. An administrator (the first account, so the owner) then sees:
//  - Evolution › Steps: the list (a frozen step 15 and a draft step 14 whose design waits for the scrub), the selected step's rules with the
//    first 12 hex of the hash, the freeze time and who froze it, the function timeline F1..F6 with the newest event's numbers, the go-live
//    card, a ? help on each card; the page fits one screen at 1440x900;
//  - the go-live line in a monospace box, a copy button that puts the line on the clipboard, a red "stale" badge only when golive.stale;
//  - Run F3 asks for the base and n and files {fn:'F3', base, n}; Run F5 files {fn:'F5'}; a pending request shows as "requested";
//  - Freeze (step 16: the draft's stored rules, an empty body; a frozen step's Freeze is off); a draft whose design waits for the scrub says so, and Freeze is off;
//  - a 403 from the API shows the access message (and a real member never sees the tab); no page errors;
//  - the page text contains no string of the FORBIDDEN_FILE list (one per line; the controller supplies it).
// Step 16 (Task 9, S16-R2, R7, R8) adds, on the same stubbed network:
//  - the New step form: the next free number, the plan's phases as toggles, the pool source, every numeric rule with the contract's range as
//    min and max, the form's own validation (the contract's parse), PUT with the draft rules, and the rules round-trip through Edit draft;
//  - the phase map (a node per phase with state, time, attempt and counts), the Now / Next / Waiting on strip and the owner's buttons Freeze, Retry
//    phase, Stop build, Close and Abandon: each only for the owner, enabled only in its valid state, each with a confirmation and a ? help; a 409 shows
//    its fixed text; Abandon during a build files the stop, shows "Stopping…", and is pressed again once the phase shows failed; a filed Retry
//    (the phase still failed, its next attempt pending) turns Retry off, shows that it waits for the runner, and shows no "Needs you" for it;
//  - the F4 and F6 texts as markdown, the attention badge on the Steps tab, a non-owner administrator and a member who see no owner button;
//  - the forbidden-string check covers every new view (form, phase map, result text).
// Run: ./scripts/api-e2e.sh api-evolve-steps.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const forbidden = (process.env.FORBIDDEN_FILE ? readFileSync(process.env.FORBIDDEN_FILE, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean) : []);
const seenText = [];
const canon = (x) => (Array.isArray(x) ? '[' + x.map(canon).join(',') + ']' : x !== null && typeof x === 'object' ? '{' + Object.keys(x).filter((k) => x[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}' : JSON.stringify(x));
const sha = (x) => createHash('sha256').update(canon(x)).digest('hex');

const now = new Date().toISOString();
const rules = {
  schema: 1,
  pool: { reserveFile: 'reserve.json', reserveVersion: 4, benchBase: 'a'.repeat(40), excludeSet: { file: 'tasks.json', version: 5, splits: ['train', 'holdout'] }, poolSha256: 'c'.repeat(64), poolCount: 26 },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: true, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5 },
  calibration: { trainRuns: 16 }, reviews: { perDay: 3 },
};
const HASH = sha(rules);
const LINE = "tmux kill-session -t golive15a 2>/dev/null; TMUX= tmux new -s golive15b 'cd /srv/axion-s15 && evolve/golive.sh /srv/axion-s15/.git " + 'd'.repeat(40) + " evolve-step15; echo \"exit $?\"; read'";
const step15 = (over = {}) => ({
  number: 15, title: 'Steps move into AXION', goal: 'The six parts of a step run from the website.', state: 'frozen', designState: 'published',
  designMd: '# Step 15 design\n\nThe parts of a step move into **AXION**.\n\n- F1 the design\n- F2 the build\n\n`code` and a [link](https://example.com).',
  rules: { version: 1, rules, sha256: HASH, frozenAt: now, frozenBy: 'Luca' },
  events: [
    { at: now, fn: 'F5', actor: 'runner', summary: { stale: false, check_runner: true, check_merged: true, check_outcome: true, check_sessions: false }, textMd: LINE },
    { at: now, fn: 'F3', actor: 'runner', summary: { trainRuns: 16, picked: 12, sets: 2, meanRate: 0.48 }, textMd: null },
    { at: now, fn: 'F1', actor: 'controller', summary: { version: 1, pins: 5 }, textMd: null },
  ],
  requests: [],
  golive: { line: LINE, stale: false, checks: [{ name: 'runner', ok: true }, { name: 'merged', ok: true }, { name: 'outcome', ok: true }, { name: 'sessions', ok: false }] },
  draftRules: null, phases: [], waitingOn: null, attention: false,
  ...over,
});
// a draft waits for the runner while its design waits for the scrub, then for the owner's freeze (the server's waitingOn of a draft, S16-R8)
const step14 = () => ({ number: 14, title: 'Waiting for the scrub', goal: '', state: 'draft', designMd: null, designState: 'pending-scrub', rules: null, events: [], requests: [], golive: null, draftRules: null, phases: [], waitingOn: 'runner', attention: false });
// step 16 fixtures (synthetic: no task, no id, no per-task number)
const rules2 = (over = {}) => ({
  schema: 2, plan: { kind: 'measure', phases: ['build', 'batchA', 'batchB', 'select', 'report'] },
  pool: { source: 'build', build: { base: 'e'.repeat(40), missionFrom: 100, missionTo: 220, excludeCommitted: true, maxCandidates: 120 } },
  screening: { maxResults: 9, earlyStopSame: 6, countEarlierScreen: false, batchBResults: 6, capMin: 600, dailyCapMin: 240 },
  select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 2, base: 'f'.repeat(40) } },
  calibration: { trainRuns: 16 }, reviews: { perDay: 3 }, ...over,
});
const PHASES = ['build', 'batchA', 'batchB', 'select', 'report'];
// as the server answers them: a phase without a mark is todo at attempt 0 with no `at`; `at` and `reason` are absent (not null) when there is none
const phaseList = (states) => PHASES.map((phase, i) => (states[i] && states[i] !== 'todo' ? { phase, state: states[i], attempt: 1, at: new Date(Date.now() - 600_000).toISOString() } : { phase, state: 'todo', attempt: 0 }));
const todoOf = (r) => r.plan.phases.map((phase) => ({ phase, state: 'todo', attempt: 0 }));
const planEv = (phase, summary) => ({ at: now, fn: 'plan', actor: 'runner', summary: { phase, attempt: 1, mark: 'done', ...summary }, textMd: null });
const mkStep = (number, over = {}) => ({
  number, title: `Measure ${number}`, goal: 'Measure a candidate against the rules.', state: 'frozen', designState: 'published', designMd: '# Design\n\nA plan of phases.', rules: null,
  events: [], requests: [], golive: null, draftRules: null, phases: [], waitingOn: null, attention: false, ...over,
});
const step16draft = () => mkStep(16, { state: 'draft', draftRules: rules2(), phases: todoOf(rules2()), waitingOn: 'owner-freeze', attention: true });
// a published draft without rules: no plan to draw, and it waits for the owner's freeze (StepPhases `standing` without phases: Next is Freeze)
const step13plain = () => mkStep(13, { title: 'A draft without rules', state: 'draft', waitingOn: 'owner-freeze', attention: true });
const step17failed = () => mkStep(17, { phases: phaseList(['done', 'failed']).map((x) => (x.phase === 'batchA' ? { ...x, reason: 'The screening phase did not finish.' } : x)), waitingOn: 'owner-retry', attention: true, events: [planEv('build', { built: 118, left: 2 })], rules: { version: 1, rules: rules2(), sha256: sha(rules2()), frozenAt: now, frozenBy: 'Luca' } });
const step18building = () => mkStep(18, { phases: phaseList(['running']), waitingOn: 'runner', rules: { version: 1, rules: rules2(), sha256: sha(rules2()), frozenAt: now, frozenBy: 'Luca' } });
const step19ready = () => mkStep(19, { phases: phaseList(['done', 'done', 'done', 'done', 'done']), waitingOn: 'owner-close', attention: true,
  rules: { version: 1, rules: rules2(), sha256: sha(rules2()), frozenAt: now, frozenBy: 'Luca' },
  events: [
    { at: now, fn: 'F6', actor: 'runner', summary: { kind: 'result', phases: 5 }, textMd: '# Result\n\nThe plan **finished** in 5 phases.\n\n- built 118 candidates\n- picked 12' },
    { at: now, fn: 'F4', actor: 'runner', summary: { files: 4 }, textMd: '## Review\n\nNo defect found in `4` files.' },
    planEv('batchA', { screened: 118 }),
  ] });
let state = { steps: [step15(), step14()], status: 200, conflict: null };
const posted = [];

const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
// the boot's /me and Steps list answers (status, or `failed`) of the owner's page, for a failure line: a page that never shows the Steps list after a navigation
const meLog = [];
const bootUrl = (u) => (/\/api\/v1\/me(\?|$)/.test(u) ? 'me' : /\/api\/v1\/evolve\/steps(\?|$)/.test(u) ? 'steps' : null);
p.on('response', (r) => { const k = bootUrl(r.url()); if (k) meLog.push(`${k} ${r.status()}`); });
p.on('requestfailed', (r) => { const k = bootUrl(r.url()); if (k) meLog.push(`${k} failed`); });
p.on('pageerror', (e) => errors.push(e.message));
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
const fits = () => p.evaluate(() => { const m = document.querySelector('main'); return m ? m.scrollHeight - m.clientHeight : 999; });
const grabText = async () => { seenText.push(await p.evaluate(() => document.body.innerText).catch(() => '')); };
const stepsRe = /\/api\/v1\/evolve\/steps(\/(\d+))?(\/(freeze|requests|retry|stop|close))?(\?|$)/;
const stub = async (route) => {
  const req = route.request();
  const m = stepsRe.exec(req.url());
  const n = m?.[2] ? Number(m[2]) : null;
  const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (state.status !== 200) return json(state.status, { code: 'FORBIDDEN', message: 'Administrator access is required.' });
  if (req.method() === 'GET') return n == null ? json(200, state.steps) : (state.steps.find((s) => s.number === n) ? json(200, state.steps.find((s) => s.number === n)) : json(404, { code: 'NOT_FOUND', message: 'No such step.' }));
  const body = req.postDataJSON();
  posted.push({ method: req.method(), path: m?.[4] ?? (req.method() === 'PUT' ? 'put' : undefined), n, body });
  if (state.conflict) return json(409, { code: 'CONFLICT', message: state.conflict });
  if (req.method() === 'PUT') {
    const old = state.steps.find((s) => s.number === n);
    // a saved draft's design waits for the scrub again (the server stores it pending-scrub): it waits for the runner, and its plan is the draft rules' todo nodes
    const next = mkStep(n, { ...(old ?? {}), title: body.title, goal: body.goal, designMd: body.designMd, designState: 'pending-scrub', state: 'draft', draftRules: body.rules ?? null, waitingOn: 'runner', attention: false, rules: null, phases: body.rules ? todoOf(body.rules) : [] });
    state.steps = [next, ...state.steps.filter((s) => s.number !== n)].sort((a, b) => b.number - a.number);
    return json(200, next);
  }
  const cur = state.steps.find((s) => s.number === n);
  const rq = (fn) => ({ id: 'r' + posted.length, fn, state: 'pending', reason: null, at: new Date().toISOString() });
  if (m?.[4] === 'freeze') cur.requests = [{ id: 'r1', fn: 'F1', state: 'pending', reason: null, at: new Date().toISOString() }, ...cur.requests];
  if (m?.[4] === 'requests') cur.requests = [rq(body.fn), ...cur.requests];
  // as the server answers a Retry: the phase stays failed (the runner has not moved it yet), its next attempt is a pending request that names the phase and
  // the attempt, and the step still says owner-retry with attention (the server never recomputes the runner's marks); the page shows the filed Retry
  if (m?.[4] === 'retry') { const ph = cur.phases.find((x) => x.phase === body.phase); const fn = { build: 'F2', select: 'F3', report: 'F6' }[body.phase] ?? 'plan'; cur.requests = [{ ...rq(fn), phase: body.phase, attempt: (ph?.attempt ?? 0) + 1 }, ...cur.requests]; }
  if (m?.[4] === 'stop') cur.requests = [rq('stop'), ...cur.requests];
  if (m?.[4] === 'close') { cur.state = body.outcome; cur.waitingOn = null; cur.attention = false; }
  return json(200, cur);
};
await p.route(stepsRe, stub);

try {
  // 1. the tab, the list, the selected step
  await goto('/evolve?tab=steps');
  check('Steps: the tab renders its panel', await until(async () => (await p.locator('[data-steps-ready]').count()) === 1, 15000));
  check('Steps: the Evolution page has a Steps tab with the Footprints icon', (await p.getByRole('tab', { name: /Steps/ }).count()) >= 1);
  check('List: step 15 and step 14 are listed, newest first', await until(async () => (await p.locator('[data-steps-list] [data-step]').evaluateAll((els) => els.map((e) => e.getAttribute('data-step')).join(','))) === '15,14'));
  check('List: step 15 shows its state and step 14 its waiting hourglass', (await p.locator('[data-step="15"] [data-step-state="frozen"]').count()) === 1 && (await p.locator('[data-step="14"] .stp-wait').count()) === 1);
  check('Head: step 15 is selected with its title and rules version', (await p.locator('[data-step-head="15"]').innerText()).includes('Steps move into AXION') && /rules v1/.test(await p.locator('[data-step-head="15"]').innerText()));
  check('Design: the markdown is rendered (heading, bold, list, code, link)', await until(async () => {
    const d = p.locator('[data-design-text]');
    return (await d.locator('h3').count()) === 1 && (await d.locator('strong').count()) === 1 && (await d.locator('li').count()) === 2 && (await d.locator('code').count()) >= 1 && (await d.locator('a[href="https://example.com"]').count()) === 1;
  }));
  const hashEl = p.locator('[data-rules-hash]');
  check('Rules: the hash shows its first 12 hex, bold', (await hashEl.getAttribute('data-rules-hash')) === HASH.slice(0, 12) && (await hashEl.locator('b').innerText()) === HASH.slice(0, 12), HASH.slice(0, 12));
  check('Rules: the freeze time and who froze it are shown', (await p.locator('[data-frozen-by]').innerText()) === 'Luca' && /\d/.test(await p.locator('[data-frozen-at]').innerText()));
  check('Rules: the table shows the pool count (26) and the caps (600 min total · 240 a day)', /26/.test(await p.locator('[data-rules-card]').innerText()) && /600 min total · 240 a day/.test(await p.locator('[data-rules-card]').innerText()));
  const fn = (f) => p.locator(`[data-fn="${f}"]`);
  check('Functions: F1..F6 are listed', (await p.locator('[data-fn]').count()) === 6);
  check('Functions: F3 shows its newest event as numbers (train runs 16, picked 12)', /train runs 16/.test(await fn('F3').innerText()) && /picked 12/.test(await fn('F3').innerText()));
  check('Functions: F4 shows no event yet and F2 says CLI', /no event yet/.test(await fn('F4').innerText()) && /CLI/.test(await fn('F2').innerText()));
  check('Functions: Run buttons exist for F3, F4, F5, F6 and not for F1, F2', (await p.locator('[data-run]').evaluateAll((els) => els.map((e) => e.getAttribute('data-run')).join(','))) === 'F3,F4,F5,F6');
  check('Help: every card has a ? (steps tab, list, design, rules, plan, functions, go-live)', (await Promise.all(['evolve.steps', 'evolve.steps.list', 'evolve.steps.design', 'evolve.steps.rules', 'evolve.steps.phases', 'evolve.steps.functions', 'evolve.steps.golive'].map((k) => p.locator(`[data-help-key="${k}"]`).count()))).every((c) => c >= 1));
  check('Steps: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const box = await p.locator('[data-golive-card]').boundingBox();
  check('Go-live: the card is on screen without scrolling', !!box && box.y + box.height <= 900 + 1, box ? `bottom ${Math.round(box.y + box.height)}` : 'no box');
  await grabText();

  // 2. the go-live card: the line, copy, no stale badge
  const line = p.locator('[data-golive-line]');
  check('Go-live: the line is shown in a monospace box', (await line.innerText()) === LINE && /mono|Mono|ui-monospace|courier/i.test(await line.evaluate((e) => getComputedStyle(e).fontFamily)));
  check('Go-live: the four checks are shown (sessions in red)', (await p.locator('[data-check]').count()) === 4 && (await p.locator('[data-check="sessions"]').getAttribute('data-ok')) === '0');
  check('Go-live: no stale badge on a fresh line', (await p.locator('[data-stale-badge]').count()) === 0);
  await p.locator('[data-copy-golive]').click();
  check('Go-live: Copy puts the line on the clipboard', await until(async () => (await p.evaluate(() => navigator.clipboard.readText())) === LINE, 5000));
  check('Go-live: the button says Copied', await until(async () => /Copied/.test(await p.locator('[data-copy-golive]').innerText()), 3000));

  // 3. stale
  state.steps = [step15({ golive: { line: LINE, stale: true, checks: [{ name: 'merged', ok: false }] } }), step14()];
  await goto('/evolve?tab=steps');
  const badge = p.locator('[data-stale-badge]');
  check('Go-live: golive.stale shows the red "stale" badge', await until(async () => (await badge.count()) === 1 && /stale/i.test(await badge.innerText()), 15000));
  check('Go-live: the stale badge is red', await badge.evaluate((e) => { const c = getComputedStyle(e).backgroundImage + getComputedStyle(e).backgroundColor; return /225, 29, 72|244, 63, 94/.test(c); }));
  check('Go-live: a stale line says so and is marked', (await p.locator('[data-golive-card]').getAttribute('data-stale')) === '1' && /do not run it/i.test(await p.locator('[data-golive-card]').innerText()));
  state.steps = [step15(), step14()];

  // 4. Run F3 (base and n) and Run F5
  await goto('/evolve?tab=steps');
  await p.waitForSelector('[data-run="F3"]', { timeout: 15000 });
  await p.locator('[data-run="F3"]').click();
  const f3 = p.locator('[data-f3-form]');
  check('Run F3: the form opens with the base from the rules and n 16', await until(async () => (await f3.count()) === 1 && (await p.locator('[data-f3-base]').inputValue()) === 'a'.repeat(40) && (await p.locator('[data-f3-n]').inputValue()) === '16'));
  await p.locator('[data-f3-base]').fill('zz');
  check('Run F3: a base that is not 40 hex disables the request', await p.locator('[data-f3-submit]').isDisabled());
  await p.locator('[data-f3-base]').fill('b'.repeat(40));
  await p.locator('[data-f3-n]').fill('12');
  await p.locator('[data-f3-submit]').click();
  check('Run F3: the request carries fn F3, the base and n', await until(async () => JSON.stringify(posted.at(-1)?.body) === JSON.stringify({ fn: 'F3', base: 'b'.repeat(40), n: 12 }) && posted.at(-1)?.path === 'requests'), JSON.stringify(posted.at(-1)));
  check('Run F3: the row shows "requested" and its Run is disabled', await until(async () => (await fn('F3').getAttribute('data-fn-state')) === 'requested' && (await p.locator('[data-run="F3"]').isDisabled())));
  await p.locator('[data-run="F5"]').click();
  check('Run F5: files {fn:"F5"}', await until(async () => JSON.stringify(posted.at(-1)?.body) === '{"fn":"F5"}'), JSON.stringify(posted.at(-1)));

  // 5. Freeze on a step that is already frozen (step 15): off, with its reason; the freeze of a draft is checked in 6b
  await goto('/evolve?tab=steps');
  await p.waitForSelector('[data-freeze]', { timeout: 15000 });
  check('Freeze: on a frozen step the owner\'s Freeze is off and says why', await until(async () => (await p.locator('[data-freeze]').isDisabled()) && /frozen/.test((await p.locator('[data-freeze]').getAttribute('title')) ?? '')));
  check('Freeze: its ? help is on the page and gives the help text word for word', (await p.locator('[data-help-key="evolve.steps.freeze"]').count()) >= 1);
  await p.locator('[data-help-key="evolve.steps.freeze"]').first().click();
  check('Freeze: the help says "Freezing fixes these rules before any data. They cannot change after the first screening run, or after the pool is pinned."', await until(async () => (await p.locator('.help-pop').innerText()).includes('Freezing fixes these rules before any data. They cannot change after the first screening run, or after the pool is pinned.')));
  await p.keyboard.press('Escape');
  await grabText();

  // 6. a draft whose design waits for the scrub
  state.steps = [step15(), step14()];
  await goto('/evolve?tab=steps');
  await p.locator('[data-step="14"]').click();
  check('Draft: a design waiting for the scrub says so (no text shown)', await until(async () => (await p.locator('[data-design-hidden]').count()) === 1 && /waiting for the scrub/i.test(await p.locator('[data-design-hidden]').innerText())));
  check('Draft: its Freeze is off', await p.locator('[data-freeze]').isDisabled());
  check('Draft: it can be edited (Edit draft)', (await p.locator('[data-edit-draft]').count()) === 1);
  await grabText();

  // 6b. step 16: the plan of a draft, the owner's buttons in their valid states, the attention badge
  const pickStep = async (n) => {
    const from = meLog.length;
    await goto('/evolve?tab=steps');
    try { await p.waitForSelector(`[data-step="${n}"]`, { timeout: 15000 }); } catch (e) {
      // no retry (it would hide an app fault): the failure says what the page showed and what /me answered, then the script stops as before
      const shot = joinPath(process.env.OUT || tmpdir(), `evolve-steps-pick-${n}-failure.png`);
      await p.screenshot({ path: shot }).catch(() => {});
      const main = (await p.locator('main').innerText().catch(() => '(no main)')).replace(/\s+/g, ' ').slice(0, 300);
      const me = await p.request.get(base + '/api/v1/me').then((r) => r.status(), () => 'failed');
      console.log(`DIAG the Steps list did not show step ${n}: main: ${main} | /me and the list during the navigation: ${JSON.stringify(meLog.slice(from))} | /me now: ${me} | screenshot: ${shot}`);
      throw e;
    }
    await p.locator(`[data-step="${n}"]`).click(); await p.waitForSelector(`[data-step-head="${n}"]`, { timeout: 5000 });
  };
  const act = (a) => p.locator(`[data-act="${a}"]`);
  const states = async () => Object.fromEntries(await Promise.all(['freeze', 'retry', 'stop', 'close', 'abandon'].map(async (a) => [a, (await act(a).count()) === 1 && !(await act(a).isDisabled())])));
  // 6a2. a published draft without rules: no phase map; the strip says Now Draft, Next Freeze, Waiting on owner (freeze)
  state.steps = [step15(), step14(), step13plain()];
  await pickStep(13);
  check('Draft 13 (no rules): no phase map, and the strip says Now Draft, Next Freeze, Waiting on owner (freeze)', await until(async () => {
    const t = await p.locator('[data-strip]').innerText();
    return (await p.locator('[data-phases-none]').count()) === 1 && (await p.locator('[data-strip-next]').innerText()).includes('Freeze') && /Draft/.test(t) && /owner \(freeze\)/.test(t)
      && (await p.locator('[data-strip-waiting]').getAttribute('data-strip-waiting')) === 'owner-freeze';
  }), (await p.locator('[data-strip]').innerText().catch(() => '')).replace(/\s+/g, ' '));
  await grabText();
  state.steps = [step15(), step14()];
  await pickStep(14);
  check('Draft 14 (waiting for the scrub): the strip waits on the runner', await until(async () => (await p.locator('[data-strip-waiting]').getAttribute('data-strip-waiting')) === 'runner'));
  state.steps = [step16draft(), step15(), step14()];
  await pickStep(16);
  check('Draft 16: the phase map shows the plan of the draft rules as five nodes to do', await until(async () => (await p.locator('[data-phase-map] [data-phase]').count()) === 5 && (await p.locator('[data-phase-state="todo"]').count()) === 5));
  check('Draft 16: the strip says Now Draft, Next Freeze, Waiting on owner (freeze)', await until(async () => { const t = await p.locator('[data-strip]').innerText(); return /Draft/.test(t) && /Freeze/.test(t) && /owner \(freeze\)/.test(t); }));
  check('Draft 16: the rules card shows the draft rules (a draft chip, the built pool, the plan)', await until(async () => (await p.locator('[data-rules-draft]').count()) === 1 && /built from missions/.test(await p.locator('[data-rules-card]').innerText()) && /Build · Screening A/.test(await p.locator('[data-rules-card]').innerText())));
  check('Draft 16: only Freeze and Abandon are on; Retry, Stop build and Close are off', await until(async () => JSON.stringify(await states()) === JSON.stringify({ freeze: true, retry: false, stop: false, close: false, abandon: true })), JSON.stringify(await states()));
  check('Draft 16: every owner button has a ? help (Freeze, Retry, Stop build, Close, Abandon)', (await Promise.all(['Freeze', 'Retry phase', 'Stop build', 'Close', 'Abandon'].map((t) => p.locator(`[data-owner-actions] button[aria-label="Help: ${t}"]`).count()))).every((c) => c === 1));
  check('Draft 16: a disabled button gives its reason on hover (Retry: no phase has failed)', /No phase has failed/.test((await act('retry').getAttribute('title')) ?? ''));
  check('Badge: the Steps tab shows the number of steps that wait for the owner', await until(async () => /Steps\s*\(1\)/.test(await p.getByRole('tab', { name: /Steps/ }).innerText())), await p.getByRole('tab', { name: /Steps/ }).innerText());
  check('Badge: the list marks the step that waits for the owner', (await p.locator('[data-step="16"] [data-step-attention]').count()) === 1 && (await p.locator('[data-step="15"] [data-step-attention]').count()) === 0);
  check('Badge: the toolbar chip (display only) shows next to the help', (await p.locator('[data-evolve-attention]').count()) === 1);
  check('Steps: the plan card keeps the page on one screen (main does not scroll)', (await fits()) <= 2, String(await fits()));
  await grabText();
  await act('freeze').click();
  check('Freeze (draft rules): the confirmation shows the rules and the help text, word for word', await until(async () => (await p.locator('[data-freeze-draft]').count()) === 1 && (await p.locator('.modal').innerText()).includes('Freezing fixes these rules before any data. They cannot change after the first screening run, or after the pool is pinned.')));
  await grabText();
  await p.locator('[data-freeze-confirm]').click();
  check('Freeze (draft rules): POST freeze carries an empty body (the server freezes the stored rules)', await until(async () => posted.at(-1)?.path === 'freeze' && JSON.stringify(posted.at(-1).body) === '{}'), JSON.stringify(posted.at(-1)));
  check('Freeze (draft rules): "Freeze requested" shows and Freeze is off', await until(async () => (await p.locator('[data-freeze-pending]').count()) === 1 && (await act('freeze').isDisabled())));
  state.conflict = 'The step is not a draft any more.';
  await act('abandon').click();
  await p.locator('[data-act-confirm="abandon"]').click();
  check('Abandon (no build): a refusal shows its fixed 409 text in the confirmation', await until(async () => /The step is not a draft any more\./.test(await p.locator('[data-act-error]').innerText())));
  state.conflict = null;
  await p.keyboard.press('Escape');

  // 6c. a failed phase: Retry
  state.steps = [step17failed(), step16draft(), step15(), step14()];
  await pickStep(17);
  check('Failed 17: the nodes show done, failed (attempt 1, with its fixed reason) and three to do', await until(async () => {
    const t = await p.locator('[data-phase-map]').innerText();
    return (await p.locator('[data-phase-state="done"]').count()) === 1 && (await p.locator('[data-phase-state="failed"]').count()) === 1 && (await p.locator('[data-phase-state="todo"]').count()) === 3 && /The screening phase did not finish\./.test(t) && /attempt 1/.test(t) && /built 118/.test(t);
  }));
  check('Failed 17: the strip says Now Screening A failed, Next Screening B, Waiting on owner (retry or abandon)', await until(async () => { const t = await p.locator('[data-strip]').innerText(); return /Screening A failed/.test(t) && /Screening B/.test(t) && /owner \(retry or abandon\)/.test(t); }));
  check('Failed 17: Retry and Abandon are on; Freeze, Stop build and Close are off', JSON.stringify(await states()) === JSON.stringify({ freeze: false, retry: true, stop: false, close: false, abandon: true }), JSON.stringify(await states()));
  check('Failed 17: the attention chip shows on the plan card', (await p.locator('[data-attention-chip]').count()) === 1 && (await p.locator('[data-phases-card]').getAttribute('data-attention')) === '1');
  await grabText();
  state.conflict = 'This phase cannot be retried now.';
  await act('retry').click();
  check('Retry: it asks first and names the phase and the attempt', await until(async () => /Retry Screening A\?/.test(await p.locator('.modal').innerText()) && /attempt 2 of 3/.test(await p.locator('.modal').innerText())));
  await p.locator('[data-act-confirm="retry"]').click();
  check('Retry: a refusal shows its fixed 409 text', await until(async () => /This phase cannot be retried now\./.test(await p.locator('[data-act-error]').innerText())));
  state.conflict = null;
  await p.locator('[data-act-confirm="retry"]').click();
  check('Retry: POST retry carries the failed phase', await until(async () => posted.at(-1)?.path === 'retry' && JSON.stringify(posted.at(-1).body) === '{"phase":"batchA"}'), JSON.stringify(posted.at(-1)));
  check('Retry filed: the phase stays failed until the runner moves it; Retry is off and says the Retry is filed and waits for the runner', await until(async () => (await p.locator('[data-phase="batchA"]').getAttribute('data-phase-state')) === 'failed'
    && (await act('retry').isDisabled()) && /Retry filed\. It waits for the runner/.test((await act('retry').getAttribute('title')) ?? '')));
  const filedView = async () => ({ line: (await p.locator('[data-retry-waiting="batchA"]').count()) === 1 && /Retry filed\. It waits for the runner/.test(await p.locator('[data-retry-waiting]').innerText()),
    strip: (await p.locator('[data-strip-waiting] b').innerText()).trim(), chip: await p.locator('[data-attention-chip]').count(),
    card: await p.locator('[data-phases-card]').getAttribute('data-attention'), dot: await p.locator('[data-step="17"] [data-step-attention]').count() });
  check('Retry filed: the waiting line shows, the strip waits on the runner, and no "Needs you" chip or list dot is shown for it',
    await until(async () => JSON.stringify(await filedView()) === JSON.stringify({ line: true, strip: 'runner', chip: 0, card: '0', dot: 0 })), JSON.stringify(await filedView()));
  await grabText();
  // the runner claims the request and starts attempt 2: the node runs, Retry stays off, the waiting line goes
  const s17 = state.steps.find((x) => x.number === 17);
  s17.phases = s17.phases.map((x) => { if (x.phase !== 'batchA') return x; const { reason: _r, ...rest } = x; return { ...rest, state: 'running', attempt: 2, at: new Date().toISOString() }; });
  s17.requests = s17.requests.map((r) => (r.phase === 'batchA' ? { ...r, state: 'done' } : r)); s17.waitingOn = 'runner'; s17.attention = false;
  await pickStep(17);
  check('Retry: the node runs again as attempt 2 and Retry is off', await until(async () => (await p.locator('[data-phase="batchA"]').getAttribute('data-phase-state')) === 'running' && (await p.locator('[data-phase="batchA"]').getAttribute('data-attempt')) === '2' && (await act('retry').isDisabled()) && (await p.locator('[data-retry-waiting]').count()) === 0));

  // 6d. a running build: Stop, and Abandon in two presses
  state.steps = [step18building(), step17failed(), step16draft(), step15(), step14()];
  await pickStep(18);
  check('Build 18: the build node is running; Stop build and Abandon are on, Close and Retry off', await until(async () => (await p.locator('[data-phase="build"]').getAttribute('data-phase-state')) === 'running' && JSON.stringify(await states()) === JSON.stringify({ freeze: false, retry: false, stop: true, close: false, abandon: true })), JSON.stringify(await states()));
  check('Build 18: the strip waits on the runner', /runner/.test(await p.locator('[data-strip-waiting]').innerText()));
  await act('abandon').click();
  check('Abandon during a build: the confirmation says a stop is filed first', await until(async () => /files a stop first/.test(await p.locator('.modal').innerText())));
  await p.locator('[data-act-confirm="abandon"]').click();
  check('Abandon during a build: the first press files stop (not close)', await until(async () => posted.at(-1)?.path === 'stop' && JSON.stringify(posted.at(-1).body) === '{}'), JSON.stringify(posted.at(-1)));
  check('Abandon during a build: the button then says "Stopping…" and is off', await until(async () => /Stopping…/.test(await act('abandon').innerText()) && (await act('abandon').isDisabled()) && (await act('stop').isDisabled())));
  await grabText();
  // the phase shows failed (stopped): Abandon is pressed again
  state.steps.find((x) => x.number === 18).phases[0] = { ...state.steps.find((x) => x.number === 18).phases[0], state: 'failed', reason: 'The build was stopped.' };
  state.steps.find((x) => x.number === 18).waitingOn = 'owner-retry';
  state.steps.find((x) => x.number === 18).requests = [];
  await pickStep(18);
  check('Abandon after the stop: with the phase failed, Abandon is on again', await until(async () => !(await act('abandon').isDisabled()) && /Abandon/.test(await act('abandon').innerText())));
  await act('abandon').click();
  await p.locator('[data-act-confirm="abandon"]').click();
  check('Abandon after the stop: the second press files close with outcome abandoned', await until(async () => posted.at(-1)?.path === 'close' && JSON.stringify(posted.at(-1).body) === '{"outcome":"abandoned"}'), JSON.stringify(posted.at(-1)));
  check('Abandon after the stop: the step shows Abandoned and every owner button is off', await until(async () => (await p.locator('[data-step-head="18"] [data-step-state="abandoned"]').count()) === 1 && Object.values(await states()).every((v) => !v)));

  // 6e. a ready step: Close, and the F4 and F6 texts as markdown
  state.steps = [step19ready(), step18building(), step17failed(), step16draft(), step15(), step14()];
  await pickStep(19);
  check('Ready 19: five nodes done; the strip waits on owner (close); Close and Abandon are on', await until(async () => (await p.locator('[data-phase-state="done"]').count()) === 5 && /owner \(close\)/.test(await p.locator('[data-strip]').innerText()) && JSON.stringify(await states()) === JSON.stringify({ freeze: false, retry: false, stop: false, close: true, abandon: true })), JSON.stringify(await states()));
  await p.locator('[data-fn-text-btn="F6"]').click();
  check('Result text: the F6 text is rendered as markdown (heading, bold, list)', await until(async () => { const t = p.locator('[data-fn-text="F6"]'); return (await t.locator('h3').count()) === 1 && (await t.locator('strong').count()) === 1 && (await t.locator('li').count()) === 2; }));
  await grabText();
  await p.locator('[data-fn-text-btn="F4"]').click();
  check('Review text: the F4 text is rendered as markdown (heading, code)', await until(async () => { const t = p.locator('[data-fn-text="F4"]'); return (await t.locator('h4').count()) === 1 && (await t.locator('code').count()) === 1; }));
  await grabText();
  check('Run F6 files kind result', await (async () => { await p.locator('[data-run="F6"]').click(); return until(async () => JSON.stringify(posted.at(-1)?.body) === '{"fn":"F6","kind":"result"}'); })(), JSON.stringify(posted.at(-1)));
  await act('close').click();
  check('Close: it asks first', await until(async () => /Close this step\?/.test(await p.locator('.modal').innerText())));
  await p.locator('[data-act-confirm="close"]').click();
  check('Close: POST close carries outcome closed', await until(async () => posted.at(-1)?.path === 'close' && JSON.stringify(posted.at(-1).body) === '{"outcome":"closed"}'), JSON.stringify(posted.at(-1)));
  check('Close: the step shows Closed and every owner button is off', await until(async () => (await p.locator('[data-step-head="19"] [data-step-state="closed"]').count()) === 1 && Object.values(await states()).every((v) => !v)));

  // 6f. the New step form
  state.steps = [step19ready(), step18building(), step17failed(), step16draft(), step15(), step14()];
  await goto('/evolve?tab=steps');
  await p.waitForSelector('[data-new-step]', { timeout: 15000 });
  await p.locator('[data-new-step]').click();
  const form = p.locator('[data-step-form]');
  await form.waitFor({ timeout: 5000 });
  check('Form: the number is the next free one (20)', (await p.locator('[data-draft-number]').inputValue()) === '20');
  check('Form: the plan toggles are in the fixed order and Build follows the pool source', (await p.locator('[data-phase-toggle]').evaluateAll((els) => els.map((e) => e.getAttribute('data-phase-toggle')).join(','))) === 'build,batchA,batchB,select,report' && (await p.locator('[data-phase-toggle="build"]').getAttribute('aria-pressed')) === 'false' && (await p.locator('[data-phase-toggle="build"]').isDisabled()));
  const rng = async (f) => `${await p.locator(`[data-rule="${f}"]`).getAttribute('min')}-${await p.locator(`[data-rule="${f}"]`).getAttribute('max')}`;
  check('Form: every numeric rule carries the contract range as min and max', (await Promise.all([['screening.maxResults', '3-20'], ['screening.earlyStopSame', '3-20'], ['screening.batchBResults', '0-12'], ['screening.capMin', '1-2000'], ['screening.dailyCapMin', '1-1440'], ['select.trainSize', '8-24'], ['calibration.trainRuns', '8-32'], ['reviews.perDay', '0-10']].map(async ([f, r]) => (await rng(f)) === r))).every(Boolean));
  check('Form: Save is off while a field is missing, and the first problem is named', await until(async () => (await p.locator('[data-draft-save]').isDisabled()) && /Not valid at the bench base/.test(await p.locator('[data-form-invalid]').innerText())));
  await p.getByRole('radio', { name: 'Built from missions' }).click();
  check('Form: the built pool turns Build on and "count earlier runs" off', await until(async () => (await p.locator('[data-phase-toggle="build"]').getAttribute('aria-pressed')) === 'true' && (await p.locator('[data-count-earlier]').isDisabled()) && !(await p.locator('[data-count-earlier]').isChecked())));
  check('Form: the built pool carries the candidate and mission ranges (1-400, 1-999999)', (await rng('pool.build.maxCandidates')) === '1-400' && (await rng('pool.build.missionFrom')) === '1-999999');
  await p.locator('[data-draft-title]').fill('Measure the new pool');
  await p.locator('[data-draft-goal]').fill('Measure a candidate against the rules.');
  await p.locator('[data-draft-design]').fill('# Design\n\nPhases of a measuring plan.');
  await p.locator('[data-rule="pool.build.base"]').fill('b'.repeat(40));
  await p.locator('[data-rule="pool.build.missionFrom"]').fill('4');
  await p.locator('[data-rule="pool.build.missionTo"]').fill('9');
  await p.locator('[data-rule="pool.build.maxCandidates"]').fill('120');
  check('Form: a missing current set base keeps Save off', await until(async () => (await p.locator('[data-draft-save]').isDisabled()) && /current set base/.test(await p.locator('[data-form-invalid]').innerText())));
  await p.locator('[data-rule="select.currentSet.base"]').fill('c'.repeat(40));
  await p.locator('[data-rule="screening.maxResults"]').fill('99');
  check('Form: a number out of its range names the field and keeps Save off', await until(async () => (await p.locator('[data-draft-save]').isDisabled()) && /screening\.maxResults/.test(await p.locator('[data-form-invalid]').innerText())));
  await p.locator('[data-rule="screening.maxResults"]').fill('9');
  await p.locator('[data-phase-toggle="batchB"]').click();
  await p.locator('[data-phase-toggle="select"]').click();
  check('Form: leaving out Screening B and Selection updates the plan line', await until(async () => /Build → Screening A → Report/.test(await p.locator('[data-plan-line]').innerText())));
  await p.locator('[data-phase-toggle="batchB"]').click();
  await p.locator('[data-phase-toggle="select"]').click();
  check('Form: with every field valid Save is on', await until(async () => !(await p.locator('[data-draft-save]').isDisabled()) && (await p.locator('[data-form-invalid]').count()) === 0));
  await grabText();
  await p.locator('[data-draft-save]').click();
  const wantRules = rules2({ pool: { source: 'build', build: { base: 'b'.repeat(40), missionFrom: 4, missionTo: 9, excludeCommitted: true, maxCandidates: 120 } }, select: { pickLow: 0.2, pickHigh: 0.85, trainSize: 16, powerBound: 0.5, currentSet: { version: 1, base: 'c'.repeat(40) } } });
  check('Form: PUT /evolve/steps/20 carries the title, the goal, the design and the draft rules', await until(async () => { const l = posted.at(-1); return l?.method === 'PUT' && l.n === 20 && l.body.title === 'Measure the new pool' && l.body.goal === 'Measure a candidate against the rules.' && l.body.designMd.startsWith('# Design') && canon(l.body.rules) === canon(wantRules); }), JSON.stringify(posted.at(-1)?.body?.rules)?.slice(0, 200));
  check('Form: the new draft is selected and shows its rules and the plan', await until(async () => (await p.locator('[data-step-head="20"]').count()) === 1 && (await p.locator('[data-phase-map] [data-phase]').count()) === 5 && /120/.test(await p.locator('[data-rules-card]').innerText())));
  await p.locator('[data-edit-draft]').click();
  check('Form: Edit draft shows the saved rules again (round trip)', await until(async () => (await p.locator('[data-rule="pool.build.missionTo"]').inputValue()) === '9' && (await p.locator('[data-rule="pool.build.maxCandidates"]').inputValue()) === '120' && (await p.locator('[data-rule="select.currentSet.base"]').inputValue()) === 'c'.repeat(40) && (await p.locator('[data-phase-toggle="select"]').getAttribute('aria-pressed')) === 'true' && (await p.locator('[data-draft-number]').isDisabled())));
  await p.keyboard.press('Escape');
  await grabText();

  // 7. 403 handling: the API answers 403
  state.status = 403;
  await goto('/evolve?tab=steps');
  check('403: the Steps tab shows the access message, no alert and no list', await until(async () => /Administrator access is required/.test(await p.locator('main').innerText()) && (await p.locator('[data-steps-list]').count()) === 0 && (await p.locator('[data-steps-error]').count()) === 0, 15000));
  state.status = 200;

  // 8. a real member: the server answers 403, the page never shows the Steps panel
  const mctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await mctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); } catch { /* ignore */ } });
  const join = await mctx.request.post(base + '/api/v1/auth/connect', { data: { name: 'Mira', password: 'script-pass-2', device: { name: 'Chrome on Linux (member)', kind: 'desktop', browser: 'Chrome' } } });
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf;
  const users = (await (await p.request.get(base + '/api/v1/users')).json()).users ?? [];
  const mira = users.find((x) => x.name === 'Mira');
  const appr = mira ? await p.request.post(base + `/api/v1/users/${mira.id}/approve`, { headers: { 'x-csrf': csrf }, data: {} }) : null;
  const waited = await mctx.request.get(base + '/api/v1/auth/wait');
  check('Member: Mira joined and was approved as a member', [200, 202].includes(join.status()) && (appr?.status() ?? 0) === 200 && waited.status() === 200, `${join.status()} ${appr?.status()} ${waited.status()}`);
  const mp = await mctx.newPage();
  mp.on('pageerror', (e) => errors.push(e.message));
  const g = await mp.request.get(base + '/api/v1/evolve/steps');
  check('Member: GET /evolve/steps is 403', g.status() === 403, String(g.status()));
  const fr = await mp.request.post(base + '/api/v1/evolve/steps/15/freeze', { data: { rules } });
  check('Member: POST /evolve/steps/15/freeze is refused (403 or 401)', fr.status() === 403 || fr.status() === 401, String(fr.status()));
  await mp.goto(base + '/evolve?tab=steps', { waitUntil: 'domcontentloaded' }); await settle(mp);
  await mp.waitForTimeout(500);
  check('Member: the page shows no Steps list and no rules', (await mp.locator('[data-steps-list]').count()) === 0 && (await mp.locator('[data-rules-card]').count()) === 0);
  check('Member: no owner button is on the page', (await mp.locator('[data-owner-actions]').count()) === 0 && (await mp.locator('[data-act]').count()) === 0);
  for (const [path, data] of [['retry', { phase: 'batchA' }], ['stop', {}], ['close', { outcome: 'closed' }]]) {
    const r = await mp.request.post(base + `/api/v1/evolve/steps/15/${path}`, { data });
    check(`Member: POST /evolve/steps/15/${path} is refused (403 or 401)`, r.status() === 403 || r.status() === 401, String(r.status()));
  }
  // an administrator who is not the owner sees the plan and the form's New button, and no owner button (the owner is the first administrator)
  const promo = mira ? await p.request.patch(base + `/api/v1/users/${mira.id}`, { headers: { 'x-csrf': csrf }, data: { role: 'admin' } }) : null;
  check('Admin: Mira was made an administrator (not the owner)', (promo?.status() ?? 0) === 200, String(promo?.status()));
  state.steps = [step16draft(), step17failed(), step15(), step14()];
  // the page boots from /me: wait until the server reports the new role before opening it; every /me answer of the navigation is kept for a failure
  const meNow = async () => { const r = await mp.request.get(base + '/api/v1/me'); return { status: r.status(), role: r.status() === 200 ? (await r.json()).me?.account?.role ?? null : null }; };
  check('Admin: /me reports the administrator role before the page opens', await until(async () => (await meNow()).role === 'admin', 10000));
  const meSeen = [];
  mp.on('response', (r) => { if (/\/api\/v1\/me(\?|$)/.test(r.url())) meSeen.push(r.status()); });
  mp.on('requestfailed', (r) => { if (/\/api\/v1\/me(\?|$)/.test(r.url())) meSeen.push('failed'); });
  await mp.route(stepsRe, stub);
  await mp.goto(base + '/evolve?tab=steps', { waitUntil: 'domcontentloaded' }); await settle(mp);
  const listed = await until(async () => (await mp.locator('[data-steps-list]').count()) === 1 && (await mp.locator('[data-phases-card]').count()) === 1, 15000);
  let why = '';
  if (!listed) {
    const shot = joinPath(process.env.OUT || tmpdir(), 'evolve-steps-admin-failure.png');
    await mp.screenshot({ path: shot }).catch(() => {});
    const main = (await mp.locator('main').innerText().catch(() => '(no main)')).replace(/\s+/g, ' ').slice(0, 300);
    why = `main: ${main} | /me during the navigation: ${JSON.stringify(meSeen)} | /me now: ${JSON.stringify(await meNow().catch(() => null))} | screenshot: ${shot}`;
  }
  check('Admin (not the owner): the Steps tab shows the list and the plan card', listed, why);
  check('Admin (not the owner): no owner button, no attention badge, New is available', (await mp.locator('[data-owner-actions]').count()) === 0 && (await mp.locator('[data-freeze]').count()) === 0 && (await mp.locator('[data-evolve-attention]').count()) === 0 && (await mp.locator('[data-step-attention]').count()) === 0 && (await mp.locator('[data-new-step]').count()) === 1);
  // the list is newest first, so the failed step 17 is selected: its strip names the owner's retry; the draft 16 names the owner's freeze
  if (listed) await mp.locator('[data-step="16"]').click({ timeout: 10000 });
  check('Admin (not the owner): the strip still says who the step waits for', await until(async () => { const t = (await mp.locator('[data-strip]').innerText()).replace(/\s+/g, ' '); return /owner \(freeze\)/.test(t) && /now draft next freeze/i.test(t); }), (await mp.locator('[data-strip]').innerText().catch(() => '')).replace(/\s+/g, ' '));
  seenText.push(await mp.evaluate(() => document.body.innerText).catch(() => ''));
  const demo = mira ? await p.request.patch(base + `/api/v1/users/${mira.id}`, { headers: { 'x-csrf': csrf }, data: { role: 'member' } }) : null;
  check('Admin: Mira is a member again (the database stays as found)', (demo?.status() ?? 0) === 200, String(demo?.status()));
  await mctx.close();

  // 9. nothing from the forbidden list appears on any page state seen
  const all = seenText.join('\n');
  const hit = forbidden.filter((s) => all.includes(s)).length;
  check(`no forbidden string on the page (${forbidden.length} listed${forbidden.length ? '' : ': FORBIDDEN_FILE not given'})`, hit === 0, `${hit} found`);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
