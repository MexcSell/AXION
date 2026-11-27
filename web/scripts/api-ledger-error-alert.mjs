// api mode: the Ledger tab's failed-load texts are inside the shared LiveStatus live region (role=alert), so a screen
// reader hears them: 'Could not load the ledgers' (the ledgers GET answered with a 500) and the version diff's
// 'Could not load both versions.' (the version GETs answered with a 500, after picking two versions).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-error-alert.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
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

// fail the GET requests matching re with a 500; returns a release function
const gate = async (re) => {
  const h = async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) });
  };
  await p.route(re, h);
  return async () => { await p.unroute(re, h).catch(() => {}); };
};
const texts = (scope, role) => scope.locator(`[role=${role}]`).evaluateAll((els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));
const live = async (name, scope, role, re) => {
  let seen = [];
  const ok = await until(async () => { seen = await texts(scope, role); return seen.some((t) => re.test(t)); }, 15000);
  check(name, ok, ok ? '' : `saw: ${seen.join(' | ').slice(0, 160)}`);
};
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
let csrf = '';
const call = async (method, path, data, headers = {}) => {
  if (!csrf && method !== 'GET') csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const r = method === 'GET' ? await p.request.get(base + '/api/v1' + path, { headers }) : await p.request.post(base + '/api/v1' + path, { data, headers: { 'x-csrf': csrf, ...headers } });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};

try {
  // a mission of our own with three task ledger versions, so two versions can be picked for the diff
  const created = await call('POST', '/missions', { text: 'Ledger error alert check mission.', files: [], shared: false }, { 'idempotency-key': `ledger-alert-${Date.now()}` });
  const id = created.body.mission?.id;
  check('a mission exists', !!id, String(created.status));
  if (id) {
    const body = (given) => ({ facts: { given: given.map((text) => ({ text })), to_look_up: [], to_derive: [], guesses: [] }, steps: [] });
    let okSaves = true;
    for (let v = 0; v < 3; v++) okSaves = okSaves && (await call('POST', `/missions/${id}/ledgers/task`, { baseVersion: v, body: body([`fact ${v + 1}`]) })).status === 201;
    check('three task ledger versions are saved', okSaves);

    // (a) the ledgers GET fails: the error state is in role=alert
    const LD = /\/api\/v1\/missions\/[^/]+\/ledgers(\?|$)/;
    let rel = await gate(LD);
    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the failed load shows the error state', await until(async () => (await p.locator('.ld-root[data-ledger-state="error"]').count()) > 0, 15000));
    await live('Ledger tab: "Could not load the ledgers" is in role=alert', p.locator('.ld-root'), 'alert', /Could not load the ledgers/);
    await rel();

    // (b) the ledgers load normally, the version GETs fail; pick two versions: the diff's failure is in role=alert
    const VER = /\/api\/v1\/missions\/[^/]+\/ledgers\/(task|progress)\/\d+(\?|$)/;
    rel = await gate(VER);
    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    await p.getByLabel('Compare to version').selectOption('3');
    await p.getByLabel('Compare from version').selectOption('1');
    await live('Version diff: "Could not load both versions" is in role=alert', p.locator('[data-ledger-diff]'), 'alert', /Could not load both versions/);
    const cls = await p.locator('[data-ledger-diff] [role=alert]').first().getAttribute('class').catch(() => '');
    check('Version diff: the failure text keeps its classes', cls === 'dim ld-none', String(cls));
    await rel();
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
