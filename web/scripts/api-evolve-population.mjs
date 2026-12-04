// api mode, evolution step 7 (Task 5): the Population card of the Strategy section (the pool, its lineage tree, the last parent draw and
// the live counts per version). The Strategy section keeps its versions view by default (active · history · bench runs, so the strategy and
// outcomes scripts see the same page); the "Population" switch in its header shows the card in the place of the history and the runs, at
// the same fixed height. The e2e-only harness server/src/cli/e2e-strategy-fixture.ts (it refuses any database that is not axion_e2e*) seeds
// the pool v1 (active, mean 6.5/12 over 2 runs, novelty 0.62) and v3 (an older row: its first run, 9.0/12 over 1 run, 0.41, re-judged), v2 out
// of the pool (refused), margin 3 with 2 A/A flips (recorded only: the sequential rule decides) and one draw (seed e2e-cycle-1, v3 chosen);
// with the argument `saturated` the active's mean is 11 (12 - 11 is under the third-run bar: no child can pass). An administrator sees:
//  - before any bench run: the card's empty state "No population yet: it starts after the A/A runs";
//  - the fixture: the pool chips (version, mean x.x/N and its runs, novelty to 2 decimals, a crown on the active only, live counts as small text), the
//    lineage with one edge per child (v2 refused: a faded leaf), the last draw with the chosen version marked and the seed in mono, M and the
//    flips as "M 3 recorded", no "No child can pass" note; three ? helps, the first one explains the sequential rule (a third-run bar, built from the contract); no task id in the section; no entry animation under reduced motion; the page still fits 1440×900 with the full scorecard;
//  - a mocked worst case (5 in the pool, an archive, a long lineage, live counts, a saturated margin): the "Show all" toggle adds the archive,
//    a decided version without a pool row reads "not in the pool" in its tooltip (a candidate: "not scored on this bench base"),
//    every child keeps exactly one edge, and nothing in the card is clipped or scrolls at 1440×900;
//  - a failed read: role=alert with Retry; no read before the click; the Retry click itself re-reads and the card recovers;
//  - a 403 (the server's answer for anyone but an administrator): no switch, no card, no alert; a real member gets 403 and sees neither;
//  - the fixture with `saturated`: the note "No child can pass: the active's mean is within <the third-run bar> of 12".
// Run: ./scripts/api-e2e.sh api-evolve-population.mjs  (SHOT_DIR=<dir> also saves screenshots of the card)
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { resolveBase } from './_base.mjs';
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
const fixture = (...args) => {
  try {
    const out = execFileSync('node', ['--env-file=.env', '--import', 'tsx', 'src/cli/e2e-strategy-fixture.ts', ...args], {
      cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 60000,
    });
    return JSON.parse(out.trim().split('\n').pop());
  } catch (e) { check(`the strategy fixture ran (${args.join(' ') || 'default'})`, false, String(e.message ?? e).split('\n')[0]); return null; }
};
const shot = async (name) => { if (process.env.SHOT_DIR) await p.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png` }).catch(() => {}); };

const sec = p.locator('section[data-strategy]');
const sw = sec.locator('[data-population-switch]');
const card = sec.locator('[data-population]');
const ready = sec.locator('[data-population][data-population-ready]');
const chip = (v) => card.locator(`[data-pool-chip="${v}"]`);
const lineage = card.locator('[data-lineage]');
const draw = card.locator('[data-last-draw]');
const openPopulation = async () => {
  await until(async () => (await sw.count()) === 1, 15000);
  await sw.getByRole('radio', { name: /^Population/ }).click({ timeout: 5000 }).catch(() => {});
};
/** each zone and the card itself: nothing clipped (no hidden overflow) and nothing to scroll */
const clipped = () => card.evaluate((c) => [c, ...c.querySelectorAll('[data-pop-zone]')].map((e) => ({ k: e.getAttribute('data-pop-zone') ?? 'card', over: Math.max(e.scrollHeight - e.clientHeight, e.scrollWidth - e.clientWidth) })).filter((x) => x.over > 1));
const within = async (sel) => card.evaluate((c, s) => { const e = c.querySelector(s); if (!e) return false; const r = e.getBoundingClientRect(), k = c.getBoundingClientRect(); return r.height > 0 && r.top >= k.top - 1 && r.bottom <= k.bottom + 1 && r.left >= k.left - 1 && r.right <= k.right + 1; }, sel).catch(() => false);
/** every visible child has exactly one edge (to it from its parent), and the edges are exactly the visible children */
const edgeCheck = () => lineage.evaluate((l) => {
  const nodes = [...l.querySelectorAll('[data-node]')].map((n) => ({ v: n.getAttribute('data-node'), parent: n.getAttribute('data-parent') }));
  const shown = new Set(nodes.map((n) => n.v));
  const children = nodes.filter((n) => n.parent && shown.has(n.parent));
  const edges = [...l.querySelectorAll('[data-edge]')].map((e) => e.getAttribute('data-edge'));
  const ok = edges.length === children.length && children.every((c) => edges.filter((e) => e === `${c.parent}-${c.v}`).length === 1);
  return { ok, nodes: nodes.length, edges: edges.length, children: children.length };
});
/** each chip: line 1 (score, runs, bar, novelty) fits its own box with the runs left of the novelty, and neither the runs nor the live counts are ellipsised */
const chipText = () => card.locator('[data-pool-chip]').evaluateAll((cs) => cs.map((c) => {
  const l1 = c.querySelector('.evo-pop-chip-l1'), runs = c.querySelector('[data-runs]'), nov = c.querySelector('.evo-pop-nov'), live = c.querySelector('[data-live]'), bar = c.querySelector('.evo-ratio-bar');
  const r = runs.getBoundingClientRect(), n = nov.getBoundingClientRect(), bx = bar.getBoundingClientRect();
  return { v: c.getAttribute('data-pool-chip'), l1: l1.scrollWidth - l1.clientWidth, overlap: Math.round(r.right - n.left), live: live.scrollWidth - live.clientWidth, runsCut: runs.scrollWidth - runs.clientWidth, bar: Math.round(bx.width) };
}).filter((x) => x.l1 > 1 || x.overlap > 0 || x.live > 1 || x.runsCut > 1 || x.bar < 12));
const now = new Date().toISOString();
const fullScorecard = {
  days: 14, perDay: Array.from({ length: 14 }, (_, i) => ({ day: new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10), live: i % 3, rolledBack: i % 4 === 0 ? 1 : 0, rejected: i % 5 === 0 ? 2 : 0, needsOwner: 0 })),
  rollback: { count: 3, medianS: 130, maxS: 400 }, tests: Array.from({ length: 8 }, (_, i) => ({ at: now, passed: 4900 + i * 7 })), liveRate7d: 0.6, thumbs: { up: 4, down: 1 }, changes: [],
  runner: { at: now, paused: 'quota: usage limit reached on Claude 1', quotaUntil: now, streak: 1, changesToday: 3, limits: { changesPerDay: 12, wallMinutes: 45, engineerMinutes: 30, rollbacksToPause: 2, ideasEnabled: true }, blockedAreas: ['server', 'evolve', 'web/src/features/mission'], lastIdeaAt: now,
    outcomes: { kept: 5, reverted: 1, error: 0, skipped: 2 } },
};
const scoreRe = /\/api\/v1\/evolve\/scorecard(\?|$)/;
const popRe = /\/api\/v1\/evolve\/population(\?|$)/;
// the worst case the card must hold at 1440×900: a full pool (poolMax 5), two archive members, refused leaves, a candidate, 11 versions
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const m = (version, inPool, solved, novelty, leftReason = null, more = {}) => ({ version, inPool, joinedAt: ago(200 - version * 10), leftAt: inPool ? null : ago(20), leftReason, fitness: solved / 14, novelty, trainSolved: solved, trainTotal: 14, engineerSeconds: 1500 + version * 60,
  runs: null, meanSolved: null, rejudgedAt: null, rejudgeReason: null, ...more });
const wide = {
  benchBase: 'c'.repeat(40), margin: 4, flips: 5,
  members: [m(1, true, 11, 0.62, null, { runs: 3, meanSolved: 12.7 }), m(2, false, 9, 0.05, 'near duplicate of v1'), m(3, true, 12, 0.41), m(4, false, 8, 0.33, 'evicted: 2 behind the active'), m(5, true, 10, 0.57), m(6, true, 12, 0.38), m(7, true, 9, 0.71)],
  lineage: [
    { version: 1, parent: null, state: 'active' }, { version: 2, parent: 1, state: 'refused' }, { version: 3, parent: 1, state: 'retired' }, { version: 4, parent: 3, state: 'retired' },
    { version: 5, parent: 3, state: 'refused' }, { version: 6, parent: 4, state: 'refused' }, { version: 7, parent: 5, state: 'refused' }, { version: 8, parent: 1, state: 'refused' },
    { version: 9, parent: 6, state: 'refused' }, { version: 10, parent: 3, state: 'refused' }, { version: 11, parent: 6, state: 'candidate' },
  ],
  selections: [{ id: 's-2', at: ago(1), benchBase: 'c'.repeat(40), cycleId: 'cycle-2026-12-02', seed: 'cycle-2026-12-02T03:00:00Z-7f3a9c', chosenVersion: 6, neighbours: [3, 5],
    weights: [{ version: 1, fitness: 11 / 14, novelty: 0.62, weight: 0.24 }, { version: 3, fitness: 12 / 14, novelty: 0.41, weight: 0.22 }, { version: 5, fitness: 10 / 14, novelty: 0.57, weight: 0.17 }, { version: 6, fitness: 12 / 14, novelty: 0.38, weight: 0.21 }, { version: 7, fitness: 9 / 14, novelty: 0.71, weight: 0.16 }] }],
  live: [{ version: 1, built: 4, kept: 3, reverted: 1 }, { version: 3, built: 12, kept: 10, reverted: 2 }],
};

try {
  // 0. an empty database (the stack starts empty): the card's empty state
  const e0 = await get('/evolve/population');
  check('GET /evolve/population on an empty database: 200, no members, no draw', e0.status === 200 && Array.isArray(e0.body.members) && e0.body.members.length === 0 && (e0.body.selections ?? []).length === 0, `${e0.status} ${JSON.stringify(e0.body).slice(0, 120)}`);
  await goto('/evolve?tab=scorecard');
  check('Strategy: the section renders with a Versions | Population switch', await until(async () => (await sec.count()) === 1 && (await sw.count()) === 1, 15000));
  await openPopulation();
  check('Population: empty state "No population yet: it starts after the A/A runs"', await until(async () => (await text(card.locator('[data-population-empty]'))).includes('No population yet: it starts after the A/A runs'), 10000), await text(card));

  // 1. the fixture: the pool, the lineage, the last draw
  const fx = fixture();
  check('the fixture seeded the pool v1 and v3, margin 3, the draw of v3', JSON.stringify(fx?.population?.pool) === '[1,3]' && fx?.population?.margin === 3 && fx?.population?.chosen === 3, JSON.stringify(fx?.population));
  const pop = await get('/evolve/population');
  check('GET /evolve/population: the fixture pool, lineage and draw', pop.status === 200 && pop.body.members?.filter((x) => x.inPool).length === 2 && pop.body.lineage?.length === 3 && pop.body.selections?.[0]?.chosenVersion === 3, `${pop.status}`);
  await p.route(scoreRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fullScorecard) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  check('Strategy: the versions view is the default (history rows shown, no Population card)', await until(async () => (await sec.locator('tr[data-version="1"]').isVisible()) && (await card.count()) === 0, 15000));
  check('Strategy: the switch names the pool size (Population 2)', /Population\s*2/.test(await text(sw.getByRole('radio', { name: /^Population/ }))), await text(sw));
  await openPopulation();
  // reduced motion (the app's Motion setting): the card is fully there at once, with no running animation in it
  const still = await card.evaluate((c) => ({ op: getComputedStyle(c).opacity, anims: document.getAnimations().filter((a) => a.effect?.target && c.contains(a.effect.target) && a.playState === 'running').length })).catch(() => null);
  check('Population: no entry animation under reduced motion (opacity 1, no running animation)', !!still && still.op === '1' && still.anims === 0, JSON.stringify(still));
  check('Population: the card is ready', await until(async () => (await ready.count()) === 1, 10000));
  check('Population: the history and the bench runs make room for the card (same row)', !(await sec.locator('tr[data-version="1"]').isVisible().catch(() => false)) && (await sec.locator('[data-active-version="1"]').isVisible()));
  check('Pool: one chip per pool member (v1, v3), none for v2 (out of the pool)', (await card.locator('[data-pool-chip]').count()) === 2 && (await chip(1).count()) === 1 && (await chip(3).count()) === 1 && (await chip(2).count()) === 0, String(await card.locator('[data-pool-chip]').count()));
  check('Pool: the active v1 wears the crown, v3 does not', (await chip(1).locator('[data-crown]').count()) === 1 && (await chip(3).locator('[data-crown]').count()) === 0 && (await chip(1).getAttribute('data-active')) === '1');
  check('Pool: v1 shows its mean 6.5/12 over 2 runs and novelty 0.62', /v1/.test(await text(chip(1))) && (await text(chip(1))).includes('6.5/12') && /2 runs/.test(await text(chip(1))) && (await text(chip(1))).includes('0.62')
    && (await chip(1).locator('[data-mean]').getAttribute('data-mean')) === '6.5' && (await chip(1).locator('[data-runs]').getAttribute('data-runs')) === '2', await text(chip(1)));
  check('Pool: v3 (an older row) shows its first run 9.0/12 over 1 run (singular) and novelty 0.41', (await text(chip(3))).includes('9.0/12') && /1 run(?!s)/.test(await text(chip(3))) && (await text(chip(3))).includes('0.41')
    && (await chip(3).locator('[data-runs]').getAttribute('data-runs')) === '1', await text(chip(3)));
  check('Pool: the ratio bar of v1 is at mean/N (6.5/12 = 54 %)', await chip(1).locator('.evo-ratio-bar i').evaluate((e) => Math.abs(e.getBoundingClientRect().width / e.parentElement.getBoundingClientRect().width - 6.5 / 12) < 0.03).catch(() => false));
  check('Pool: v3 carries data-rejudged with its reason in the tooltip, v1 does not', (await chip(3).getAttribute('data-rejudged')) !== null && (await chip(1).getAttribute('data-rejudged')) === null
    && /· re-judged on 2 more runs/.test((await chip(3).getAttribute('title')) ?? '') && !/re-judged: re-judged/.test((await chip(3).getAttribute('title')) ?? '')
    && !/re-judged/.test((await chip(1).getAttribute('title')) ?? ''), (await chip(3).getAttribute('title')) ?? '');
  check('Pool: live counts as small text (0 built · 0 kept · 0 reverted)', /0 built\s*·\s*0 kept\s*·\s*0 reverted/.test(await text(chip(1).locator('[data-live]'))), await text(chip(1).locator('[data-live]')));
  check('Population: the header shows 2 A/A flips and M 3 recorded', /2 A\/A flips · M 3 recorded/.test(await text(card.locator('[data-margin]'))) && /no longer decides/.test((await card.locator('[data-margin]').getAttribute('title')) ?? ''), await text(card.locator('[data-margin]')));
  check('Pool (fixture): the runs and the live counts are not ellipsised, line 1 does not overflow or overlap', (await chipText()).length === 0, JSON.stringify(await chipText()));
  check('Population: not saturated by default (the active\'s mean 6.5 of 12)', (await card.locator('[data-population-saturated]').count()) === 0);
  // anti-gaming: the Strategy section (the card, the tooltips, the versions) names no task id of the fixture's runs (task-1 … task-12)
  const secText = await sec.evaluate((e) => e.textContent + ' ' + [...e.querySelectorAll('[title]')].map((x) => x.getAttribute('title')).join(' ') + ' ' + [...e.querySelectorAll('title')].map((x) => x.textContent).join(' '));
  check('Population: no task id in the Strategy section (text and tooltips)', !/task-\d+/.test(secText), (secText.match(/task-\d+/) ?? [''])[0]);
  const e1 = await edgeCheck().catch((e) => ({ ok: false, err: String(e) }));
  check('Lineage: 3 versions, one edge per child (1→2, 1→3)', e1.ok && e1.nodes === 3 && e1.edges === 2, JSON.stringify(e1));
  check('Lineage: v2 (refused, out of the pool) is a faded leaf; v1 and v3 are not faded', (await lineage.locator('[data-node="2"][data-faded]').count()) === 1 && (await lineage.locator('[data-node="1"][data-faded]').count()) === 0 && (await lineage.locator('[data-node="3"][data-faded]').count()) === 0);
  check('Lineage: the active v1 is crowned in the tree too', (await lineage.locator('[data-node="1"] [data-crown]').count()) === 1);
  check('Lineage: nothing is hidden, so no "Show all" toggle', (await lineage.locator('[data-lineage-all]').count()) === 0);
  check('Last draw: marks the chosen version v3', (await draw.getAttribute('data-chosen')) === '3' && (await draw.locator('[data-draw-seg="3"][data-chosen]').count()) === 1 && (await draw.locator('[data-draw-seg="1"][data-chosen]').count()) === 0);
  check('Last draw: one bar segment per weight (v1 45 %, v3 55 %)', (await draw.locator('[data-draw-seg]').count()) === 2 && /45\s*%/.test(await text(draw)) && /55\s*%/.test(await text(draw)), await text(draw));
  const seed = draw.locator('[data-seed]');
  check('Last draw: the seed e2e-cycle-1 in mono', (await text(seed)) === 'e2e-cycle-1' && /mono/i.test(await seed.evaluate((e) => getComputedStyle(e).fontFamily)), `${await text(seed)} ${await seed.evaluate((e) => getComputedStyle(e).fontFamily).catch(() => '')}`);
  check('Last draw: the neighbours (v1)', /neighbours?\s*v1/i.test(await text(draw)), await text(draw));
  const helpBtn = card.locator('[data-help-key="evolve.population"]');
  await helpBtn.click().catch(() => {});
  check('Population: the ? help explains the sequential rule (a third-run bar of the shape +N, mean over runs)', await until(async () => { const t = await p.locator('.help-pop').first().innerText({ timeout: 1000 }); return /third run decides \(\+[0-9.]+ or more passes\)/.test(t) && t.includes('averaged over its benchmark runs'); }, 8000));
  await p.keyboard.press('Escape'); await p.mouse.move(5, 5);
  check('Population: ? help on the card, the lineage and the draw', (await card.locator('[data-help-key="evolve.population"]').count()) === 1 && (await card.locator('[data-help-key="evolve.population.lineage"]').count()) === 1 && (await card.locator('[data-help-key="evolve.population.draw"]').count()) === 1);
  check('Fit (fixture, full scorecard): the page fits 1440×900 (main does not scroll)', (await fits()) <= 2, String(await fits()));
  const region = await p.evaluate(() => { const r = [...document.querySelectorAll('main .fit-scroll')].find((e) => e.offsetParent); return r ? r.scrollHeight - r.clientHeight : -1; });
  check('Fit (fixture): the page body does not scroll', region >= 0 && region <= 2, String(region));
  check('Fit (fixture): nothing in the card is clipped or scrolls', (await clipped()).length === 0, JSON.stringify(await clipped()));
  const box = await card.boundingBox();
  check('Fit (fixture): the card is on screen', !!box && box.y + box.height <= 900 + 1, box ? `bottom ${Math.round(box.y + box.height)}` : 'no box');
  await shot('population-fixture');
  await sw.getByRole('radio', { name: 'Versions' }).click();
  check('Strategy: Versions brings the history back', await until(async () => (await sec.locator('tr[data-version="1"]').isVisible()) && (await card.count()) === 0, 5000));

  // 2. the worst case (mocked): full pool, an archive, a long lineage, live counts, saturated
  await p.route(popRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(wide) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  await openPopulation();
  check('Wide: the card is ready', await until(async () => (await ready.count()) === 1, 10000));
  check('Wide: 5 pool chips (v1, v3, v5, v6, v7), the crown on v1 only', (await card.locator('[data-pool-chip]').count()) === 5 && (await card.locator('[data-crown]').count()) >= 1 && (await card.locator('[data-pool-chip] [data-crown]').count()) === 1 && (await chip(1).locator('[data-crown]').count()) === 1, String(await card.locator('[data-pool-chip]').count()));
  check('Wide: v1 live counts 4 built · 3 kept · 1 reverted', /4 built\s*·\s*3 kept\s*·\s*1 reverted/.test(await text(chip(1).locator('[data-live]'))), await text(chip(1).locator('[data-live]')));
  check('Wide: novelty to 2 decimals (v7 0.71), an older row 9.0/14 over 1 run; v1 12.7/14 over 3 runs', (await text(chip(7))).includes('0.71') && (await text(chip(7))).includes('9.0/14') && /1 run(?!s)/.test(await text(chip(7)))
    && (await text(chip(1))).includes('12.7/14') && /3 runs/.test(await text(chip(1))), `${await text(chip(7))} | ${await text(chip(1))}`);
  const w0 = await edgeCheck().catch((e) => ({ ok: false, err: String(e) }));
  check('Wide: the pool view has one edge per child and hides part of the lineage', w0.ok && w0.nodes > 0 && w0.nodes < 11, JSON.stringify(w0));
  check('Wide: the pool view keeps every pool member and its ancestors (v4 is v6\'s parent)', (await lineage.locator('[data-node]').evaluateAll((ns) => ns.map((n) => Number(n.getAttribute('data-node'))))).filter((v) => [1, 3, 4, 5, 6, 7].includes(v)).length === 6);
  const all = lineage.locator('[data-lineage-all]');
  check('Wide: "Show all" is offered, not pressed', (await all.count()) === 1 && (await all.getAttribute('aria-pressed')) === 'false');
  await all.click();
  const w1 = await edgeCheck().catch((e) => ({ ok: false, err: String(e) }));
  check('Wide: Show all shows all 11 versions with 10 edges, one per child', w1.ok && w1.nodes === 11 && w1.edges === 10 && (await all.getAttribute('aria-pressed')) === 'true', JSON.stringify(w1));
  // final review F3: a decided version with no population row is "not in the pool"; "not scored on this bench base" only when nothing is known (a candidate)
  const tip = async (v) => ((await lineage.locator(`[data-node="${v}"] > title`).first().textContent({ timeout: 2000 }).catch(() => '')) ?? '');
  check('Wide: the tooltip of a refused version with no pool row (v8) says "not in the pool", never "not scored"', /not in the pool/.test(await tip(8)) && !/not scored/.test(await tip(8)), await tip(8));
  check('Wide: the tooltip of a candidate with no pool row (v11) says "not scored on this bench base"', /not scored on this bench base/.test(await tip(11)), await tip(11));
  check('Wide: refused versions out of the pool are faded (v2, v8, v9, v10), a refused pool member is not (v5)', (await lineage.locator('[data-faded]').evaluateAll((ns) => ns.map((n) => n.getAttribute('data-node')).sort().join(','))) === '10,2,8,9' && (await lineage.locator('[data-node="5"][data-faded]').count()) === 0,
    await lineage.locator('[data-faded]').evaluateAll((ns) => ns.map((n) => n.getAttribute('data-node')).join(',')).catch(() => ''));
  check('Wide: the note "No child can pass" (the active\'s mean 12.7 of 14, within the third-run bar)', /No child can pass: the active's mean is within \+?[0-9.]+ of 14/.test(await text(card.locator('[data-population-saturated]'))), await text(card.locator('[data-population-saturated]')));
  check('Wide: the header shows 5 A/A flips and M 4 recorded', /5 A\/A flips · M 4 recorded/.test(await text(card.locator('[data-margin]'))), await text(card.locator('[data-margin]')));
  check('Wide: the switch shows the saturated warning too', (await sw.locator('[data-population-saturated-dot]').count()) === 1);
  check('Wide: last draw marks v6 among 5 segments', (await draw.getAttribute('data-chosen')) === '6' && (await draw.locator('[data-draw-seg]').count()) === 5 && (await draw.locator('[data-draw-seg="6"][data-chosen]').count()) === 1);
  check('Wide: the long seed is shown whole (hover title) and inside the card', (await draw.locator('[data-seed]').getAttribute('title')) === 'cycle-2026-12-02T03:00:00Z-7f3a9c' && await within('[data-seed]'));
  check('Wide (5 chips): the runs and the live counts are not ellipsised, line 1 does not overflow or overlap', (await chipText()).length === 0, JSON.stringify(await chipText()));
  check('Wide: the page fits 1440×900 with Show all, saturated and the full scorecard', (await fits()) <= 2, String(await fits()));
  check('Wide: nothing in the card is clipped or scrolls', (await clipped()).length === 0, JSON.stringify(await clipped()));
  check('Wide: the draw, the lineage and the last pool chip lie inside the card', await within('[data-last-draw]') && await within('[data-lineage] svg') && await within('[data-pool-chip="7"]'));
  await shot('population-wide');
  await all.click();
  check('Wide: Show all toggles back to the pool view', (await all.getAttribute('aria-pressed')) === 'false' && (await lineage.locator('[data-node]').count()) === w0.nodes);
  await p.unroute(popRe).catch(() => {});
  // a draw recorded on an older bench base is not this pool's draw (the API lists the last 10 draws of any base)
  const oldBase = { ...wide, selections: wide.selections.map((s) => ({ ...s, benchBase: 'd'.repeat(40) })) };
  await p.route(popRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(oldBase) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  await openPopulation();
  check('Other base: a draw of another bench base is not shown as the last draw', await until(async () => (await ready.count()) === 1, 10000) && (await draw.getAttribute('data-chosen', { timeout: 2000 }).catch(() => 'x')) === null && /No draw yet/.test(await text(draw)), await text(draw));
  await p.unroute(popRe).catch(() => {});

  // 3. a failed read: role=alert with Retry; the Retry click itself re-reads (the failure holds until then)
  let mode = 'fail', failed = 0, after = 0;
  await p.route(popRe, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (mode === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    after++;
    return route.continue().catch(() => {});
  });
  await goto('/evolve?tab=scorecard');
  await openPopulation();
  const alert = card.locator('[role=alert][data-population-error]');
  check('Failed read: a role=alert error in the card', await until(async () => (await alert.count()) === 1, 15000));
  check('Failed read: the mocked failure was served', failed > 0, String(failed));
  check('Failed read: the Strategy versions are untouched (the section has no strategy error)', (await sec.locator('[data-strategy-error]').count()) === 0);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('Failed read: the alert offers Retry', (await retry.count()) === 1);
  check('Failed read: no read was let through before the Retry click', after === 0, String(after));
  mode = 'pass';
  await retry.click();
  check('Failed read: the Retry click re-reads within about 2 s', await until(async () => after > 0, 2000, 25), String(after));
  check('Failed read: after Retry the pool is shown and the alert is gone', await until(async () => (await ready.count()) === 1 && (await chip(1).count()) === 1 && (await alert.count()) === 0, 10000));
  await p.unroute(popRe).catch(() => {});

  // 4. a 403 (anyone but an administrator): no switch, no card, no alert
  await p.route(popRe, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'FORBIDDEN', message: 'Administrators only.' }) }) : route.continue()));
  await goto('/evolve?tab=scorecard');
  check('403: the Strategy section still renders its versions', await until(async () => (await sec.locator('tr[data-version="1"]').isVisible()), 15000));
  await p.waitForTimeout(800);
  check('403: no Population switch, no card, no alert', (await sw.count()) === 0 && (await card.count()) === 0 && (await sec.locator('[data-population-error]').count()) === 0 && (await sec.locator('[role=alert]').count()) === 0);
  await p.unroute(popRe).catch(() => {});
  await p.unroute(scoreRe).catch(() => {});

  // 5. a real member: the server answers 403 and the page shows neither the switch nor the card
  const mctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await mctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); } catch { /* ignore */ } });
  // a member joins on their own device and the signed-in administrator approves them (a second administrator sign-in would be a new device)
  const join = await mctx.request.post(base + '/api/v1/auth/connect', { data: { name: 'Mina', password: 'script-pass-2', device: { name: 'Chrome on Linux (member)', kind: 'desktop', browser: 'Chrome' } } });
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf;
  const mina = ((await get('/users')).body.users ?? []).find((x) => x.name === 'Mina');
  const appr = mina ? await p.request.post(base + `/api/v1/users/${mina.id}/approve`, { headers: { 'x-csrf': csrf }, data: {} }) : null;
  const waited = await mctx.request.get(base + '/api/v1/auth/wait');
  check('Member: Mina joined and was approved as a member', join.status() === 202 && appr?.status() === 200 && waited.status() === 200, `${join.status()} ${appr?.status()} ${waited.status()}`);
  const mp = await mctx.newPage();
  mp.on('pageerror', (e) => errors.push(e.message));
  const mr = await mp.request.get(base + '/api/v1/evolve/population');
  check('Member: GET /evolve/population is 403', mr.status() === 403, String(mr.status()));
  await mp.goto(base + '/evolve?tab=scorecard', { waitUntil: 'domcontentloaded' }); await settle(mp);
  await mp.waitForTimeout(500);
  check('Member: no Population switch and no card', (await mp.locator('[data-population-switch]').count()) === 0 && (await mp.locator('[data-population]').count()) === 0);
  await mctx.close();

  // 6. saturated (the fixture): the active's mean 11 of 12 is within the third-run bar of N
  const sx = fixture('saturated');
  check('the saturated fixture: the active\'s mean is 11 over 2 runs', sx?.population?.activeMean === 11 && sx?.population?.activeRuns === 2 && sx?.population?.saturated === true, JSON.stringify(sx?.population));
  await goto('/evolve?tab=scorecard');
  await openPopulation();
  check('Saturated: the card is ready', await until(async () => (await ready.count()) === 1, 10000));
  const sat = card.locator('[data-population-saturated]');
  check('Saturated: the note reads "No child can pass" (data-population-saturated)', /No child can pass: the active's mean is within \+?[0-9.]+ of 12/.test(await text(sat)), await text(sat));
  check('Saturated: v1 shows 11.0/12 over 2 runs', (await text(chip(1))).includes('11.0/12') && /2 runs/.test(await text(chip(1))), await text(chip(1)));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
