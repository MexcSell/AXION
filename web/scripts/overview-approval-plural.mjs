// api mode: the Overview "Needs attention" rows use the singular for one pending approval (as M-403..M-415 did elsewhere).
// Two missions are shown: one with pendingApprovals=1, one with 2. The rows read "1 approval · 0 blocked" and
// "2 approvals · 0 blocked", and no row says "1 approvals".
// The script creates its own mission (_mission.mjs; the seeded DEMO missions are hidden by the web client), then answers
// the missions reads with two copies of it carrying those counts. The viewport is narrower than the desktop fit mode
// (overview-fit.css, min-width 1280px), so the list is not clipped to the rows that fit and both rows render.
// Run: ./scripts/api-e2e.sh overview-approval-plural.mjs  (the base URL comes from _base.mjs)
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
const ctx = await b.newContext({ viewport: { width: 1100, height: 1400 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const id = await newMission(p, base, 'overview-approval-plural');
  check('a mission of our own exists', !!id, String(id));
  const list = await (await p.request.get(base + '/api/v1/missions')).json().catch(() => ({}));
  const tpl = (list.missions ?? []).find((m) => m.id === id);
  check('our mission is in the missions list', !!tpl);
  if (!id || !tpl) throw new Error('no mission to copy');

  const COUNTS = [[1, 'one'], [2, 'two']];
  const make = () => COUNTS.map(([n, w], i) => ({
    ...tpl, id: i === 0 ? id : `${id}-copy${i}`, title: `Approval plural ${w}`, status: 'waiting', pendingApprovals: n, blocked: 0, demo: false, shared: false,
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
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mission: make()[0] }) }).catch(() => {});
  });

  await p.goto(base + '/overview?tab=pulse', { waitUntil: 'domcontentloaded' });
  await p.waitForSelector('.rail-nav', { timeout: 15000 }).catch(() => {});
  check('the missions read was answered', await until(async () => listed > 0, 15000), `listed ${listed}`);
  check('the snapshot holds our two missions', await until(async () => p.evaluate(() => {
    const s = window.__axion?.data?.getState();
    return !!s && s.loaded && s.missions.length === 2;
  }), 20000));

  // each row: { title, count } where count is the "N approval(s) · M blocked" span
  const readRows = async () => p.locator('.oa-outcome').evaluateAll((els) => els.map((e) => {
    const spans = e.querySelectorAll('span');
    const t = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return { title: t(spans[0]), count: t(spans[spans.length - 1]) };
  }));
  const rowFor = (rows, w) => rows.find((r) => r.title === `Approval plural ${w}`)?.count ?? '';
  await until(async () => { const r = await readRows(); return !!rowFor(r, 'one') && !!rowFor(r, 'two'); }, 15000);
  const rows = await readRows();
  const show = rows.map((r) => `${r.title}: ${r.count}`).join(' | ');
  check('two Needs attention rows are shown', !!rowFor(rows, 'one') && !!rowFor(rows, 'two'), show);
  check('the one-approval row reads "1 approval ·"', rowFor(rows, 'one').startsWith('1 approval ·'), rowFor(rows, 'one'));
  check('the two-approval row reads "2 approvals ·"', rowFor(rows, 'two').startsWith('2 approvals ·'), rowFor(rows, 'two'));
  check('no row contains "1 approvals"', rows.every((r) => !/(^|[^\d.,])1 approvals\b/.test(r.count)), show);
  check('the blocked count is unchanged', rowFor(rows, 'one').endsWith('· 0 blocked') && rowFor(rows, 'two').endsWith('· 0 blocked'), show);

  await p.unroute(LIST).catch(() => {});
  await p.unroute(ONE).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
