// api mode: the Org Coverage card (Agents > Policies) uses a plural label on a fact row that lists several items and
// the singular label for exactly one item. GET /organization/coverage is answered with the real body, with the
// agentsWithoutDuty, managersWithoutReports and deptsWithoutHead lists replaced: first two items each, then one.
// Checks: [data-cov-fact=noduty] reads "Agents with no duty:" / "Agent with no duty:", and the same for noreports
// ("Managers with no reports:") and nohead ("Departments without a head:").
// Run: ./scripts/api-e2e.sh api-coverage-fact-plurals.mjs  (DATA_MODE=api; the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const agents = ((await (await p.request.get(base + '/api/v1/agents')).json()).agents ?? []).map((a) => a.id);
  check('the catalog has at least two agents', agents.length >= 2, String(agents.length));
  const [a1, a2] = agents;

  let count = 2, served = 0;
  await p.route(/\/api\/v1\/organization\/coverage(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const r = await p.request.get(route.request().url());
    const body = await r.json().catch(() => null);
    if (!body || !body.coverage) return route.continue().catch(() => {});
    const two = count > 1;
    body.coverage.agentsWithoutDuty = two ? [a1, a2] : [a1];
    body.coverage.managersWithoutReports = two ? [a1, a2] : [a2];
    body.coverage.deptsWithoutHead = two ? ['Plural Dept A', 'Plural Dept B'] : ['Plural Dept A'];
    served++;
    return route.fulfill({ status: r.status(), contentType: 'application/json', body: JSON.stringify(body) });
  });

  const cases = [
    { cov: 'noduty', one: 'Agent with no duty:', many: 'Agents with no duty:' },
    { cov: 'noreports', one: 'Manager with no reports:', many: 'Managers with no reports:' },
    { cov: 'nohead', one: 'Department without a head:', many: 'Departments without a head:' },
  ];
  const facts = p.locator('[data-coverage-card] [data-coverage="active"]');
  const label = async (cov) => { const el = facts.locator(`[data-cov-fact="${cov}"] b`); return (await el.count()) ? (await el.first().innerText()).trim() : ''; };

  for (const n of [2, 1]) {
    count = n;
    served = 0;
    await p.goto(base + '/operations?tab=agents&sub=policies', { waitUntil: 'domcontentloaded' });
    await settle(p);
    check(`(${n}) the coverage facts are shown`, await until(async () => (await facts.count()) === 1, 20000));
    check(`(${n}) the mocked coverage was served`, served > 0, String(served));
    for (const c of cases) {
      const want = n > 1 ? c.many : c.one;
      const ok = await until(async () => (await label(c.cov)) === want, 10000);
      check(`(${n}) [data-cov-fact=${c.cov}] reads "${want}"`, ok, await label(c.cov));
    }
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
