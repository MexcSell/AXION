// api mode, evolution step 6 (Task 6): the outcome check and the daily chat check in Settings › Evolution and on the Evolution page.
// The e2e-only harness server/src/cli/e2e-outcome-fixture.ts (Task 5, C4; it refuses any database that is not axion_e2e*) is given this
// script's own five improve missions (DEMO missions are hidden) and seeds, in that order: kept, reverted (rule slower, its revert is the
// fifth mission, filed by the outcome check and waiting for the owner), skipped and error (each a live change with a Changes row and an
// outcome record), plus a runner status with the 7-day `outcomes` counts and the `chat` check (a 14-day series, the last run's 9 judged
// answers). It prints one JSON line { tenant, missions: [{id, commit, verdict, revert}], outcomes, chat }: every expected value below
// comes from that output. e2e-strategy-fixture.ts loads a full Strategy section too. An administrator sees:
//  - Settings › Evolution: an "Outcome check" and a "Daily chat check" switch (each name = its visible label) with a ? help, both off by
//    default (S6-R7); each turns on, is stored and stays on after a reload; a failed save shows inline (role=alert, Retry); the page fits one
//    screen at 1440×900 off, on, and on with a paused loop and the longest pause reason;
//  - Evolution › Scorecard (real fixture data): "Outcomes (7 days): N kept · M reverted · K error · L skipped" (the design §4.7 words, plus the skipped count) read as a 4-item list with a ?
//    help (the counts come from the outcome log, so no "from recent runner history" note), and the page fits 1440×900 with the full Strategy
//    section; with the check off the counts get an "Outcome check off" tag, and with nothing counted the line says only that (no zeros);
//  - Evolution › Changes: each seeded chip (kept, reverted, skipped, error) with the deciding numbers, and "Revert waiting for your approval"
//    on the reverted change (S6-R14); the chips' looks from a mocked scorecard (kept green, reverted amber, error / skipped grey);
//  - Evolution › Chat quality: the score trend (14 days, a gap for a day without a score) and the last run's 9 judged answers; an older status
//    (no `chat`, no `outcomes`) shows no line and no tab content; every tab fits 1440×900 (a long Changes list scrolls in its own region);
//  - a failed scorecard load shows a role=alert with Retry on each tab, and the Retry click itself re-reads (the failure holds until then).
// Run: ./scripts/api-e2e.sh api-evolve-outcomes.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { resolveBase } from './_base.mjs';
// _session.mjs reads DATA_MODE when it loads: this script is always an api-mode script, run by name or as a full command
process.env.DATA_MODE = 'api';
const { signIn, settle } = await import('./_session.mjs');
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
const fits = () => p.evaluate(() => { const m = document.querySelector('main'); return m ? m.scrollHeight - m.clientHeight : 999; });
const text = async (loc) => ((await loc.first().textContent({ timeout: 2000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
const LINE = (o) => `Outcomes (7 days): ${o.kept} kept · ${o.reverted} reverted · ${o.error} error · ${o.skipped} skipped`;
const LABEL = { kept: 'Outcome kept', reverted: 'Outcome reverted', skipped: 'Check skipped', error: 'Check error' };
const TONE = { kept: 'good', reverted: 'warn', skipped: 'grey', error: 'grey' };
const WAITING = 'Revert waiting for your approval';
/** the visible line: its heading, then the list items joined the way the CSS separators show them */
const lineText = (loc) => loc.first().evaluate((el) => {
  const h = el.querySelector('.evo-outcomes-h')?.textContent?.trim() ?? '';
  const items = [...el.querySelectorAll('[data-outcomes-line] > li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
  return items.length ? `${h} ${items.join(' · ')}` : h;
}, null, { timeout: 2000 }).catch(() => '');
const sameCounts = (a, b) => !!a && !!b && ['kept', 'reverted', 'error', 'skipped', 'sinceDays'].every((k) => a[k] === b[k]);
const run = (file, args = []) => {
  const out = execFileSync('node', ['--env-file=.env', '--import', 'tsx', `src/cli/${file}`, ...args], {
    cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60000,
  });
  return JSON.parse(out.trim().split('\n').pop());
};
/** the bottom edge of the last Settings panel (a clipped panel does not show in main's scrollHeight) */
const setBottom = () => p.evaluate(() => { const r = document.querySelector('.evo-set'); return r ? Math.max(...[...r.querySelectorAll('.panel, section')].map((e) => e.getBoundingClientRect().bottom)) : 9999; });
const shot = async (name) => { try { await p.screenshot({ path: `${process.env.OUT ?? '/tmp'}/outcomes-${name}.png` }); } catch { /* optional */ } };

try {
  // 0. this script's own improve missions (an administrator's "Improve AXION itself"), given their outcome records by the fixture (e2e
  // database only: four live changes and the fifth as the revert of the second), and the strategy fixture's full Strategy section
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const csrf = me.me?.csrf;
  const own = [];
  for (let i = 1; i <= 5; i++) {
    const r = await p.request.post(base + '/api/v1/missions', { data: { text: `Outcome check change ${i}.`, files: [], shared: false, improve: true }, headers: { 'x-csrf': csrf, 'idempotency-key': `evolve-outcome-${i}-${Date.now()}` } });
    const body = await r.json().catch(() => ({}));
    if (body.mission?.id) own.push(body.mission.id);
    else check(`improve mission ${i} was created`, false, `${r.status()} ${JSON.stringify(body).slice(0, 160)}`);
  }
  check('five improve missions of this script were created', own.length === 5, JSON.stringify(own));
  let fx = null;
  try { fx = run('e2e-outcome-fixture.ts', own); } catch (e) { check('the outcome fixture ran', false, String(e.message ?? e).split('\n')[0]); }
  try { run('e2e-strategy-fixture.ts'); } catch (e) { check('the strategy fixture ran', false, String(e.message ?? e).split('\n')[0]); }
  const seeded = Array.isArray(fx?.missions) ? fx.missions : [];
  check('the outcome fixture seeded the four missions in order kept, reverted, skipped, error', seeded.length === 4 && seeded.every((m, i) => m.id === own[i] && m.commit) && seeded.map((m) => m.verdict).join() === 'kept,reverted,skipped,error', JSON.stringify(fx).slice(0, 300));
  const expected = fx?.outcomes ?? null;
  const slow = seeded.find((m) => m.verdict === 'reverted') ?? null;
  const revertId = own[4];
  check('the fixture filed the fifth mission as the revert of the reverted change', !!slow && slow.revert === revertId, JSON.stringify(slow));

  // the API carries what the fixture printed
  const sc = await get('/evolve/scorecard?days=14');
  check('GET /evolve/scorecard: runner.outcomes equals the fixture\'s counts', sc.status === 200 && sameCounts(sc.body?.runner?.outcomes, expected), `${sc.status} ${JSON.stringify(sc.body?.runner?.outcomes)} vs ${JSON.stringify(expected)}`);
  const series = sc.body?.runner?.chat?.series ?? [];
  check('GET /evolve/scorecard: runner.chat has the series and the last run\'s 9 answers', series.length === 14 && sc.body?.runner?.chat?.last?.answers?.length === 9, `${series.length} / ${sc.body?.runner?.chat?.last?.answers?.length}`);
  for (const m of seeded) {
    const row = (sc.body?.changes ?? []).find((c) => c.mission === m.id) ?? null;
    check(`GET /evolve/scorecard: ${m.id} has its live row with outcomeCheck ${m.verdict}`, !!row && row.commit === m.commit && row.outcomeCheck?.verdict === m.verdict, JSON.stringify(row?.outcomeCheck ?? null));
  }
  const slowRow = (sc.body?.changes ?? []).find((c) => c.mission === slow?.id) ?? null;
  check('GET /evolve/scorecard: the reverted row\'s revert is by the outcome check and needs the owner (T5-N1)', slowRow?.revert?.mission === revertId && slowRow.revert.by === 'outcome' && slowRow.revert.state === 'needs_owner', JSON.stringify(slowRow?.revert));

  // 1. Settings › Evolution: the two switches, off by default (S6-R7), stored, kept after a reload; the fit in every state
  const s0 = await get('/evolve/settings');
  check('GET /evolve/settings: outcomeEnabled and chatCheckEnabled are false by default', s0.status === 200 && s0.body?.settings?.outcomeEnabled === false && s0.body?.settings?.chatCheckEnabled === false, JSON.stringify([s0.body?.settings?.outcomeEnabled, s0.body?.settings?.chatCheckEnabled]));
  await goto('/settings?tab=evolution');
  const SW = [
    { key: 'outcomeEnabled', scope: 'outcome', name: 'Outcome check', label: 'Outcome check of live changes', labelId: 'evo-outcome-l', descId: 'evo-outcome-d', helpKey: 'settings.evolution.outcome', on: /measures the journeys and the chat/, failOff: /Turning the Outcome check off failed/ },
    { key: 'chatCheckEnabled', scope: 'chatcheck', name: 'Daily chat check', label: 'Daily chat check of AI Chat', labelId: 'evo-chatcheck-l', descId: 'evo-chatcheck-d', helpKey: 'settings.evolution.chatcheck', on: /3 personas ask 3 questions/, failOff: /Turning the Daily chat check off failed/ },
  ];
  const sw = (s) => p.getByRole('switch', { name: s.name });
  check('Settings: both switches render', await until(async () => (await sw(SW[0]).count()) === 1 && (await sw(SW[1]).count()) === 1, 15000));
  check('Settings: the Strategy select is loaded (strategy fixture)', await until(async () => (await p.locator('#evo-strategy-select option').count()) >= 2, 10000));
  for (const s of SW) {
    check(`Settings: the ${s.name} switch's accessible name is its visible label`, (await p.getByRole('switch', { name: s.label, exact: true }).count()) === 1 && (await text(p.locator(`#${s.labelId}`))) === s.label);
    check(`Settings: the ${s.name} panel has a ? help`, (await p.locator(`[data-help-key="${s.helpKey}"]`).count()) === 1);
    check(`Settings: the ${s.name} switch is off by default`, (await sw(s).getAttribute('aria-checked')) === 'false');
  }
  check('Settings: the page fits one screen at 1440×900 (both off)', (await fits()) <= 2 && (await setBottom()) <= 900, `${await fits()} / ${Math.round(await setBottom())}`);
  await shot('settings-off');
  for (const s of SW) {
    await sw(s).click();
    check(`Settings: the ${s.name} switch turns on`, await until(async () => (await sw(s).getAttribute('aria-checked')) === 'true'));
    check(`Settings: the server stored ${s.key} = true`, await until(async () => (await get('/evolve/settings')).body?.settings?.[s.key] === true));
    check(`Settings: the ${s.name} on text explains what it does`, s.on.test(await text(p.locator(`#${s.descId}`))), await text(p.locator(`#${s.descId}`)));
  }
  check('Settings: the other switch is untouched by the first (both stored separately)', (await get('/evolve/settings')).body?.settings?.outcomeEnabled === true);
  check('Settings: the page fits one screen at 1440×900 (both on, the longer texts)', (await fits()) <= 2 && (await setBottom()) <= 900, `${await fits()} / ${Math.round(await setBottom())}`);
  await shot('settings-on');
  await goto('/settings?tab=evolution');
  check('Settings: after a reload both switches are still on', await until(async () => (await sw(SW[0]).getAttribute('aria-checked')) === 'true' && (await sw(SW[1]).getAttribute('aria-checked')) === 'true', 15000));

  // the tallest state: the loop paused with the longest reason and a paused runner, both switches on
  const setRe = /\/api\/v1\/evolve\/settings(\?|$)/;
  const reason = 'Checking last night\'s rollback of the missions list change before anything else goes live; the outcome check found a slowdown worth a closer look today.'.padEnd(200, '.').slice(0, 200);
  await p.route(setRe, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const j = await res.json();
    j.settings = { ...j.settings, paused: true, pauseReason: reason, attackerEnabled: true, selfImproveEnabled: true, ideasEnabled: true };
    j.runner = { ...(j.runner ?? {}), at: new Date().toISOString(), paused: 'quota: usage limit reached on Claude 1', quotaUntil: new Date().toISOString(), streak: 1, changesToday: 3,
      limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true }, blockedAreas: ['server'], lastIdeaAt: null };
    return route.fulfill({ response: res, json: j });
  });
  await goto('/settings?tab=evolution');
  check('Settings (paused, longest reason, everything on): rendered', await until(async () => (await p.locator('[data-paused="1"]').count()) >= 1 && (await sw(SW[0]).getAttribute('aria-checked')) === 'true', 15000));
  check('Settings (paused, longest reason, everything on): the page fits one screen at 1440×900', (await fits()) <= 2 && (await setBottom()) <= 900, `${await fits()} / ${Math.round(await setBottom())}`);
  await shot('settings-tall');
  await p.unroute(setRe).catch(() => {});

  // a failed save shows inline in the switch's own panel (role=alert) with Retry, besides the toast; the failure holds until the Retry click
  for (const s of SW) {
    await goto('/settings?tab=evolution');
    await until(async () => (await sw(s).getAttribute('aria-checked')) === 'true', 15000);
    let putFail = true, puts = 0;
    await p.route(setRe, (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      puts++;
      return putFail ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }) : route.continue();
    });
    await sw(s).click();
    const saveErr = p.locator(`[role=alert][data-save-error="${s.scope}"]`);
    check(`Settings: a failed ${s.name} save shows inline in its panel (role=alert)`, await until(async () => (await saveErr.count()) === 1, 10000) && s.failOff.test(await text(saveErr)), await text(saveErr));
    check(`Settings: after the failed save the ${s.name} switch still shows the stored state (on)`, (await sw(s).getAttribute('aria-checked')) === 'true');
    putFail = false;
    await saveErr.getByRole('button', { name: 'Retry' }).click();
    check(`Settings: Retry sends the ${s.name} save again and the inline error goes away`, await until(async () => (await saveErr.count()) === 0 && (await sw(s).getAttribute('aria-checked')) === 'false', 10000) && puts >= 2, String(puts));
    check(`Settings: the server stored ${s.key} = false after the Retry`, await until(async () => (await get('/evolve/settings')).body?.settings?.[s.key] === false));
    await p.unroute(setRe).catch(() => {});
    await sw(s).click();
    check(`Settings: the ${s.name} switch is on again for the page checks`, await until(async () => (await get('/evolve/settings')).body?.settings?.[s.key] === true));
  }

  // 2. Evolution › Scorecard with the real fixture data: the line, its help, and the fit with the full Strategy section
  await goto('/evolve?tab=scorecard');
  const line = p.locator('[data-outcomes]');
  check('Scorecard: the outcomes line renders', await until(async () => (await line.count()) === 1, 15000));
  if (expected) check('Scorecard: the line reads the fixture\'s counts', (await lineText(line)) === LINE(expected), `"${await lineText(line)}" vs "${LINE(expected)}"`);
  check('Scorecard: the counts are a list of 4 items (no run-together text for screen readers)', (await line.locator('ul[data-outcomes-line] > li').count()) === 4);
  check('Scorecard: the counts come from the outcome log, so no "from recent runner history" note', (await line.locator('[data-outcomes-source]').count()) === 0 && !/recent runner history/.test(await text(line)));
  check('Scorecard: the outcomes line has a ? help', (await line.locator('[data-help-key="evolve.outcomes"]').count()) === 1);
  check('Scorecard: with the check on there is no "Outcome check off" tag', (await line.locator('[data-outcomes-off]').count()) === 0);
  const sec = p.locator('section[data-strategy]');
  check('Scorecard (real data): the Strategy section is loaded (v1 active)', await until(async () => (await sec.locator('[data-active-version]').getAttribute('data-active-version')) === '1', 10000));
  check('Scorecard (real data): the page fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  const realRegion = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Scorecard (real data): no scrolling in the page body', realRegion >= 0 && realRegion <= 2, String(realRegion));
  const rl = await line.boundingBox(), rs = await sec.boundingBox().catch(() => null);
  check('Scorecard (real data): the outcomes line and the Strategy section are on screen', !!rl && !!rs && rl.y + rl.height <= 901 && rs.y + rs.height <= 901, `${rl ? Math.round(rl.y + rl.height) : '-'} / ${rs ? Math.round(rs.y + rs.height) : '-'}`);
  await shot('scorecard');

  // the check off with counts still in the window (the brake may have turned it off): the counts stay, with an "Outcome check off" tag
  const off = await p.request.put(base + '/api/v1/evolve/settings', { data: { outcomeEnabled: false }, headers: { 'x-csrf': csrf } });
  check('PUT /evolve/settings {outcomeEnabled:false} (the page session)', off.status() === 200, String(off.status()));
  await goto('/evolve?tab=scorecard');
  check('Scorecard (check off, counts in the window): the counts stay, with an "Outcome check off" tag', await until(async () => (await line.locator('[data-outcomes-off]').count()) === 1, 15000)
    && (!expected || (await lineText(line)) === LINE(expected)), await text(line));

  // 3. Evolution › Changes: each seeded chip with its deciding numbers; the reverted change says its revert waits for the owner
  await goto('/evolve?tab=changes');
  const rowOf = (m) => p.locator('li.evo-change', { has: p.locator(`a.evo-link[href="/missions/${m}"]`) }).first();
  check('Changes: the seeded changes are listed', await until(async () => (await rowOf(own[0]).count()) === 1, 15000));
  for (const m of seeded) {
    const chip = rowOf(m.id).locator('[data-outcome-check]');
    check(`Changes: ${m.id} shows "${LABEL[m.verdict]}"`, (await chip.getAttribute('data-outcome-check', { timeout: 3000 }).catch(() => null)) === m.verdict && (await text(chip.locator('[data-outcome-label]'))) === LABEL[m.verdict], await text(chip.locator('[data-outcome-label]')));
    check(`Changes: ${m.id}'s chip explains itself without hover (screen-reader text)`, (await chip.locator('.sr-only').count()) === 1 && (await text(chip.locator('.sr-only'))).length > 10);
    const detail = await text(rowOf(m.id).locator('[data-outcome-detail]'));
    check(`Changes: ${m.id} shows the reason in its detail line`, detail.length > 10, detail);
  }
  const slowDetail = await text(rowOf(slow?.id ?? '').locator('[data-outcome-detail]'));
  check('Changes: the reverted change\'s detail shows the rule, the journey and the deciding numbers', /2\.1 times slower/.test(slowDetail) && /slower/.test(slowDetail) && /missions/.test(slowDetail) && /ratio 2\.1/.test(slowDetail) && /delta ?ms 620|delta ms 620/i.test(slowDetail), slowDetail);
  check('Changes: the reverted chip\'s hover shows the deciding numbers', /ratio 2\.1/.test((await rowOf(slow?.id ?? '').locator('[data-outcome-check]').getAttribute('title')) ?? ''));
  const waiting = rowOf(slow?.id ?? '').locator('[data-revert-waiting]');
  check(`Changes: the reverted change shows "${WAITING}"`, (await waiting.count()) === 1 && (await text(waiting)).includes(WAITING), await text(waiting));
  check('Changes: the waiting chip names the revert mission and who filed it', new RegExp(`${revertId}.*outcome check|outcome check.*${revertId}`).test((await waiting.getAttribute('title')) ?? ''), String(await waiting.getAttribute('title')));
  for (const m of seeded.filter((x) => x.id !== slow?.id)) check(`Changes: ${m.id} (${m.verdict}) shows no waiting-revert chip`, (await rowOf(m.id).locator('[data-revert-waiting]').count()) === 0);
  check('Changes: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  await shot('changes');

  // 4. Evolution › Chat quality with the real fixture data: the 14-day trend and the last run's 9 judged answers
  await goto('/evolve?tab=chat-quality');
  const cq = p.locator('[data-chat-quality]');
  check('Chat quality: the tab renders', await until(async () => (await cq.count()) === 1, 15000));
  check('Chat quality: the tab is the third tab of the Evolution page (Steps follows it since step 15)', (await p.getByRole('tab', { name: 'Chat quality' }).count()) === 1 && (await p.getByRole('tab').allTextContents()).map((t) => t.trim()).join() === 'Scorecard,Changes,Chat quality,Steps');
  check('Chat quality: the trend shows the 14 days of the series', (await cq.locator('[data-chat-series] [data-chat-day]').count()) === 14, String(await cq.locator('[data-chat-series] [data-chat-day]').count()));
  const scored = series.filter((s) => s.score !== null);
  check('Chat quality: a day without a score is a gap (one point per scored day)', (await cq.locator('[data-chat-series] [data-chat-point]').count()) === scored.length, `${await cq.locator('[data-chat-series] [data-chat-point]').count()} vs ${scored.length}`);
  check('Chat quality: the last day with failed answers is marked', (await cq.locator('[data-chat-series] [data-chat-day][data-failed]').count()) === series.filter((s) => s.failed > 0).length);
  check('Chat quality: the trend has an accessible description', /Chat score per day/.test((await cq.locator('[data-chat-series]').getAttribute('aria-label')) ?? ''));
  const last = sc.body?.runner?.chat?.last;
  check('Chat quality: the last run\'s score and failed count are shown', /3\.6/.test(await text(cq.locator('[data-chat-last]'))) && /1 failed/.test(await text(cq.locator('[data-chat-last]'))), await text(cq.locator('[data-chat-last]')));
  const answers = cq.locator('[data-chat-answer]');
  check('Chat quality: the last run\'s 9 judged answers are listed', (await answers.count()) === 9, String(await answers.count()));
  const a0 = last?.answers?.[0], aNull = last?.answers?.find((a) => a.score === null);
  check('Chat quality: an answer shows its persona, question, answer, score and why', !!a0 && await (async () => { const t = await text(answers.first()); return t.includes(a0.persona) && t.includes(a0.question) && t.includes(a0.answer) && t.includes(a0.why) && (await answers.first().locator('[data-score]').getAttribute('data-score')) === String(a0.score); })());
  check('Chat quality: the unscored, failed answer reads "no score" and is marked failed', !!aNull && await (async () => { const el = answers.filter({ hasText: aNull.answer }).first(); return /no score/i.test(await text(el)) && (await el.getAttribute('data-failed')) === '1'; })());
  check('Chat quality: the tab has a ? help', (await p.locator('[data-help-key="evolve.chatquality"]').count()) >= 1);
  check('Chat quality: the page fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  const cbox = await cq.boundingBox();
  check('Chat quality: everything is on screen without scrolling', !!cbox && cbox.y + cbox.height <= 901, cbox ? `bottom ${Math.round(cbox.y + cbox.height)}` : 'no box');
  await shot('chat-quality');

  // 5. every chip look, the 30-day series and the longest texts, from a full mocked scorecard (20 changes, a paused runner with every line)
  const now = new Date().toISOString();
  const rec = (verdict, extra = {}) => ({ verdict, reason: `The ${verdict} check's reason.`, at: now, ...extra });
  const mk = (n, outcome, outcomeCheck, revert = null) => ({ commit: `${String(n).padStart(2, '0')}${'a'.repeat(38)}`, at: now, outcome, failedStep: null, mission: `M-9${n}`, title: `Measured change ${n}`, owner: 'Luca', origin: n % 2 ? 'owner' : 'idea',
    testsPassed: 4900 + n, rollbackSeconds: null, thumb: null, revert, canVote: outcome === 'live', attack: null, ...(outcomeCheck === undefined ? {} : { outcomeCheck }) });
  const variants = [
    mk(1, 'live', rec('kept', { numbers: { journeys: 9, maxRatio: 1.04 }, personas: true })),
    mk(2, 'live', rec('reverted', { rule: 'slower', journey: 'missions', numbers: { ratio: 2.1, deltaMs: 620 } }), { mission: 'M-950', by: 'outcome', state: 'needs_owner' }),
    mk(3, 'live', rec('reverted', { rule: 'chat', numbers: { drop: 1.4 } }), { mission: 'M-951', by: 'outcome', state: 'approved' }),
    mk(4, 'live', rec('error')),
    mk(5, 'live', rec('skipped')),
    mk(6, 'live', rec('kept', { personasSkipped: 'cap' })),
    mk(7, 'live', rec('kept', { demo: 'slowdown' })),
    mk(8, 'live', null, { mission: 'M-952', by: 'thumbs', state: 'needs_owner' }),
    mk(9, 'live', null),
    mk(10, 'live'),
  ];
  const longQ = 'Q'.repeat(300), longA = 'A'.repeat(600), longWhy = 'w'.repeat(200);
  const mockAnswers = ['owner', 'member', 'newcomer'].flatMap((persona) => [1, 2, 3].map((turn) => ({ persona, turn, question: longQ, answer: longA, score: turn === 2 ? null : 5, failed: turn === 2, why: longWhy })));
  const mockSeries = Array.from({ length: 30 }, (_, i) => ({ day: new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10), score: i % 7 === 3 ? null : 1 + (i % 5), failed: i % 6 === 0 ? 2 : 0 }));
  const fullRunner = { at: now, paused: 'quota: usage limit reached on Claude 1', quotaUntil: now, streak: 1, changesToday: 3, limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true },
    blockedAreas: ['server', 'evolve', 'web/src/features/mission'], lastIdeaAt: now, attacks: { survived: 12, defect: 3, invalid: 4, error: 2, sinceDays: 7 },
    outcomes: { kept: 12, reverted: 3, error: 4, skipped: 2, sinceDays: 7 }, chat: { series: mockSeries, last: { at: now, score: 3.2, failed: 3, answers: mockAnswers } } };
  const full = {
    days: 14, perDay: Array.from({ length: 14 }, (_, i) => ({ day: new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10), live: i % 3, rolledBack: i % 4 === 0 ? 1 : 0, rejected: i % 5 === 0 ? 2 : 0, needsOwner: 0 })),
    rollback: { count: 3, medianS: 130, maxS: 400 }, tests: Array.from({ length: 8 }, (_, i) => ({ at: now, passed: 4900 + i * 7 })), liveRate7d: 0.6, thumbs: { up: 4, down: 1 },
    changes: [...variants, ...Array.from({ length: 10 }, (_, i) => mk(20 + i, 'live', rec('kept', { numbers: { journeys: 9 } })))], runner: fullRunner,
  };
  const scoreRe = /\/api\/v1\/evolve\/scorecard(\?|$)/;
  let served = full;
  await p.route(scoreRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(served) }) : route.continue()));
  const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
  const bench = (v, t, h) => ({ benchBase: 'b'.repeat(40), trainSolved: t, trainTotal: 12, holdoutSolved: h, holdoutTotal: h == null ? null : 5, engineerSeconds: 1860, runIds: [] });
  const strategies = [
    { version: 3, parentVersion: 1, engineerGuidance: 'Prefer the smallest change; write the browser test first. (v3)', ideaGuidance: 'One small idea.', rationale: 'Ask for the test first.', proposedBy: 'gm', state: 'retired', createdAt: ago(50), decidedAt: ago(48), decisionReason: 'train +2, holdout equal: promoted; later rolled back by an administrator', bench: bench(3, 9, 3), canActivate: true },
    { version: 2, parentVersion: 1, engineerGuidance: 'Refactor freely. (v2)', ideaGuidance: 'One small idea.', rationale: 'Cleaner code first.', proposedBy: 'gm', state: 'refused', createdAt: ago(80), decidedAt: ago(78), decisionReason: 'train +0: not better than v1', bench: bench(2, 7, null), canActivate: false },
    { version: 1, parentVersion: null, engineerGuidance: 'Keep every change small and focused; add a test next to the code it covers.', ideaGuidance: 'One small idea.', rationale: 'The guidance the runner started with.', proposedBy: 'seed', state: 'active', createdAt: ago(120), decidedAt: ago(2), decisionReason: null, bench: bench(1, 7, 3), canActivate: false },
  ];
  const runs = [['e2e-run-v1-train', 1, 'train', 'done', 7, 12, 100, 'manual'], ['e2e-run-v1-holdout', 1, 'holdout', 'done', 3, 5, 99, 'manual'], ['e2e-run-v2-train', 2, 'train', 'done', 7, 12, 79, 'cycle'],
    ['e2e-run-v3-train', 3, 'train', 'done', 9, 12, 49, 'cycle'], ['e2e-run-v3-holdout', 3, 'holdout', 'stopped', 1, 2, 1, 'cycle']]
    .map(([id, v, split, state, solved, total, h, purpose]) => ({ id, strategyVersion: v, split, benchBase: 'b'.repeat(40), state, purpose, solved, total, engineerSeconds: 1500, startedAt: ago(h), endedAt: ago(h - 0.5),
      results: split === 'train' ? Array.from({ length: total }, (_, i) => ({ taskId: `task-${i + 1}`, solved: i < solved, failedStep: i < solved ? null : 'tests', engineerSeconds: 120, filesChanged: 2 })) : null }));
  const stratRe = /\/api\/v1\/evolve\/strategies(\?|$)/, runsRe = /\/api\/v1\/evolve\/bench-runs(\?|$)/;
  const json = (body) => (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }) : route.continue());
  await p.route(stratRe, json(strategies));
  await p.route(runsRe, json(runs));
  await goto('/evolve?tab=scorecard');
  check('Mock: the full scorecard rendered (runner card with its lines)', await until(async () => (await p.locator('.evo-runner[data-paused="1"]').count()) === 1, 15000));
  check('Mock: the line reads "Outcomes (7 days): 12 kept · 3 reverted · 4 error · 2 skipped"', (await lineText(line)) === LINE(fullRunner.outcomes), await lineText(line));
  check('Mock: the attack line is still there beside it', (await p.locator('[data-attacks]').count()) === 1);
  check('Scorecard: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const region = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Scorecard: the scorecard and the Strategy section need no scrolling in the page body', region >= 0 && region <= 2, String(region));
  const lbox = await line.boundingBox();
  check('Scorecard: the outcomes line is on screen without scrolling', !!lbox && lbox.y + lbox.height <= 900 + 1, lbox ? `bottom ${Math.round(lbox.y + lbox.height)}` : 'no box');
  check('Scorecard: the full Strategy section rendered (v1 active, 5 bench runs)', await until(async () => (await sec.locator('[data-active-version]').getAttribute('data-active-version')) === '1' && (await sec.locator('li[data-run]').count()) === 5, 10000));
  check('Scorecard: with the full Strategy section the page still fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  const sbox = await sec.boundingBox().catch(() => null);
  check('Scorecard: the Strategy section is still on screen without scrolling', !!sbox && sbox.y + sbox.height <= 900 + 1, sbox ? `bottom ${Math.round(sbox.y + sbox.height)}` : 'no box');
  await shot('scorecard-full');

  await goto('/evolve?tab=changes');
  check('Mock: the Changes list rendered', await until(async () => (await rowOf('M-91').count()) === 1, 15000));
  for (const v of variants.slice(0, 7)) {
    const c = rowOf(v.mission).locator('[data-outcome-check]');
    const o = v.outcomeCheck.verdict;
    const cls = (await c.getAttribute('class', { timeout: 2000 }).catch(() => '')) ?? '';
    const got = await text(c.locator('[data-outcome-label]'));
    check(`Chip ${v.mission} (${o}): "${LABEL[o]}", ${TONE[o]}`, (await c.getAttribute('data-outcome-check', { timeout: 2000 }).catch(() => null)) === o && got === LABEL[o] && cls.split(/\s+/).includes(TONE[o]), `${got} [${cls}]`);
  }
  check('Chip: kept is green, reverted amber, skipped grey (three different computed colours)', await p.evaluate(() => {
    const col = (o) => { const e = document.querySelector(`[data-outcome-check="${o}"]`); return e ? getComputedStyle(e).color : null; };
    const g = col('kept'), w = col('reverted'), x = col('skipped');
    return !!g && !!w && !!x && g !== w && w !== x && g !== x;
  }));
  check('Chip: error and skipped are both grey (the same computed colour)', await p.evaluate(() => {
    const col = (o) => { const e = document.querySelector(`[data-outcome-check="${o}"]`); return e ? getComputedStyle(e).color : null; };
    return col('error') !== null && col('error') === col('skipped');
  }));
  check('Chip: the persona cap and a demo are named in the detail', /personas skipped/i.test(await text(rowOf('M-96').locator('[data-outcome-detail]'))) && /demo/i.test(await text(rowOf('M-97').locator('[data-outcome-detail]'))), `${await text(rowOf('M-96').locator('[data-outcome-detail]'))} | ${await text(rowOf('M-97').locator('[data-outcome-detail]'))}`);
  check('Chip: a revert in state needs_owner shows the waiting chip, an approved one does not', (await rowOf('M-92').locator('[data-revert-waiting]').count()) === 1 && (await rowOf('M-93').locator('[data-revert-waiting]').count()) === 0);
  check('Chip: a thumbs revert waiting for the owner shows the waiting chip too (S6-R14)', (await rowOf('M-98').locator('[data-revert-waiting]').count()) === 1 && /thumbs/.test((await rowOf('M-98').locator('[data-revert-waiting]').getAttribute('title')) ?? ''));
  check('Chip: a change without an outcome record (null, absent) has no outcome chip and no detail', (await rowOf('M-99').locator('[data-outcome-check]').count()) === 0 && (await rowOf('M-910').locator('[data-outcome-check]').count()) === 0 && (await rowOf('M-99').locator('[data-outcome-detail]').count()) === 0);
  check('Changes: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const listRegion = await p.evaluate(() => {
    const r = document.querySelector('main [data-changes-region]');
    if (!r || !r.querySelector('.evo-changes')) return null;
    r.scrollTop = r.scrollHeight;
    const last = [...r.querySelectorAll('.evo-change')].pop();
    const rb = r.getBoundingClientRect(), lb = last ? last.getBoundingClientRect() : null;
    return { role: r.getAttribute('role'), label: r.getAttribute('aria-label'), tabIndex: r.tabIndex, height: r.clientHeight, over: r.scrollHeight - r.clientHeight,
      lastInside: !!lb && lb.top >= rb.top - 1 && lb.bottom <= rb.bottom + 1 };
  });
  check('Changes: the long list scrolls inside its own region (focusable, labelled), not the page', !!listRegion && listRegion.role === 'region' && listRegion.label === 'Changes, newest first'
    && listRegion.tabIndex === 0 && listRegion.height >= 200 && listRegion.over > 0 && listRegion.lastInside, JSON.stringify(listRegion));
  check('Changes: scrolled to the end, the page still does not scroll', (await fits()) <= 2, String(await fits()));
  await shot('changes-full');

  await goto('/evolve?tab=chat-quality');
  check('Mock: the Chat quality tab rendered', await until(async () => (await cq.count()) === 1, 15000));
  check('Mock: a 30-day series shows only its last 14 days', (await cq.locator('[data-chat-series] [data-chat-day]').count()) === 14, String(await cq.locator('[data-chat-series] [data-chat-day]').count()));
  check('Mock: the 9 answers with the longest texts are listed (cut to fit, whole text on hover)', (await cq.locator('[data-chat-answer]').count()) === 9 && ((await cq.locator('[data-chat-answer]').first().getAttribute('title')) ?? '').includes('A'.repeat(100)));
  check('Mock: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  // the texts are cut to fit: the All button opens one answer to its whole text (keyboard and touch, not only the hover title)
  const firstCard = cq.locator('[data-chat-answer]').first();
  const clipped = (sel) => firstCard.locator(sel).evaluate((e) => e.scrollHeight - e.clientHeight);
  check('Mock: a long answer is cut to fit (clipped) until opened', (await clipped('.evo-chat-a')) > 2);
  await firstCard.locator('[data-chat-more]').click();
  check('Mock: the All button opens the whole question, answer and reason', (await firstCard.locator('[data-chat-more]').getAttribute('aria-expanded')) === 'true' && (await clipped('.evo-chat-a')) <= 2 && (await clipped('.evo-chat-q')) <= 2 && (await clipped('.evo-chat-why')) <= 2);
  await firstCard.locator('[data-chat-more]').click();
  check('Mock: the button closes it again', (await firstCard.locator('[data-chat-more]').getAttribute('aria-expanded')) === 'false' && (await clipped('.evo-chat-a')) > 2);
  const cbox2 = await cq.boundingBox();
  check('Mock: the Chat quality content is on screen without scrolling', !!cbox2 && cbox2.y + cbox2.height <= 901, cbox2 ? `bottom ${Math.round(cbox2.y + cbox2.height)}` : 'no box');
  await shot('chat-quality-full');

  // 6. an older runner reports neither: no outcomes line, no attack-independent content, and an empty Chat quality tab
  served = { ...full, runner: { ...fullRunner, outcomes: undefined, chat: undefined } };
  await goto('/evolve?tab=scorecard');
  check('Older status: the scorecard renders without the outcomes line', await until(async () => (await p.locator('.evo-runner').count()) === 1, 15000) && (await line.count()) === 0);
  await goto('/evolve?tab=chat-quality');
  check('Older status: the Chat quality tab shows an empty note and no series, answers or score', await until(async () => (await p.locator('[data-chat-empty]').count()) === 1, 15000)
    && (await p.locator('[data-chat-series], [data-chat-answer], [data-chat-last]').count()) === 0);
  check('Older status: the empty tab still has its ? help and fits the screen', (await p.locator('[data-help-key="evolve.chatquality"]').count()) >= 1 && (await fits()) <= 2);
  // a runner that reports the check but has no run yet (last null) and no series
  served = { ...full, runner: { ...fullRunner, chat: { series: [], last: null } } };
  await goto('/evolve?tab=chat-quality');
  check('No run yet: the tab says so (no answers listed)', await until(async () => (await p.locator('[data-chat-empty]').count()) === 1, 15000) && (await p.locator('[data-chat-answer]').count()) === 0);
  // an all-null last score (no judged answer scored)
  served = { ...full, runner: { ...fullRunner, chat: { series: mockSeries.slice(-14), last: { at: now, score: null, failed: 9, answers: mockAnswers.map((a) => ({ ...a, score: null, failed: true })) } } } };
  await goto('/evolve?tab=chat-quality');
  check('A null last score reads "no score", never "null" or NaN', await until(async () => (await cq.count()) === 1, 15000) && /no score/i.test(await text(cq.locator('[data-chat-last]'))) && !/null|NaN/.test(await text(cq)), await text(cq.locator('[data-chat-last]')));
  // nothing counted and the check off: the line says "Outcome check off", never zeros
  served = { ...full, runner: { ...fullRunner, outcomes: { kept: 0, reverted: 0, error: 0, skipped: 0, sinceDays: 7 } } };
  await goto('/evolve?tab=scorecard');
  check('Check off, nothing counted: the line says "Outcome check off" instead of zeros', await until(async () => (await line.locator('[data-outcomes-off]').count()) === 1, 15000)
    && (await line.locator('[data-outcomes-line]').count()) === 0 && !/0 kept/.test(await text(line)), await text(line));
  served = full;
  await p.unroute(scoreRe).catch(() => {});
  await p.unroute(stratRe).catch(() => {});
  await p.unroute(runsRe).catch(() => {});

  // 7. a failed scorecard load: role=alert with Retry on each tab; the Retry click itself re-reads (the failure holds until then: StrictMode)
  for (const tab of ['scorecard', 'changes', 'chat-quality']) {
    let mode = 'fail', failed = 0, after = 0;
    await p.route(scoreRe, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (mode === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      after++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(full) });
    });
    await goto(`/evolve?tab=${tab}`);
    const alert = p.locator('[role=alert][data-scorecard-error]');
    check(`Error (${tab}): a failed scorecard load shows a role=alert error`, await until(async () => (await alert.count()) >= 1, 15000));
    check(`Error (${tab}): the mocked failure was served`, failed > 0, String(failed));
    const retry = alert.first().getByRole('button', { name: 'Retry' });
    check(`Error (${tab}): the alert offers Retry`, (await retry.count()) === 1);
    check(`Error (${tab}): no read was let through before the Retry click`, after === 0, String(after));
    mode = 'pass';
    await retry.click();
    check(`Error (${tab}): the Retry click re-reads the scorecard within about 2 s`, await until(async () => after > 0, 2000, 25), String(after));
    check(`Error (${tab}): after Retry the content renders and the alert is gone`, await until(async () => (await alert.count()) === 0 && (await (tab === 'scorecard' ? line : tab === 'changes' ? p.locator('li.evo-change') : cq).count()) >= 1, 10000));
    await p.unroute(scoreRe).catch(() => {});
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
