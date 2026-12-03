// api mode: Results › Releases when a Refresh of GET /releases fails after an earlier good load.
// The release rows of the earlier load stay, and a role=alert ([data-stale="releases"]) says the refresh failed and the
// records shown may be out of date, with a Retry button. Retry reads again; on success the alert is gone and the rows are
// the ones of the new response. GET /releases is answered by the script (fixed rows), so the check does not depend on the seed.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-results-refresh-keep.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

const release = (id, version, what) => ({
  id, version, what, changePaths: ['web/src/pages/Results.tsx'], guardedPaths: [], fromApprovals: [], guardrailApprovalId: null,
  releasedBy: 'rk-user', releasedByName: 'Refresh Keep', createdAt: '2026-01-02T03:04:05.000Z',
});
const list = (releases) => ({ releases, lastGood: null, rollbackTargets: [], marks: [] });
const FIRST = list([release('rk-r1', '9.1.0', 'First load: release one.'), release('rk-r2', '9.0.0', 'First load: release two.')]);
const SECOND = list([release('rk-r3', '9.2.0', 'Second load: release three.'), release('rk-r1', '9.1.0', 'First load: release one.'), release('rk-r2', '9.0.0', 'First load: release two.')]);
const whats = (l) => l.releases.map((r) => r.what);

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // phase 'first': the first list; 'fail': every read answers 500 until just before the Retry click (StrictMode runs the
  // effect twice in dev, so the failure holds instead of failing once); 'second': the new list
  let phase = 'first', failed = 0, through = 0;
  await p.route(/\/api\/v1\/releases(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (phase === 'second') through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(phase === 'first' ? FIRST : SECOND) });
  });

  await p.goto(base + '/results?tab=releases', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const shown = () => p.locator('.subpanel p').allInnerTexts();
  const stale = p.locator('[role="alert"][data-stale="releases"]');
  check('the first load shows the release rows', await until(async () => JSON.stringify(await shown()) === JSON.stringify(whats(FIRST)), 20000), JSON.stringify(await shown()));
  check('no stale alert after a good load', (await stale.count()) === 0);

  // the refresh fails
  phase = 'fail';
  const refresh = p.getByRole('button', { name: 'Refresh', exact: true });
  check('the Releases panel has a Refresh button', (await refresh.count()) === 1);
  await refresh.click();
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('a role=alert appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the records may be out of date', /Refresh failed, the records shown may be out of date/.test(text), text);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('the release rows of the earlier load remain visible', JSON.stringify(await shown()) === JSON.stringify(whats(FIRST)) && await p.locator('.subpanel').first().isVisible(), JSON.stringify(await shown()));
  check('no Loading text while the earlier rows are shown', (await p.getByText('Loading releases…').count()) === 0);
  check('the first-load error is not shown instead', (await p.locator('[data-releases-error]').count()) === 0);

  // the route works again; Retry reads the new list
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'second';
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the rows match the new response', await until(async () => JSON.stringify(await shown()) === JSON.stringify(whats(SECOND)), 10000), JSON.stringify(await shown()));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
