// api mode: the top bar Bell button's label (aria-label and tooltip) says "1 approval" for one pending approval and
// "2 approvals" for two. The script creates its own mission (_mission.mjs: the seeded DEMO missions are hidden by the web
// client) and answers GET /api/v1/approvals with one, then two, pending approvals of that mission.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/topbar-approvals-plural.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();

try {
  const id = await newMission(p, base, 'topbar-approvals-plural');
  check('a mission of our own exists', !!id, String(id));

  const fake = (i) => ({
    id: `appr-plural-${i}`, missionId: id, agentId: 'agent-x', title: `Plural check ${i}`, detail: 'Label check',
    risk: 'low', kind: 'question', expiresMin: 60, agoMin: 1, status: 'pending', state: 'pending', digest: `d${i}`,
  });
  let count = 1, served = 0;
  const LIST = /\/api\/v1\/approvals(\?.*)?$/;
  await p.route(LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    served++;
    const approvals = Array.from({ length: count }, (_, i) => fake(i + 1));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ approvals }) }).catch(() => {});
  });

  const bell = p.locator('button[aria-label^="Notifications ("]').first();
  const label = async () => (await bell.getAttribute('aria-label').catch(() => '')) ?? '';

  // one pending approval
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' });
  check('one: the approvals list was served', await until(async () => served > 0, 15000), `served ${served}`);
  check('one: the Bell label says "1 approval)"', await until(async () => (await label()).includes('1 approval)'), 15000), await label());
  check('one: the Bell label does not say "1 approvals"', !(await label()).includes('1 approvals'), await label());

  // two pending approvals
  count = 2;
  const before = served;
  await p.goto(base + '/missions', { waitUntil: 'domcontentloaded' });
  check('two: the approvals list was served again', await until(async () => served > before, 15000), `served ${served}`);
  check('two: the Bell label says "2 approvals)"', await until(async () => (await label()).includes('2 approvals)'), 15000), await label());

  await p.unroute(LIST).catch(() => {});
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
