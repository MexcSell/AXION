// api mode, evolution step 15 (Task 11): the Steps tab of the Evolution page (S15-R3, R7, R8).
// The data is stubbed at the network (synthetic steps, no task content: the benchmark stays out of the page); the real server answers the
// member's 403 and the owner check. An administrator (the first account, so the owner) then sees:
//  - Evolution › Steps: the list (a frozen step 15 and a draft step 14 whose design waits for the scrub), the selected step's rules with the
//    first 12 hex of the hash, the freeze time and who froze it, the function timeline F1..F6 with the newest event's numbers, the go-live
//    card, a ? help on each card; the page fits one screen at 1440x900;
//  - the go-live line in a monospace box, a copy button that puts the line on the clipboard, a red "stale" badge only when golive.stale;
//  - Run F3 asks for the base and n and files {fn:'F3', base, n}; Run F5 files {fn:'F5'}; a pending request shows as "requested";
//  - Freeze: the confirmation names the first 12 hex of the rules' hash (computed here the way the server does), the request carries the
//    edited rules, and the card shows "Freeze requested" until the rules appear; a draft whose design waits for the scrub says so, and Freeze is off;
//  - a 403 from the API shows the access message (and a real member never sees the tab); no page errors;
//  - the page text contains no string of the FORBIDDEN_FILE list (one per line; the controller supplies it).
// Run: ./scripts/api-e2e.sh api-evolve-steps.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
  ...over,
});
const step14 = () => ({ number: 14, title: 'Waiting for the scrub', goal: '', state: 'draft', designMd: null, designState: 'pending-scrub', rules: null, events: [], requests: [], golive: null });
let state = { steps: [step15(), step14()], status: 200 };
const posted = [];

const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
const fits = () => p.evaluate(() => { const m = document.querySelector('main'); return m ? m.scrollHeight - m.clientHeight : 999; });
const grabText = async () => { seenText.push(await p.evaluate(() => document.body.innerText).catch(() => '')); };
const stepsRe = /\/api\/v1\/evolve\/steps(\/(\d+))?(\/(freeze|requests))?(\?|$)/;
await p.route(stepsRe, async (route) => {
  const req = route.request();
  const m = stepsRe.exec(req.url());
  const n = m?.[2] ? Number(m[2]) : null;
  const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  if (state.status !== 200) return json(state.status, { code: 'FORBIDDEN', message: 'Administrator access is required.' });
  if (req.method() === 'GET') return n == null ? json(200, state.steps) : (state.steps.find((s) => s.number === n) ? json(200, state.steps.find((s) => s.number === n)) : json(404, { code: 'NOT_FOUND', message: 'No such step.' }));
  const body = req.postDataJSON();
  posted.push({ path: m?.[4], n, body });
  const cur = state.steps.find((s) => s.number === n);
  if (m?.[4] === 'freeze') cur.requests = [{ id: 'r1', fn: 'F1', state: 'pending', reason: null, at: new Date().toISOString() }, ...cur.requests];
  if (m?.[4] === 'requests') cur.requests = [{ id: 'r' + posted.length, fn: body.fn, state: 'pending', reason: null, at: new Date().toISOString() }, ...cur.requests];
  return json(200, cur);
});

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
  check('Help: every card has a ? (steps tab, list, design, rules, freeze, functions, go-live)', (await Promise.all(['evolve.steps', 'evolve.steps.list', 'evolve.steps.design', 'evolve.steps.rules', 'evolve.steps.freeze', 'evolve.steps.functions', 'evolve.steps.golive'].map((k) => p.locator(`[data-help-key="${k}"]`).count()))).every((c) => c >= 1));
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

  // 5. Freeze (the owner): the confirmation names the first 12 hex of the hash of the rules typed
  await goto('/evolve?tab=steps');
  await p.waitForSelector('[data-freeze]', { timeout: 15000 });
  check('Freeze: the owner (the first administrator) can press Freeze', await until(async () => !(await p.locator('[data-freeze]').isDisabled())));
  await p.locator('[data-freeze]').click();
  const edited = structuredClone(rules); edited.screening.capMin = 601;
  const want = sha(edited).slice(0, 12);
  const ta = p.locator('[data-rules-json]');
  await ta.waitFor({ timeout: 5000 });
  check('Freeze: the form starts from the current rules; with them unchanged Freeze is off', await until(async () => (await p.locator('[data-freeze-hash]').innerText()).includes(HASH.slice(0, 12)) && (await p.locator('[data-freeze-confirm]').isDisabled())));
  await ta.fill(JSON.stringify(edited, null, 2));
  check('Freeze: the confirmation names the first 12 hex of the edited rules\' hash', await until(async () => (await p.locator('[data-freeze-confirm]').innerText()).includes(want) && (await p.locator('[data-freeze-hash] code').innerText()) === want), want);
  await ta.fill('{"schema":1}');
  check('Freeze: invalid rules name the field and disable Freeze', await until(async () => /Not valid at/.test(await p.locator('[data-freeze-hash]').innerText()) && (await p.locator('[data-freeze-confirm]').isDisabled())));
  await ta.fill(JSON.stringify(edited, null, 2));
  await p.locator('[data-freeze-confirm]').click();
  check('Freeze: the request carries the edited rules', await until(async () => posted.at(-1)?.path === 'freeze' && sha(posted.at(-1).body.rules) === sha(edited)), JSON.stringify(posted.at(-1))?.slice(0, 120));
  check('Freeze: the card shows "Freeze requested — the runner records it within a minute"', await until(async () => /Freeze requested — the runner records it within a minute/.test(await p.locator('[data-freeze-pending]').innerText()), 8000));
  check('Freeze: Freeze is off while the request is open', await p.locator('[data-freeze]').isDisabled());
  await grabText();

  // 6. a draft whose design waits for the scrub
  state.steps = [step15(), step14()];
  await goto('/evolve?tab=steps');
  await p.locator('[data-step="14"]').click();
  check('Draft: a design waiting for the scrub says so (no text shown)', await until(async () => (await p.locator('[data-design-hidden]').count()) === 1 && /waiting for the scrub/i.test(await p.locator('[data-design-hidden]').innerText())));
  check('Draft: its Freeze is off', await p.locator('[data-freeze]').isDisabled());
  check('Draft: it can be edited (Edit draft)', (await p.locator('[data-edit-draft]').count()) === 1);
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
