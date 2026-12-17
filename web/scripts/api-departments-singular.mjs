// api mode: the Departments card (Agents > Departments in System Operations) says "1 active mission" and "N of 1 member staffed"
// in its screen-reader labels, matching the visible wording. GET /departments is answered with one department: first with one
// member and one active mission, then (after a re-read via bumpDepartments) with two members and two active missions, where the
// plural wording must come back. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-departments-singular.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const DEPT = 'Singular Test Dept';
const dept = (n) => ({
  name: DEPT,
  headAgentId: null,
  gmReports: [],
  memberIds: Array.from({ length: n }, (_, k) => `sg-agent-${k + 1}`),
  staffedAgents: n === 1 ? 0 : 1,
  activeMissions: n,
  openTasks: { running: 0, waiting: 0, failed: 0 },
  outcomes: { passed: 0, failed: 0, retried: 0, n: 0 },
  lastOrgChange: null,
  evidence: `${n} mocked members`,
});

try {
  let size = 1, served = 0;
  await p.route(/\/api\/v1\/departments(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    served++;
    const q = new URL(route.request().url()).searchParams;
    const window = q.get('window') || '30d';
    const now = new Date().toISOString();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ window, from: now, to: now, includeDemo: q.get('includeDemo') === '1', departments: [dept(size)] }) }).catch(() => {});
  });

  await p.goto(base + '/operations?tab=agents&sub=departments', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const card = p.locator(`[data-dept="${DEPT}"]`);
  const link = card.locator('[data-v="missions"]');
  const ring = card.locator('.dpa-ring');
  const members = card.locator('.dpa-members');
  const label = async (l) => ((await l.count()) ? await l.getAttribute('aria-label') : null);

  check('the panel is data-departments=ready', await until(async () => (await p.locator('[data-departments="ready"]').count()) === 1, 20000));
  check('the mocked department was served', served > 0, `served ${served}`);
  check('the card shows with one member', await until(async () => (await card.count()) === 1 && (await card.getAttribute('data-members')) === '1', 10000));
  let l = await label(link);
  check('missions link aria-label is "1 active mission"', l === '1 active mission', String(l));
  l = await label(ring);
  check('ring aria-label is "0 of 1 member staffed"', l === '0 of 1 member staffed', String(l));
  l = await label(members);
  check('members row aria-label is "1 member"', l === '1 member', String(l));
  const vis = (await link.count()) ? (await link.innerText()).trim() : '';
  check('visible missions text is "1 mission"', vis === '1 mission', vis);

  size = 2;
  const before = served;
  await p.evaluate(async () => { (await import('/src/api/departments.ts')).bumpDepartments(); });
  check('the re-read was served', await until(async () => served > before, 10000), `served ${served}`);
  check('the card shows two members', await until(async () => (await card.getAttribute('data-members')) === '2', 10000));
  l = await label(link);
  check('missions link aria-label is "2 active missions"', l === '2 active missions', String(l));
  l = await label(ring);
  check('ring aria-label is "1 of 2 members staffed"', l === '1 of 2 members staffed', String(l));
  l = await label(members);
  check('members row aria-label is "2 members"', l === '2 members', String(l));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
