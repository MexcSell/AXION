// H6 (api mode): the loading texts of Org Coverage, the skill ratings and the mission Ledger tab are inside the shared
// LiveStatus live region, so a screen reader hears them. Each data request is held open (loading: role=status with the
// loading text) or answered with a 500 (error: the skill-ratings and coverage failures are in role=alert).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/h6-live-loading.mjs"  (the base URL comes from _base.mjs)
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

// hold (mode 'slow') or fail (mode 'fail') the GET requests matching re; returns a release function
const gate = async (re, mode) => {
  let release; const open = new Promise((r) => { release = r; });
  const h = async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (mode === 'slow') { await open; return route.continue().catch(() => {}); }
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) });
  };
  await p.route(re, h);
  return async () => { release(); await p.unroute(re, h).catch(() => {}); };
};
const texts = (scope, role) => scope.locator(`[role=${role}]`).evaluateAll((els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));
const live = async (name, scope, role, re) => {
  let seen = [];
  const ok = await until(async () => { seen = await texts(scope, role); return seen.some((t) => re.test(t)); }, 15000);
  check(name, ok, ok ? '' : `saw: ${seen.join(' | ').slice(0, 160)}`);
};
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
const panel = (title) => p.locator('.panel', { has: p.locator('.panel-title', { hasText: title }) });

try {
  // (a) Operations > Agents > Policies: Org Coverage, loading then failed
  const COV = /\/api\/v1\/organization\/coverage(\?|$)/;
  let rel = await gate(COV, 'slow');
  await goto('/operations?tab=agents&sub=policies');
  await live('Org Coverage: "Loading coverage…" is in role=status', panel('Org Coverage'), 'status', /^Loading coverage…$/);
  await rel();
  rel = await gate(COV, 'fail');
  await goto('/operations?tab=agents&sub=policies');
  await live('Org Coverage: the failed-load text is in role=alert', panel('Org Coverage'), 'alert', /Coverage not loaded/);
  await rel();

  // (b) Agent profile > Performance: the skill ratings, loading then failed
  const SK = /\/api\/v1\/agents\/[^/]+\/skills(\?|$)/;
  rel = await gate(SK, 'slow');
  await goto('/agents/planner-01?tab=performance');
  await live('Skill ratings: "Loading the skill ratings…" is in role=status', panel('Skills by task class'), 'status', /^Loading the skill ratings…$/);
  await rel();
  rel = await gate(SK, 'fail');
  await goto('/agents/planner-01?tab=performance');
  await live('Skill ratings: the failed-load text is in role=alert', panel('Skills by task class'), 'alert', /\S/);
  await rel();

  // (c) Mission > Ledger tab: loading, then failed (the failure keeps its own error panel)
  // G1: a mission of our own (the first one the API lists is a seeded DEMO mission, which the web client hides since d637bc6c)
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const made = await p.request.post(base + '/api/v1/missions', { data: { text: 'Ledger loading check mission.', files: [], shared: false }, headers: { 'x-csrf': me.me.csrf, 'idempotency-key': `h6-ledger-${Date.now()}` } });
  const ms = [(await made.json().catch(() => ({}))).mission].filter(Boolean);
  check('a mission exists', ms.length > 0, String(made.status()));
  if (ms.length) {
    const LD = /\/api\/v1\/missions\/[^/]+\/ledgers(\?|$)/;
    rel = await gate(LD, 'slow');
    await goto(`/missions/${ms[0].id}?tab=ledger`);
    await live('Ledger tab: "Loading the ledgers…" is in role=status', p.locator('.ld-root'), 'status', /^Loading the ledgers…$/);
    await rel();
    rel = await gate(LD, 'fail');
    await goto(`/missions/${ms[0].id}?tab=ledger`);
    check('Ledger tab: the failed load shows the error state', await until(async () => (await p.locator('.ld-root[data-ledger-state="error"]').count()) > 0, 15000));
    await rel();
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
