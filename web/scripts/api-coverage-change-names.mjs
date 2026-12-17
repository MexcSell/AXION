// api mode: the proposal card's "Roles and structure" list shows an agent's catalog name in MANAGER_ORPHANED, not the raw id.
// The script stores a real proposal (drops the writer line, as api-c20.mjs does), then mocks the proposal list so that
// proposal's dry run carries two MANAGER_ORPHANED changes: one for a catalog agent and one for an id that is not in the catalog.
// Checks: the catalog agent's row shows its name and not its id; the unknown id is shown as given.
// Run: ./scripts/api-e2e.sh api-coverage-change-names.mjs  (DATA_MODE=api; the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
let csrf = '', k = 0;
const call = async (method, path, data) => {
  if (!csrf && method !== 'GET') csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const headers = method !== 'GET' ? { 'x-csrf': csrf, 'idempotency-key': `cov-names-${Date.now()}-${k++}` } : {};
  const r = method === 'GET' ? await p.request.get(base + '/api/v1' + path) : await p.request.post(base + '/api/v1' + path, { data, headers });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};
const UNKNOWN = 'no-such-agent-zz9';

try {
  // a catalog agent whose name differs from its id
  const agents = (await call('GET', '/agents')).body.agents ?? [];
  const known = agents.find((a) => a.id === 'writer-01' && a.name && a.name !== a.id) ?? agents.find((a) => a.name && a.name !== a.id && !a.name.includes(a.id));
  check('the catalog has an agent whose name differs from its id', !!known, known ? `${known.id} = ${known.name}` : 'none');

  // a real stored proposal to attach the mocked changes to
  const g = (await call('GET', '/organization/graph')).body;
  const drop = (g.edges ?? []).find((e) => e.subordinateId === 'writer-01') ?? (g.edges ?? [])[0];
  const edges = (g.edges ?? []).filter((e) => e !== drop);
  const made = await call('POST', '/organization/proposals', { title: 'Coverage names check', why: 'coverage names check', baseline: 'No change: keep the current chart.', expectedCost: 'No added cost is expected here.', baseRevision: g.revision?.seq, edges });
  const pid = made.body.proposal?.id;
  check('the proposal is stored', made.status === 201 && !!pid, String(made.status));

  if (known && pid) {
    const changes = [
      { code: 'MANAGER_ORPHANED', agentId: known.id, message: `${known.id} would manage nobody.` },
      { code: 'MANAGER_ORPHANED', agentId: UNKNOWN, message: `${UNKNOWN} would manage nobody.` },
    ];
    let served = 0;
    const re = /\/api\/v1\/organization\/proposals(\?.*)?$/;
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const r = await p.request.get(route.request().url());
      const body = await r.json().catch(() => null);
      if (!body || !Array.isArray(body.proposals)) return route.continue().catch(() => {});
      for (const x of body.proposals) {
        if (x.id !== pid) continue;
        const cov = x.result?.coverage ?? { current: null, proposed: null, changes: [] };
        x.result = { ...(x.result ?? {}), coverage: { ...cov, current: cov.current ?? cov.proposed, proposed: cov.proposed ?? cov.current, changes } };
        served++;
      }
      return route.fulfill({ status: r.status(), contentType: 'application/json', body: JSON.stringify(body) });
    });

    await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
    await settle(p);
    const pc = p.locator(`[data-proposal="${pid}"]`);
    const rows = pc.locator('[data-cov-change="MANAGER_ORPHANED"]');
    check('the proposal card shows both MANAGER_ORPHANED rows', await until(async () => (await rows.count()) === 2, 15000), String(await rows.count()));
    check('the mocked dry run was served', served > 0, String(served));
    const texts = await rows.allInnerTexts();
    const knownRow = texts.find((t) => t.includes(known.name)) ?? '';
    check('the catalog agent row shows the agent name', await until(async () => (await rows.allInnerTexts()).some((t) => t.includes(`${known.name} would manage nobody`))), texts.join(' | '));
    check('the catalog agent row does not show the raw id', !!knownRow && !(await rows.allInnerTexts()).some((t) => t.includes(`${known.id} would manage nobody`)), texts.join(' | '));
    check('an unknown agent id is shown as given', (await rows.allInnerTexts()).some((t) => t.includes(`${UNKNOWN} would manage nobody`)), texts.join(' | '));
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
