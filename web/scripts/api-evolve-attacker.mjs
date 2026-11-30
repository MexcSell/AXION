// api mode, evolution step 5 (Task 4): the attacker in Settings › Evolution, on the Evolution page and on a mission.
// The e2e-only harness server/src/cli/e2e-attacker-fixture.ts (Task 2, C4; it refuses any database that is not axion_e2e*, listed in
// c66) is given this script's own four improve missions (DEMO missions are hidden) and seeds, in that order: survived (live after
// attempt 2), defect (rejected after a defect in its last attempt, 3: no Changes row, so it shows on the mission and in the counts
// only), invalid (live) and error (live), each record with its own attempt (S5-R13); a Changes row for each live one; and a runner
// status with the 7-day `attacks` counts. It prints one JSON line { tenant, missions: [{id, commit, state, row, attack}], attacks }:
// every expected value below comes from that output. e2e-strategy-fixture.ts loads a full Strategy section too. An administrator sees:
//  - Settings › Evolution: an "Attacker" switch (name = its visible label "Attacker tests each change") with a ? help, off by default
//    (S5-R7); it turns on, is stored and stays on after a reload; a failed save shows inline (role=alert, Retry); the page fits one
//    screen at 1440×900 off, on, and on with a paused loop and the longest pause reason;
//  - Evolution › Scorecard (real fixture data): "Attacks (7 days): N survived · M defects found · K invalid" read as a 3-item list,
//    labelled "from recent runner history" (D7), with a ? help, and the page fits 1440×900 with the full Strategy section; with the
//    Attacker off the counts get an "Attacker off" tag, and with nothing counted the line says only "Attacker off" (no zeros);
//  - Evolution › Changes and the missions: each seeded chip (no Changes row for the defect); "Defect found in attempt 3" on its mission;
//  - every chip look from a mocked scorecard (survived green, defect amber, invalid / error / missed grey, no chip for skipped or before
//    step 5), and both tabs fit 1440×900: the page never scrolls; the long Changes list (20 rows) scrolls inside its own labelled
//    region (the tab panel), with every chip's screen-reader text kept inside it; an older runner (no counts) gets no line;
//  - a failed scorecard load shows a role=alert with Retry, and the Retry click itself re-reads (the mocked failure holds until then).
// Run: ./scripts/api-e2e.sh api-evolve-attacker.mjs  (the base URL comes from _base.mjs)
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
const fits = () => p.evaluate(() => { const m = document.querySelector('main'); return m ? m.scrollHeight - m.clientHeight : 999; });
const text = async (loc) => ((await loc.first().textContent({ timeout: 2000 }).catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
const LINE = (a) => `Attacks (7 days): ${a.survived} survived · ${a.defect} defects found · ${a.invalid} invalid`;
const LABEL = { survived: 'Attack survived', defect: 'Defect found', invalid: 'Attack invalid', error: 'Attack error', missed: 'Defect missed' };
const TONE = { survived: 'good', defect: 'warn', invalid: 'grey', error: 'grey', missed: 'grey' };
/** what a chip should read: "Defect found in attempt n" when the record names its attempt */
const want = (a) => (a.outcome === 'defect' && Number.isInteger(a.attempt) && a.attempt > 0 ? `Defect found in attempt ${a.attempt}` : LABEL[a.outcome]);
/** the visible line: its heading, then the list items joined the way the CSS separators show them */
const lineText = (loc) => loc.first().evaluate((el) => {
  const h = el.querySelector('.evo-attacks-h')?.textContent?.trim() ?? '';
  const items = [...el.querySelectorAll('[data-attacks-line] > li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim());
  return items.length ? `${h} ${items.join(' · ')}` : h;
}, null, { timeout: 2000 }).catch(() => '');
const sameCounts = (a, b) => !!a && !!b && ['survived', 'defect', 'invalid', 'error', 'sinceDays'].every((k) => a[k] === b[k]);
const run = (file, args = []) => {
  const out = execFileSync('node', ['--env-file=.env', '--import', 'tsx', `src/cli/${file}`, ...args], {
    cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60000,
  });
  return JSON.parse(out.trim().split('\n').pop());
};


try {
  // 0. this script's own improve missions (an administrator's "Improve AXION itself"), made attacked changes by the fixture (e2e database
  // only), and the strategy fixture's full Strategy section, so every fit below is measured with real, full data
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const csrf = me.me?.csrf;
  const own = [];
  for (let i = 1; i <= 4; i++) {
    const r = await p.request.post(base + '/api/v1/missions', { data: { text: `Attacker check change ${i}.`, files: [], shared: false, improve: true }, headers: { 'x-csrf': csrf, 'idempotency-key': `evolve-attacker-${i}-${Date.now()}` } });
    const body = await r.json().catch(() => ({}));
    if (body.mission?.id) own.push(body.mission.id);
    else check(`improve mission ${i} was created`, false, `${r.status()} ${JSON.stringify(body).slice(0, 160)}`);
  }
  check('four improve missions of this script were created', own.length === 4, JSON.stringify(own));
  let fx = null;
  try { fx = run('e2e-attacker-fixture.ts', own); } catch (e) { check('the attacker fixture ran', false, String(e.message ?? e).split('\n')[0]); }
  try { run('e2e-strategy-fixture.ts'); } catch (e) { check('the strategy fixture ran', false, String(e.message ?? e).split('\n')[0]); }
  const seeded = Array.isArray(fx?.missions) ? fx.missions : [];
  check('the attacker fixture seeded the four missions, each attack with its outcome', seeded.length === 4 && seeded.every((m, i) => m.id === own[i] && typeof m.attack?.outcome === 'string' && m.commit),
    JSON.stringify(fx).slice(0, 300));
  const expected = fx?.attacks ?? null;
  const defect = seeded.find((m) => m.attack?.outcome === 'defect') ?? null;
  check('the fixture seeded a defect (P4: "found in attempt n")', !!defect && Number.isInteger(defect.attack.attempt), JSON.stringify(defect));

  // the API carries exactly what the fixture printed (a Task 2 regression on the counts or on `attempt` fails here)
  const sc = await get('/evolve/scorecard?days=14');
  check('GET /evolve/scorecard: runner.attacks equals the fixture\'s counts', sc.status === 200 && sameCounts(sc.body?.runner?.attacks, expected), `${sc.status} ${JSON.stringify(sc.body?.runner?.attacks)} vs ${JSON.stringify(expected)}`);
  for (const m of seeded) {
    const row = (sc.body?.changes ?? []).find((c) => c.mission === m.id) ?? null;
    if (m.row === null) { check(`GET /evolve/scorecard: ${m.id} (${m.attack.outcome}, ${m.state}) has no Changes row`, row === null, JSON.stringify(row).slice(0, 160)); continue; }
    check(`GET /evolve/scorecard: ${m.id} has its ${m.row} row with attack ${m.attack.outcome}${m.attack.attempt ? `, attempt ${m.attack.attempt}` : ''}`,
      !!row && row.outcome === m.row && row.commit === m.commit && row.attack?.outcome === m.attack.outcome && (m.attack.attempt == null || row.attack?.attempt === m.attack.attempt), JSON.stringify(row?.attack ?? null));
  }

  // 1. Settings › Evolution: the Attacker switch, off by default (S5-R7), stored, kept after a reload; the fit in every state
  const s0 = await get('/evolve/settings');
  check('GET /evolve/settings: attackerEnabled is false by default', s0.status === 200 && s0.body?.settings?.attackerEnabled === false, `${s0.status} ${JSON.stringify(s0.body?.settings?.attackerEnabled)}`);
  await goto('/settings?tab=evolution');
  const sw = p.getByRole('switch', { name: 'Attacker' });
  check('Settings: the Attacker switch renders', await until(async () => (await sw.count()) === 1, 15000));
  check('Settings: the switch\'s accessible name is its visible label', (await p.getByRole('switch', { name: 'Attacker tests each change', exact: true }).count()) === 1
    && (await text(p.locator('#evo-attacker-l'))) === 'Attacker tests each change');
  check('Settings: the Attacker panel has a ? help', (await p.locator('[data-help-key="settings.evolution.attacker"]').count()) === 1);
  check('Settings: the switch is off by default', (await sw.getAttribute('aria-checked')) === 'false');
  check('Settings: the Strategy select is loaded (strategy fixture)', await until(async () => (await p.locator('#evo-strategy-select option').count()) >= 2, 10000));
  check('Settings: the page fits one screen at 1440×900 (Attacker off)', (await fits()) <= 2, String(await fits()));
  await sw.click();
  check('Settings: the switch turns on', await until(async () => (await sw.getAttribute('aria-checked')) === 'true'));
  check('Settings: the server stored attackerEnabled = true', await until(async () => (await get('/evolve/settings')).body?.settings?.attackerEnabled === true));
  check('Settings: the on text explains the attack', /up to 3 attack tests/.test(await text(p.locator('#evo-attacker-d'))));
  check('Settings: the page fits one screen at 1440×900 (Attacker on, the longer text)', (await fits()) <= 2, String(await fits()));
  await goto('/settings?tab=evolution');
  check('Settings: after a reload the switch is still on', await until(async () => (await p.getByRole('switch', { name: 'Attacker' }).getAttribute('aria-checked')) === 'true', 15000));

  // the tallest state: the loop paused with the longest reason and a paused runner, the Attacker on
  const setRe = /\/api\/v1\/evolve\/settings(\?|$)/;
  const reason = 'Checking last night\'s rollback of the missions list change before anything else goes live; the attacker found two defects worth a closer look today.'.padEnd(200, '.').slice(0, 200);
  await p.route(setRe, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    const j = await res.json();
    j.settings = { ...j.settings, paused: true, pauseReason: reason, attackerEnabled: true };
    j.runner = { ...(j.runner ?? {}), at: new Date().toISOString(), paused: 'quota: usage limit reached on Claude 1', quotaUntil: new Date().toISOString(), streak: 1, changesToday: 3,
      limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true }, blockedAreas: ['server'], lastIdeaAt: null };
    return route.fulfill({ response: res, json: j });
  });
  await goto('/settings?tab=evolution');
  check('Settings (paused, longest reason, Attacker on): rendered', await until(async () => (await p.locator('[data-paused="1"]').count()) >= 1 && (await sw.getAttribute('aria-checked')) === 'true', 15000));
  check('Settings (paused, longest reason, Attacker on): the page fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  await p.unroute(setRe).catch(() => {});

  // a failed save shows inline in the Attacker panel (role=alert) with Retry, besides the toast; the failure holds until the Retry click
  await goto('/settings?tab=evolution');
  await until(async () => (await sw.getAttribute('aria-checked')) === 'true', 15000);
  let putFail = true, puts = 0;
  await p.route(setRe, (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    puts++;
    return putFail ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }) : route.continue();
  });
  await sw.click();
  const saveErr = p.locator('[role=alert][data-save-error="attacker"]');
  check('Settings: a failed save shows inline in the Attacker panel (role=alert)', await until(async () => (await saveErr.count()) === 1, 10000) && /Turning the Attacker off failed/.test(await text(saveErr)), await text(saveErr));
  check('Settings: after the failed save the switch still shows the stored state (on)', (await sw.getAttribute('aria-checked')) === 'true');
  putFail = false;
  await saveErr.getByRole('button', { name: 'Retry' }).click();
  check('Settings: Retry sends the save again and the inline error goes away', await until(async () => (await saveErr.count()) === 0 && (await sw.getAttribute('aria-checked')) === 'false', 10000) && puts >= 2, String(puts));
  check('Settings: the server stored attackerEnabled = false after the Retry', await until(async () => (await get('/evolve/settings')).body?.settings?.attackerEnabled === false));
  await p.unroute(setRe).catch(() => {});
  await sw.click();
  check('Settings: the switch is on again for the scorecard checks', await until(async () => (await get('/evolve/settings')).body?.settings?.attackerEnabled === true));

  // 2. Evolution › Scorecard with the real fixture data: the line, its note and help, and the fit with the full Strategy section
  await goto('/evolve?tab=scorecard');
  const line = p.locator('[data-attacks]');
  check('Scorecard: the attack line renders', await until(async () => (await line.count()) === 1, 15000));
  if (expected) check('Scorecard: the line reads the fixture\'s counts', (await lineText(line)) === LINE(expected), `"${await lineText(line)}" vs "${LINE(expected)}"`);
  check('Scorecard: the counts are a list of 3 items (no run-together text for screen readers)', (await line.locator('ul[data-attacks-line] > li').count()) === 3);
  check('Scorecard: the counts are labelled "from recent runner history" (D7)', (await text(line.locator('[data-attacks-source]'))) === 'from recent runner history');
  check('Scorecard: the attack line has a ? help', (await line.locator('[data-help-key="evolve.attacks"]').count()) === 1);
  check('Scorecard: with the Attacker on there is no "Attacker off" tag', (await line.locator('[data-attacks-off]').count()) === 0);
  const sec = p.locator('section[data-strategy]');
  check('Scorecard (real data): the Strategy section is loaded (v1 active)', await until(async () => (await sec.locator('[data-active-version]').getAttribute('data-active-version')) === '1', 10000));
  check('Scorecard (real data): the page fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  const realRegion = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Scorecard (real data): no scrolling in the page body', realRegion >= 0 && realRegion <= 2, String(realRegion));
  const rl = await line.boundingBox(), rs = await sec.boundingBox().catch(() => null);
  check('Scorecard (real data): the attack line and the Strategy section are on screen', !!rl && !!rs && rl.y + rl.height <= 901 && rs.y + rs.height <= 901, `${rl ? Math.round(rl.y + rl.height) : '-'} / ${rs ? Math.round(rs.y + rs.height) : '-'}`);

  // the Attacker off with counts still in the window (the brake may have turned it off): the counts stay, with an "Attacker off" tag
  const off = await p.request.put(base + '/api/v1/evolve/settings', { data: { attackerEnabled: false }, headers: { 'x-csrf': csrf } });
  check('PUT /evolve/settings {attackerEnabled:false} (the page session)', off.status() === 200, String(off.status()));
  await goto('/evolve?tab=scorecard');
  check('Scorecard (Attacker off, counts in the window): the counts stay, with an "Attacker off" tag', await until(async () => (await line.locator('[data-attacks-off]').count()) === 1, 15000)
    && (!expected || (await lineText(line)) === LINE(expected)), await text(line));

  // 3. Evolution › Changes and the missions: each seeded chip, from the fixture's output; the defect has no row, only its mission
  await goto('/evolve?tab=changes');
  const rowOf = (m) => p.locator('li.evo-change', { has: p.locator(`a.evo-link[href="/missions/${m}"]`) }).first();
  const firstRow = seeded.find((m) => m.row !== null);
  check('Changes: the seeded changes are listed', !!firstRow && await until(async () => (await rowOf(firstRow.id).count()) === 1, 15000));
  for (const m of seeded) {
    if (m.row === null) { check(`Changes: ${m.id} (${m.attack.outcome}, no Guard outcome) is not listed`, (await rowOf(m.id).count()) === 0); continue; }
    const chip = rowOf(m.id).locator('[data-attack]');
    check(`Changes: ${m.id} shows "${want(m.attack)}"`, (await chip.getAttribute('data-attack', { timeout: 3000 }).catch(() => null)) === m.attack.outcome && (await text(chip.locator('[data-attack-label]'))) === want(m.attack),
      await text(chip.locator('[data-attack-label]')));
    check(`Changes: ${m.id}'s chip explains itself without hover (screen-reader text)`, (await chip.locator('.sr-only').count()) === 1 && (await text(chip.locator('.sr-only'))).length > 10);
  }
  const mchip = p.locator('.evo [data-attack]');
  for (const m of seeded) {
    await goto(`/missions/${m.id}?tab=results`);
    check(`Mission ${m.id}: the change header shows the attack chip`, await until(async () => (await mchip.count()) === 1, 15000));
    check(`Mission ${m.id}: the chip reads "${want(m.attack)}"`, (await mchip.getAttribute('data-attack')) === m.attack.outcome && (await text(mchip.locator('[data-attack-label]'))) === want(m.attack),
      await text(mchip.locator('[data-attack-label]')));
  }
  if (defect) check(`Mission ${defect.id}: the defect reads "Defect found in attempt ${defect.attack.attempt}"`, want(defect.attack) === `Defect found in attempt ${defect.attack.attempt}`);

  // 4. every chip look and the one-screen fit, from a full mocked scorecard (a paused runner with every line and the counts, 14 busy
  // days, a sparkline, one change per outcome plus one from before step 5). The Attacker is off now (section 2).
  const now = new Date().toISOString();
  const mk = (n, outcome, attack) => ({ commit: `${String(n).padStart(2, '0')}${'a'.repeat(38)}`, at: now, outcome, failedStep: null, mission: `M-9${n}`, title: `Attacked change ${n}`, owner: 'Luca', origin: n % 2 ? 'owner' : 'idea',
    testsPassed: 4900 + n, rollbackSeconds: outcome === 'rolled_back' ? 95 : null, thumb: null, revert: null, canVote: outcome === 'live', ...(attack === undefined ? {} : { attack }) });
  const variants = [
    mk(1, 'live', { outcome: 'survived', files: 3, found: 0, invalid: 0 }),
    mk(2, 'rejected', { outcome: 'defect', files: 2, found: 1, invalid: 1, attempt: 2 }),
    mk(3, 'rejected', { outcome: 'defect', files: 1, found: 1, invalid: 0 }),
    mk(4, 'live', { outcome: 'invalid', files: 2, found: 0, invalid: 2 }),
    mk(5, 'rolled_back', { outcome: 'error', files: 0, found: 0, invalid: 0 }),
    mk(6, 'needs_owner', { outcome: 'skipped', files: 0, found: 0, invalid: 0 }),
    mk(7, 'rejected', { outcome: 'missed', files: 1, found: 0, invalid: 0 }),
    mk(8, 'live', null),
    mk(9, 'live'),
  ];
  const fullRunner = { at: now, paused: 'quota: usage limit reached on Claude 1', quotaUntil: now, streak: 1, changesToday: 3, limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true },
    blockedAreas: ['server', 'evolve', 'web/src/features/mission'], lastIdeaAt: now, attacks: { survived: 12, defect: 3, invalid: 4, error: 2, sinceDays: 7 } };
  const full = {
    days: 14, perDay: Array.from({ length: 14 }, (_, i) => ({ day: new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10), live: i % 3, rolledBack: i % 4 === 0 ? 1 : 0, rejected: i % 5 === 0 ? 2 : 0, needsOwner: 0 })),
    rollback: { count: 3, medianS: 130, maxS: 400 }, tests: Array.from({ length: 8 }, (_, i) => ({ at: now, passed: 4900 + i * 7 })), liveRate7d: 0.6, thumbs: { up: 4, down: 1 },
    changes: [...variants, ...Array.from({ length: 11 }, (_, i) => mk(20 + i, 'live', { outcome: 'survived', files: 2, found: 0, invalid: 0 }))], runner: fullRunner,
  };
  const scoreRe = /\/api\/v1\/evolve\/scorecard(\?|$)/;
  let served = full;
  await p.route(scoreRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(served) }) : route.continue()));
  // the same full Strategy section as the fixture's (3 versions, 5 bench runs), mocked so this section does not depend on it; bare arrays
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
  check('Mock: the line reads "Attacks (7 days): 12 survived · 3 defects found · 4 invalid"', (await lineText(line)) === LINE(fullRunner.attacks), await lineText(line));
  check('Mock: the errors are named on hover', /2 attacks that could not run/.test((await line.getAttribute('title')) ?? ''), String(await line.getAttribute('title')));
  check('Scorecard: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const region = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Scorecard: the scorecard and the Strategy section need no scrolling in the page body', region >= 0 && region <= 2, String(region));
  const lbox = await line.boundingBox();
  check('Scorecard: the attack line is on screen without scrolling', !!lbox && lbox.y + lbox.height <= 900 + 1, lbox ? `bottom ${Math.round(lbox.y + lbox.height)}` : 'no box');
  check('Scorecard: the full Strategy section rendered (v1 active, 5 bench runs)', await until(async () => (await sec.locator('[data-active-version]').getAttribute('data-active-version')) === '1' && (await sec.locator('li[data-run]').count()) === 5, 10000));
  check('Scorecard: with the full Strategy section the page still fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  const sbox = await sec.boundingBox().catch(() => null);
  check('Scorecard: the Strategy section is still on screen without scrolling', !!sbox && sbox.y + sbox.height <= 900 + 1, sbox ? `bottom ${Math.round(sbox.y + sbox.height)}` : 'no box');

  await goto('/evolve?tab=changes');
  check('Mock: the Changes list rendered', await until(async () => (await rowOf('M-91').count()) === 1, 15000));
  for (const v of variants.slice(0, 7)) {
    const c = rowOf(v.mission).locator('[data-attack]');
    const o = v.attack.outcome;
    if (o === 'skipped') { check(`Chip ${v.mission} (skipped): no chip (no attack ran)`, (await c.count()) === 0); continue; }
    const cls = (await c.getAttribute('class', { timeout: 2000 }).catch(() => '')) ?? '';
    const got = await text(c.locator('[data-attack-label]'));
    check(`Chip ${v.mission} (${o}${v.attack.attempt ? `, attempt ${v.attack.attempt}` : ''}): "${want(v.attack)}", ${TONE[o]}`,
      (await c.getAttribute('data-attack', { timeout: 2000 }).catch(() => null)) === o && got === want(v.attack) && cls.split(/\s+/).includes(TONE[o]), `${got} [${cls}]`);
  }
  check('Chip: the defect chip is amber, the survived chip green (computed colour differs from the grey ones)', await p.evaluate(() => {
    const col = (o) => { const e = document.querySelector(`[data-attack="${o}"]`); return e ? getComputedStyle(e).color : null; };
    const g = col('survived'), w = col('defect'), x = col('invalid');
    return !!g && !!w && !!x && g !== w && w !== x && g !== x;
  }));
  check('Chip: each chip explains itself on hover', /found no defect/.test((await rowOf('M-91').locator('[data-attack]').getAttribute('title')) ?? ''));
  check('Chip: a change from before step 5 (attack null or absent) has no chip', (await rowOf('M-98').locator('[data-attack]').count()) === 0 && (await rowOf('M-99').locator('[data-attack]').count()) === 0);
  check('Changes: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  // the project's rule: the page never scrolls, a long list may scroll inside its own bounded region. Here that region is the tab panel
  // (role=tabpanel, labelled "Changes"); scrolled to its end, the last row is inside it and the page still does not scroll
  const listRegion = await p.evaluate(() => {
    const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent && e.querySelector('.evo-changes'));
    if (!r) return null;
    r.scrollTop = r.scrollHeight;
    const last = [...r.querySelectorAll('.evo-change')].pop();
    const rb = r.getBoundingClientRect(), lb = last ? last.getBoundingClientRect() : null;
    return { role: r.getAttribute('role'), label: r.getAttribute('aria-label'), height: r.clientHeight, over: r.scrollHeight - r.clientHeight, lastInside: !!lb && lb.top >= rb.top - 1 && lb.bottom <= rb.bottom + 1 };
  });
  check('Changes: the long list scrolls inside its own labelled region (the tab panel), not the page', !!listRegion && listRegion.role === 'tabpanel' && listRegion.label === 'Changes'
    && listRegion.height >= 200 && listRegion.over > 0 && listRegion.lastInside, JSON.stringify(listRegion));
  check('Changes: scrolled to the end, the page still does not scroll', (await fits()) <= 2, String(await fits()));

  // 5. an older runner reports no counts: no line (never "0 survived" for a runner that does not count)
  served = { ...full, runner: { ...fullRunner, attacks: undefined } };
  await goto('/evolve?tab=scorecard');
  check('Older runner: the scorecard renders without the attack line', await until(async () => (await p.locator('.evo-runner').count()) === 1, 15000) && (await line.count()) === 0);
  // the Attacker off and nothing counted: the line says "Attacker off", never zeros
  served = { ...full, runner: { ...fullRunner, attacks: { survived: 0, defect: 0, invalid: 0, error: 0, sinceDays: 7 } } };
  await goto('/evolve?tab=scorecard');
  check('Attacker off, nothing counted: the line says "Attacker off" instead of zeros', await until(async () => (await line.locator('[data-attacks-off]').count()) === 1, 15000)
    && (await line.locator('[data-attacks-line]').count()) === 0 && !/0 survived/.test(await text(line)), await text(line));
  served = full;
  await p.unroute(scoreRe).catch(() => {});
  await p.unroute(stratRe).catch(() => {});
  await p.unroute(runsRe).catch(() => {});

  // 6. a failed scorecard load: role=alert with Retry; the Retry click itself re-reads (the failure holds until then: StrictMode)
  let mode = 'fail', failed = 0, after = 0;
  await p.route(scoreRe, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (mode === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    after++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(full) });
  });
  await goto('/evolve?tab=scorecard');
  const alert = p.locator('[role=alert][data-scorecard-error]');
  check('Error: a failed scorecard load shows a role=alert error', await until(async () => (await alert.count()) >= 1, 15000));
  check('Error: the mocked failure was served', failed > 0, String(failed));
  const retry = alert.first().getByRole('button', { name: 'Retry' });
  check('Error: the alert offers Retry', (await retry.count()) === 1);
  check('Error: no read was let through before the Retry click', after === 0, String(after));
  mode = 'pass';
  await retry.click();
  check('Error: the Retry click re-reads the scorecard within about 2 s', await until(async () => after > 0, 2000, 25), String(after));
  check('Error: after Retry the attack line renders and the alert is gone', await until(async () => (await line.count()) === 1 && (await alert.count()) === 0, 10000));
  await p.unroute(scoreRe).catch(() => {});

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
