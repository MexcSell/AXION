// api mode: Results › Library and Releases with empty lists, when a Refresh of GET /artifacts or GET /releases fails.
// Only the role=alert [data-stale] with Retry shows, never "No … have been recorded.", which would state as fact what
// the alert says may be out of date. After a successful Retry the alert is gone and the empty sentence comes back.
// Both lists are answered by the script (empty), so the check does not depend on the seed. The failure holds until just
// before the Retry click (StrictMode runs effects twice in dev).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-results-stale-empty.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const cases = [
  { tab: 'library', name: 'artifacts', route: /\/api\/v1\/artifacts(\?|$)/, body: { artifacts: [] }, sentence: 'No artifacts have been recorded.' },
  { tab: 'releases', name: 'releases', route: /\/api\/v1\/releases(\?|$)/, body: { releases: [], lastGood: null, rollbackTargets: [], marks: [] }, sentence: 'No releases have been recorded.' },
];

try {
  for (const c of cases) {
    let failing = false, failed = 0, through = 0;
    await p.route(c.route, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      through++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(c.body) }).catch(() => {});
    });

    await p.goto(base + '/results?tab=' + c.tab, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const empty = p.getByText(c.sentence, { exact: true });
    const recorded = p.getByText('have been recorded');
    const stale = p.locator(`[role="alert"][data-stale="${c.name}"]`);
    check(`${c.name}: the first load shows "${c.sentence}"`, await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 20000));
    check(`${c.name}: no stale alert after a good load`, (await stale.count()) === 0);

    // the refresh fails
    failing = true; failed = 0; through = 0;
    const refresh = p.getByRole('button', { name: 'Refresh', exact: true });
    check(`${c.name}: the panel has a Refresh button`, (await refresh.count()) === 1);
    if (await refresh.count()) await refresh.click();
    check(`${c.name}: the refresh was answered with the mocked failure`, await until(async () => failed > 0, 10000), String(failed));
    check(`${c.name}: a [data-stale] alert is visible`, await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
    const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
    check(`${c.name}: the alert says the records may be out of date`, /may be out of date/.test(text), text.slice(0, 160));
    const retry = stale.getByRole('button', { name: 'Retry' });
    check(`${c.name}: the alert holds a Retry button`, (await retry.count()) === 1);
    check(`${c.name}: "have been recorded" is not shown beside the alert`, (await recorded.count()) === 0);
    check(`${c.name}: the first-load error is not shown instead`, (await p.locator(`[data-${c.name}-error]`).count()) === 0);
    check(`${c.name}: no successful read before the Retry click`, through === 0, `through ${through}`);

    // Retry succeeds
    failing = false;
    if (await retry.count()) await retry.click();
    check(`${c.name}: the Retry click sends the read`, await until(async () => through > 0, 5000, 25), `through ${through}`);
    check(`${c.name}: after Retry the stale alert is gone`, await until(async () => (await stale.count()) === 0, 10000));
    check(`${c.name}: after Retry "${c.sentence}" comes back`, await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 10000));
    await p.unroute(c.route).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
