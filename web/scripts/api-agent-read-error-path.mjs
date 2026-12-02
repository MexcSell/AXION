// api mode: an agent read (useRead in web/src/api/agents.ts) shows only the error of the path it asked for. GET /agents/A
// fails (held failing for the whole script, so StrictMode's double effects cannot clear it), A's profile shows the
// "versions could not be read" alert; then the app moves to B's profile (in-app navigation, B's read held pending) and
// A's error text must never appear there. The rule itself (readForPath) is also checked directly: with the path of B it
// must hide the error that was read for A, while for A's own path it keeps it.
// Run: ./scripts/api-e2e.sh api-agent-read-error-path.mjs  (the base URL comes from _base.mjs)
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
const held = [];

try {
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const [A, B] = list.agents ?? [];
  check('two agents exist', !!A?.id && !!B?.id);
  if (A?.id && B?.id) {
    const A_MSG = `agent A read failed ${A.id}`;
    // only GET /agents/<id> itself (not /agents or /agents/<id>/...)
    const esc = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    const one = (id) => new RegExp('/api/v1/agents/' + esc(id) + '(\\?|$)');
    let failA = true, holdB = true, servedA = 0, heldB = 0;
    await p.route(one(A.id), (route) => {
      if (route.request().method() === 'GET' && failA) { servedA++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: A_MSG }) }); }
      return route.continue();
    });
    await p.route(one(B.id), (route) => {
      if (route.request().method() === 'GET' && holdB) { heldB++; held.push(route); return undefined; }
      return route.continue();
    });

    await p.goto(base + `/agents/${A.id}?tab=evolution`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const alertA = p.locator('[role=alert]').filter({ hasText: 'versions could not be read' }).filter({ hasText: A_MSG });
    check("A's profile shows the 'versions could not be read' alert with A's error", await until(async () => (await alertA.count()) === 1, 15000));
    check('the mocked failure for A was served', servedA > 0, String(servedA));

    // the rule useRead applies, checked directly on the module the app runs (Vite dev server)
    const unit = await p.evaluate(async ({ a, b: bb, msg }) => {
      const m = await import('/src/api/agents.ts');
      if (typeof m.readForPath !== 'function') return { missing: true };
      const st = { path: `/agents/${a}`, data: null, error: msg };
      const withData = { path: `/agents/${a}`, data: ['v1'], error: msg };
      return { other: m.readForPath(st, `/agents/${bb}`), same: m.readForPath(st, `/agents/${a}`), otherData: m.readForPath(withData, `/agents/${bb}`), sameData: m.readForPath(withData, `/agents/${a}`) };
    }, { a: A.id, b: B.id, msg: A_MSG }).catch((e) => ({ failed: String(e) }));
    check('readForPath is exported by web/src/api/agents.ts', !unit.missing && !unit.failed, JSON.stringify(unit).slice(0, 200));
    check("readForPath hides A's error when the path is B's", unit.other?.error === null && unit.other?.data === null, JSON.stringify(unit.other));
    check("readForPath keeps A's error for A's own path", unit.same?.error === A_MSG, JSON.stringify(unit.same));
    check("readForPath hides A's data and error for B's path", unit.otherData?.data === null && unit.otherData?.error === null, JSON.stringify(unit.otherData));
    check("readForPath keeps A's data for A's own path", Array.isArray(unit.sameData?.data) && unit.sameData.data[0] === 'v1' && unit.sameData.error === A_MSG, JSON.stringify(unit.sameData));

    // in-app navigation to B (no reload), B's versions read held pending
    await p.evaluate((to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')); }, `/agents/${B.id}?tab=evolution`);
    check("B's profile opens", await until(async () => (await p.getByRole('heading', { name: B.name, exact: true }).count()) === 1, 10000));
    check("B's versions read was sent (and is held pending)", await until(async () => heldB > 0, 5000), String(heldB));
    let seen = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 2000) { if (await p.getByText(A_MSG).count()) { seen = true; break; } await new Promise((r) => setTimeout(r, 50)); }
    check("A's error text never appears on B's profile while B's read is pending", !seen);
    check("B's profile shows its own loading state", (await p.getByText('Loading versions…').count()) === 1);

    // let B's read through: B shows its versions, still without A's error
    holdB = false;
    for (const r of held.splice(0)) await r.continue().catch(() => undefined);
    check("B's versions appear once its read answers", await until(async () => (await p.locator('[data-versions]').count()) === 1, 10000));
    check("A's error text is not on B's profile after B's read", (await p.getByText(A_MSG).count()) === 0);
    failA = false;
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
for (const r of held.splice(0)) await r.continue().catch(() => undefined);
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
