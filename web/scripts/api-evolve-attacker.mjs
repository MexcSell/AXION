// api mode, evolution step 5 (Task 4): the attacker in Settings › Evolution, on the Evolution page and on a mission.
// The e2e-only harness server/src/cli/e2e-attacker-fixture.ts (Task 2, C4; it refuses any database that is not axion_e2e*, listed in
// c66) is given this script's own four improve missions (DEMO missions are hidden) and seeds, in that order, an evolve record with an
// attack (survived, attempt 2 / defect, rejected in attempt 1 / invalid / error), one Changes row per mission, and a runner status with
// the 7-day `attacks` counts. It prints one JSON line { tenant, missions: [{id, commit, outcome, attack}], attacks }. An administrator then sees:
//  - Settings › Evolution: an "Attacker" switch with a ? help, off by default (S5-R7); it turns on, is stored on the server and stays on
//    after a reload; the page fits one screen at 1440×900;
//  - Evolution › Scorecard: the line "Attacks (7 days): N survived · M defects found · K invalid" with the counts the API reports,
//    labelled "from recent runner history" (D7), with a ? help; no line when the runner reports no counts (an older runner);
//  - Evolution › Changes and the missions: each seeded change's attack outcome chip; the defect reads "Defect found in attempt 1" (P4);
//  - every chip look (survived green, defect amber "found in attempt n", invalid / error / skipped / missed grey, none before step 5)
//    from a mocked scorecard (a defect can never reach a real Changes row, P4), and both tabs fit one screen at 1440×900;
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
const LABEL = { survived: 'Attack survived', defect: 'Defect found', invalid: 'Attack invalid', error: 'Attack error', skipped: 'Not attacked', missed: 'Defect missed' };
const TONE = { survived: 'good', defect: 'warn', invalid: 'grey', error: 'grey', skipped: 'grey', missed: 'grey' };

