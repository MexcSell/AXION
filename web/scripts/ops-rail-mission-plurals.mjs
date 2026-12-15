// api mode: the mission counts on the AXION server panel and the collapsed rail use the singular for 1 (as M-408 did for
// the Overview).
//   - System Operations > Services, Database tile: the subtitle reads "… · 1 mission" (never "1 missions") with one
//     mission in the database, "… · 2 missions" with two;
//   - collapsed rail: the status tooltip on the mini core reads "… · 1 mission" with one active mission, "… · 2 missions"
//     with two.
// The script creates its own mission (_mission.mjs; the seeded DEMO missions are hidden by the web client), then answers
// the missions list with 1 or 2 copies of it in the "planning" status (an active status), and answers the health read
// with db.missions = 1 or 2, so the counts do not depend on what else is in the database.
// Run: ./scripts/api-e2e.sh ops-rail-mission-plurals.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced', railCollapsed: true }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const ONE_MISSIONS = /(^|[^\d.,])1 missions\b/;
const word = (n) => `${n} ${n === 1 ? 'mission' : 'missions'}`;

try {
  const id = await newMission(p, base, 'ops-rail-mission-plurals');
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
  const HEALTH = /\/api\/v1\/operations\/health(\?|$)/;
  let listed = 0, healthReads = 0;
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    listed++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ missions: make() }) }).catch(() => {});
  });
  await p.route(ONE, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ mission: make()[0] }) }).catch(() => {});
  });
  await p.route(HEALTH, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    healthReads++;
    const now = new Date().toISOString();
    const health = {
      version: 'test', api: { status: 'up', uptimeSec: 120 }, db: { status: 'up', sizeBytes: 1048576 * 3, missions: n },
      events: { count: 10, lastAt: now }, sse: { clients: 1 }, backup: { last: now, file: 'backup.sql', count: 1 },
      publicSuffix: null, execution: 'disabled', checkedAt: now,
    };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(health) }).catch(() => {});
  });

  for (const k of [1, 2]) {
    n = k;
    listed = 0; healthReads = 0;
    await p.goto(base + '/operations?tab=services', { waitUntil: 'domcontentloaded' });
    await settle(p);
    check(`${k}: the missions read was answered`, await until(async () => listed > 0, 15000), `listed ${listed}`);
    check(`${k}: the health read was answered`, await until(async () => healthReads > 0, 15000), `health ${healthReads}`);
    check(`${k}: the snapshot holds ${k} mission(s)`, await until(async () => p.evaluate((k) => {
      const s = window.__axion?.data?.getState();
      return !!s && s.loaded && s.missions.length === k;
    }, k), 20000));

    // ------------------------------------------------------------ Database tile
    const tile = p.locator('.ops-server-health [data-testid="server-health"] .svc-card').filter({ has: p.locator('b', { hasText: /^Database$/ }) }).first();
    const sub = tile.locator('.dim.ellipsis').first();
    const subText = async () => ((await sub.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    check(`${k}: the Database tile subtitle ends with "${word(k)}"`, await until(async () => (await subText()).endsWith(`· ${word(k)}`), 15000), await subText());
    check(`${k}: the Database tile subtitle has no "1 missions"`, !ONE_MISSIONS.test(await subText()), await subText());
    const subTitle = (await sub.getAttribute('title').catch(() => null)) ?? '';
    check(`${k}: the Database tile subtitle title matches`, subTitle.endsWith(`· ${word(k)}`) && !ONE_MISSIONS.test(subTitle), subTitle);

    // ------------------------------------------------------------ collapsed rail: status tooltip
    const mini = p.locator('.rail .core-mini').first();
    check(`${k}: the rail is collapsed (mini core shown)`, await until(async () => (await mini.count()) === 1, 10000));
    await mini.focus();
    const tip = p.locator('.tooltip').filter({ hasText: /System online/ }).first();
    const tipText = async () => ((await tip.textContent().catch(() => '')) ?? '').replace(/\s+/g, ' ').trim();
    check(`${k}: the rail status tooltip ends with "${word(k)}"`, await until(async () => (await tipText()).endsWith(`· ${word(k)}`), 10000), await tipText());
    check(`${k}: the rail status tooltip has no "1 missions"`, !ONE_MISSIONS.test(await tipText()), await tipText());
    await mini.blur().catch(() => {});
  }
  await p.unroute(LIST).catch(() => {});
  await p.unroute(ONE).catch(() => {});
  await p.unroute(HEALTH).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
