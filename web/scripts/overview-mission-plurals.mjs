// api mode: the Overview mission counts use the singular for 1 (as M-403..M-407 did for agents and tasks).
// With exactly one mission:
//   - Pulse: the pipeline caption and bar title read "1 mission across the company loop", the stage holding the mission
//     has aria-label "Plan: 1 mission", the empty stages "<Stage>: 0 missions";
//   - Portfolio: the pager reads "1 mission";
//   - nowhere in the Overview page (text, aria-label or title) is there "1 missions".
// With 0 and 2 missions the same places stay plural ("0 missions", "2 missions").
// The script creates its own mission (_mission.mjs; the seeded DEMO missions are hidden by the web client), then answers
// the missions reads (the list, and that one mission's read) with 0, 1 or 2 copies of it in the "planning" status, so
// the counts do not depend on what staffing does to the real mission meanwhile. The caption is display:none on desktop
// heights (overview-fit.css), so text is read with textContent, not as visible text.
// Run: ./scripts/api-e2e.sh overview-mission-plurals.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const ONE_MISSIONS = /(^|[^\d.,])1 missions\b/;
const word = (n) => `${n} ${n === 1 ? 'mission' : 'missions'}`;

try {
  const id = await newMission(p, base, 'overview-mission-plurals');
  check('a mission of our own exists', !!id, String(id));
  const list = await (await p.request.get(base + '/api/v1/missions')).json().catch(() => ({}));
  const tpl = (list.missions ?? []).find((m) => m.id === id);
  check('our mission is in the missions list', !!tpl);
  if (!id || !tpl) throw new Error('no mission to copy');

  let n = 1;
  const make = () => Array.from({ length: n }, (_, i) => ({
    ...tpl, id: i === 0 ? id : `${id}-copy${i}`, title: `${tpl.title} (${i + 1})`, status: 'planning', pendingApprovals: 0, blocked: 0, demo: false, shared: false,
  }));
  const LIST = /\/api\/v1\/missions(\?.*)?$/;
  const ONE = new RegExp(`/api/v1/missions/${id.replace(/[^\w-]/g, '\\$&')}(\\?.*)?$`);
  let listed = 0;
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    listed++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ missions: make() }) }).catch(() => {});
  });
  await p.route(ONE, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (n === 0) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'NOT_FOUND', message: 'not found' }) }).catch(() => {});
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mission: make()[0] }) }).catch(() => {});
  });

  const page = p.locator('[data-journey="overview-ready"]');
  const loadedWith = (k) => until(async () => p.evaluate((k) => {
    const s = window.__axion?.data?.getState();
    return !!s && s.loaded && s.missions.length === k;
  }, k), 20000);
  /** Every text and every aria-label / title in the Overview page that says "1 missions". */
  const ones = async () => page.first().evaluate((root, src) => {
    const re = new RegExp(src);
    const out = [];
    if (re.test(root.textContent ?? '')) out.push('text: ' + (root.textContent ?? '').match(re)?.[0]);
    for (const el of root.querySelectorAll('[aria-label], [title]')) {
      for (const a of ['aria-label', 'title']) { const v = el.getAttribute(a); if (v && re.test(v)) out.push(`${a}: ${v}`); }
    }
    return out;
  }, ONE_MISSIONS.source);

  for (const k of [1, 0, 2]) {
    n = k;
    // ------------------------------------------------------------ Pulse: the pipeline
    await p.goto(base + '/overview?tab=pulse', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
    check(`${k}: the missions read was answered`, await until(async () => listed > 0, 15000), `listed ${listed}`);
    check(`${k}: the snapshot holds ${k} mission(s)`, await loadedWith(k));
    const cap = p.locator('.ov-pipe-cap');
    const capText = async () => ((await cap.first().textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    const wantCap = `${word(k)} across the company loop`;
    check(`${k}: the caption reads "${wantCap}"`, await until(async () => (await capText()).startsWith(wantCap + '.'), 15000), await capText());
    const bar = await p.locator('.oa-pipe-bar').first().getAttribute('title').catch(() => null);
    check(`${k}: the pipeline bar title reads "${wantCap}"`, bar === wantCap, String(bar));
    const labels = await p.locator('.oa-pipe-node').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
    check(`${k}: five pipeline stages`, labels.length === 5, labels.join(' | '));
    check(`${k}: the Plan stage reads "Plan: ${word(k)}"`, labels.includes(`Plan: ${word(k)}`), labels.join(' | '));
    check(`${k}: the other stages read "<Stage>: 0 missions"`, labels.filter((l) => !l.startsWith('Plan:')).every((l) => /^\w+: 0 missions$/.test(l)), labels.join(' | '));
    if (k === 1) check('1: a stage with one mission has aria-label "…: 1 mission"', labels.some((l) => /^\w+: 1 mission$/.test(l)), labels.join(' | '));
    const onePulse = await ones();
    check(`${k}: no "1 missions" on Pulse`, onePulse.length === 0, onePulse.join(' | '));

    // ------------------------------------------------------------ Portfolio: the pager
    await p.goto(base + '/overview?tab=portfolio', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
    check(`${k}: the portfolio snapshot holds ${k} mission(s)`, await loadedWith(k));
    const pager = p.locator('.ov-pager > span').first();
    const pagerText = async () => ((await pager.textContent().catch(() => '')) ?? '').trim();
    check(`${k}: the pager reads "${word(k)}"`, await until(async () => (await pagerText()) === word(k), 15000), await pagerText());
    const onePort = await ones();
    check(`${k}: no "1 missions" on Portfolio`, onePort.length === 0, onePort.join(' | '));
  }
  await p.unroute(LIST).catch(() => {});
  await p.unroute(ONE).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