try {
  // 0. this script's own improve missions (an administrator's "Improve AXION itself"), made attacked changes by the fixture (e2e database only)
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const own = [];
  for (let i = 1; i <= 4; i++) {
    const r = await p.request.post(base + '/api/v1/missions', { data: { text: `Attacker check change ${i}.`, files: [], shared: false, improve: true }, headers: { 'x-csrf': me.me.csrf, 'idempotency-key': `evolve-attacker-${i}-${Date.now()}` } });
    const id = (await r.json().catch(() => ({}))).mission?.id;
    if (id) own.push(id);
  }
  check('four improve missions of this script were created', own.length === 4, JSON.stringify(own));
  let fx = null;
  try {
    const out = execFileSync('node', ['--env-file=.env', '--import', 'tsx', 'src/cli/e2e-attacker-fixture.ts', ...own], {
      cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60000,
    });
    fx = JSON.parse(out.trim().split('\n').pop());
  } catch (e) { check('the attacker fixture ran', false, String(e.message ?? e).split('\n')[0]); }
  const seeded = Array.isArray(fx?.missions) ? fx.missions : [];
  check('the attacker fixture seeded the four missions', seeded.length === 4 && seeded.every((m, i) => m.id === own[i] && typeof m.attack?.outcome === 'string'), JSON.stringify(fx).slice(0, 300));

  // what the API reports is what the page must show (never hard-coded fixture numbers)
  const sc = await get('/evolve/scorecard?days=14');
  const attacks = sc.body?.runner?.attacks;
  check('GET /evolve/scorecard: the runner reports the 7-day attack counts', sc.status === 200 && !!attacks && ['survived', 'defect', 'invalid', 'error'].every((k) => Number.isInteger(attacks[k])) && attacks.sinceDays === 7,
    `${sc.status} ${JSON.stringify(attacks)}`);
  const changes = seeded.map((m) => (sc.body?.changes ?? []).find((c) => c.mission === m.id && c.commit === m.commit) ?? null);
  check('GET /evolve/scorecard: each seeded change carries its attack outcome and attempt', changes.every((c, i) => c?.attack?.outcome === seeded[i].attack.outcome && Number.isInteger(c?.attack?.attempt)),
    JSON.stringify(changes.map((c) => c?.attack ?? null)));
  const defect = changes.find((c) => c?.attack?.outcome === 'defect') ?? null;
  check('the seeded changes include a defect (P4: "found in attempt n")', !!defect);

  // 1. Settings › Evolution: the Attacker switch, off by default (S5-R7), stored, kept after a reload
  const s0 = await get('/evolve/settings');
  check('GET /evolve/settings: attackerEnabled is false by default', s0.status === 200 && s0.body?.settings?.attackerEnabled === false, `${s0.status} ${JSON.stringify(s0.body?.settings?.attackerEnabled)}`);
  await goto('/settings?tab=evolution');
  const sw = p.getByRole('switch', { name: 'Attacker' });
  check('Settings: the Attacker switch renders', await until(async () => (await sw.count()) === 1, 15000));
  check('Settings: the Attacker panel has a ? help', (await p.locator('[data-help-key="settings.evolution.attacker"]').count()) === 1);
  check('Settings: the switch is off by default', (await sw.getAttribute('aria-checked')) === 'false');
  check('Settings: the page fits one screen at 1440×900 (with the Attacker panel)', (await fits()) <= 2, String(await fits()));
  await sw.click();
  check('Settings: the switch turns on', await until(async () => (await sw.getAttribute('aria-checked')) === 'true'));
  check('Settings: the server stored attackerEnabled = true', await until(async () => (await get('/evolve/settings')).body?.settings?.attackerEnabled === true));
  check('Settings: the on text explains the attack', /attacker agent writes up to 3 tests/.test(await text(p.locator('[data-attacker]'))));
  await goto('/settings?tab=evolution');
  check('Settings: after a reload the switch is still on', await until(async () => (await p.getByRole('switch', { name: 'Attacker' }).getAttribute('aria-checked')) === 'true', 15000));
  await p.getByRole('switch', { name: 'Attacker' }).click();
  check('Settings: the switch turns off again and the server stores false', await until(async () => (await p.getByRole('switch', { name: 'Attacker' }).getAttribute('aria-checked')) === 'false')
    && await until(async () => (await get('/evolve/settings')).body?.settings?.attackerEnabled === false));

  // 2. Evolution › Scorecard: the 7-day line from the seeded runner status
  await goto('/evolve?tab=scorecard');
  const line = p.locator('[data-attacks]');
  check('Scorecard: the attack line renders', await until(async () => (await line.count()) === 1, 15000));
  if (attacks) check('Scorecard: the line reads the counts the API reports', (await text(line)).includes(LINE(attacks)), `"${await text(line)}" vs "${LINE(attacks)}"`);
  check('Scorecard: the counts are labelled "from recent runner history" (D7)', (await text(line.locator('[data-attacks-source]'))) === 'from recent runner history');
  check('Scorecard: the attack line has a ? help', (await line.locator('[data-help-key="evolve.attacks"]').count()) === 1);

  // 3. Evolution › Changes and the missions: each seeded change's chip; the defect names its attempt (P4)
  await goto('/evolve?tab=changes');
  const rowOf = (m) => p.locator('li.evo-change', { has: p.locator(`a.evo-link[href="/missions/${m}"]`) }).first();
  check('Changes: the seeded changes are listed', await until(async () => (await rowOf(own[0]).count()) === 1, 15000));
  for (const c of changes) {
    if (!c) continue;
    const chip = rowOf(c.mission).locator('[data-attack]');
    const want = c.attack.outcome === 'defect' ? `Defect found in attempt ${c.attack.attempt}` : LABEL[c.attack.outcome];
    check(`Changes: ${c.mission} shows its attack chip "${want}"`, (await chip.getAttribute('data-attack', { timeout: 3000 }).catch(() => null)) === c.attack.outcome && (await text(chip)) === want, await text(chip));
  }
  const mchip = p.locator('.evo [data-attack]');
  for (const c of [changes[0], defect]) {
    if (!c) continue;
    await goto(`/missions/${c.mission}?tab=results`);
    check(`Mission ${c.mission}: the change header shows the attack chip`, await until(async () => (await mchip.count()) === 1, 15000));
    const want = c.attack.outcome === 'defect' ? `Defect found in attempt ${c.attack.attempt}` : LABEL[c.attack.outcome];
    check(`Mission ${c.mission}: the chip reads "${want}"`, (await mchip.getAttribute('data-attack')) === c.attack.outcome && (await text(mchip)) === want, await text(mchip));
  }

  // 4. every chip look and the one-screen fit, from a full mocked scorecard (a paused runner with every line and the counts, 14 busy
  // days, a sparkline, one change per outcome plus one from before step 5)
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
  // a full Strategy section under the scorecard (as api-evolve-strategy.mjs seeds it: 3 versions, 5 bench runs), so the fit is measured
  // with the attack line AND the tallest Strategy section (this script runs no strategy fixture); the server answers bare arrays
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
  check('Mock: the line reads "Attacks (7 days): 12 survived · 3 defects found · 4 invalid"', (await text(line)).includes(LINE(fullRunner.attacks)), await text(line));
  check('Mock: the errors are named on hover', /2 attacks that could not run/.test((await line.getAttribute('title')) ?? ''), String(await line.getAttribute('title')));
  check('Scorecard: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const region = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Scorecard: the scorecard and the Strategy section need no scrolling in the page body', region >= 0 && region <= 2, String(region));
  const lbox = await line.boundingBox();
  check('Scorecard: the attack line is on screen without scrolling', !!lbox && lbox.y + lbox.height <= 900 + 1, lbox ? `bottom ${Math.round(lbox.y + lbox.height)}` : 'no box');
  const sec = p.locator('section[data-strategy]');
  check('Scorecard: the full Strategy section rendered (v1 active, 5 bench runs)', await until(async () => (await sec.locator('[data-active-version]').getAttribute('data-active-version')) === '1' && (await sec.locator('li[data-run]').count()) === 5, 10000));
  check('Scorecard: with the full Strategy section the page still fits one screen at 1440×900', (await fits()) <= 2, String(await fits()));
  const sbox = await sec.boundingBox().catch(() => null);
  check('Scorecard: the Strategy section is still on screen without scrolling', !!sbox && sbox.y + sbox.height <= 900 + 1, sbox ? `bottom ${Math.round(sbox.y + sbox.height)}` : 'no box');

  await goto('/evolve?tab=changes');
  check('Mock: the Changes list rendered', await until(async () => (await rowOf('M-91').count()) === 1, 15000));
  for (const v of variants.slice(0, 7)) {
    const c = rowOf(v.mission).locator('[data-attack]');
    const o = v.attack.outcome;
    const want = o === 'defect' && v.attack.attempt ? `Defect found in attempt ${v.attack.attempt}` : LABEL[o];
    const cls = (await c.getAttribute('class', { timeout: 2000 }).catch(() => '')) ?? '';
    check(`Chip ${v.mission} (${o}${v.attack.attempt ? `, attempt ${v.attack.attempt}` : ''}): "${want}", ${TONE[o]}`,
      (await c.getAttribute('data-attack', { timeout: 2000 }).catch(() => null)) === o && (await text(c)) === want && cls.split(/\s+/).includes(TONE[o]), `${await text(c)} [${cls}]`);
  }
  check('Chip: the defect chip is amber, the survived chip green (computed colour differs from the grey ones)', await p.evaluate(() => {
    const col = (o) => { const e = document.querySelector(`[data-attack="${o}"]`); return e ? getComputedStyle(e).color : null; };
    const g = col('survived'), w = col('defect'), x = col('invalid');
    return !!g && !!w && !!x && g !== w && w !== x && g !== x;
  }));
  check('Chip: each chip explains itself on hover', /found no defect/.test((await rowOf('M-91').locator('[data-attack]').getAttribute('title')) ?? ''));
  check('Chip: a change from before step 5 (attack null or absent) has no chip', (await rowOf('M-98').locator('[data-attack]').count()) === 0 && (await rowOf('M-99').locator('[data-attack]').count()) === 0);
  check('Changes: the page fits one screen at 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));

  // 5. an older runner reports no counts: no line (never "0 survived" for a runner that does not count)
  served = { ...full, runner: { ...fullRunner, attacks: undefined } };
  await goto('/evolve?tab=scorecard');
  check('Older runner: the scorecard renders without the attack line', await until(async () => (await p.locator('.evo-runner').count()) === 1, 15000) && (await line.count()) === 0);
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
