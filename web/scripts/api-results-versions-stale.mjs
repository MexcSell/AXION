// api mode: Results › Library, an artifact's open version list when the Artifacts Refresh re-reads it.
// Refresh re-reads the open version list too (GET /artifacts/:id). When that re-read fails, the versions of the earlier load
// stay listed and a role=alert ([data-stale="versions"]) says they may be out of date, with a Retry button; Retry reads again,
// the versions are listed and the alert is gone. After a successful Refresh the list shows a newly added version.
// GET /artifacts and GET /artifacts/:id are answered by the script (fixed records), so the check does not depend on the seed.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-results-versions-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];

const ID = 'vs-artifact-1';
const version = (n) => ({
  version: n, sha256: String(n).repeat(64).slice(0, 64), sizeBytes: 1000 * n, mediaType: 'text/plain', producer: 'versions-stale',
  producerKind: 'user', recordedBy: 'vs-user', recordedByName: 'Versions Stale', createdAt: '2026-01-02T03:04:05.000Z',
});
const artifact = (count) => ({ id: ID, name: 'vs-report.txt', createdBy: 'vs-user', createdByName: 'Versions Stale', createdAt: '2026-01-02T03:04:05.000Z', versionCount: count, latest: version(count) });
const versionsOf = (count) => Array.from({ length: count }, (_, i) => version(count - i)); // newest first

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // count: how many versions the artifact has; failing: every detail read answers 500 until just before the Retry click
  // (StrictMode runs effects twice in dev, so the failure holds instead of failing once)
  let count = 2, failing = false, failed = 0, detailReads = 0;
  await p.route(/\/api\/v1\/artifacts(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ artifacts: [artifact(count)] }) });
  });
  await p.route(/\/api\/v1\/artifacts\/[^/?]+(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    detailReads++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ artifact: artifact(count), versions: versionsOf(count) }) });
  });

  await p.goto(base + '/results?tab=library', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const open = p.locator('.subpanel button.ghost').first();
  check('the artifact row is listed', await until(async () => (await open.count()) === 1, 20000));
  await open.click();
  const shown = async () => (await p.locator('[data-versions] li').allInnerTexts()).map((t) => (/^v(\d+)/.exec(t.trim()) ?? [])[1]).join(',');
  const stale = p.locator('[data-stale="versions"]');
  check('the open artifact lists its versions', await until(async () => (await shown()) === '2,1', 15000), await shown());
  check('no stale alert after a good load', (await stale.count()) === 0);

  // the re-read of the versions fails
  failing = true;
  const refresh = p.getByRole('button', { name: 'Refresh', exact: true });
  check('the Artifacts panel has a Refresh button', (await refresh.count()) === 1);
  await refresh.click();
  check('Refresh re-reads the open version list (answered with the mocked failure)', await until(async () => failed > 0, 10000), String(failed));
  check('the stale alert appears', await until(async () => (await stale.count()) === 1, 10000));
  check('[data-stale=versions] has role=alert', (await stale.count()) === 1 && (await stale.getAttribute('role')) === 'alert');
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the records may be out of date', /may be out of date/.test(text), text);
  check('the versions of the earlier load are still listed', (await shown()) === '2,1', await shown());
  check('no Loading text while the earlier versions are shown', (await p.getByText('Loading versions…').count()) === 0);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);

  // the route works again; Retry restores the versions
  const before = detailReads;
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => detailReads > before, 2000, 25), `reads ${detailReads}`);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the versions are listed', await until(async () => (await shown()) === '2,1', 10000), await shown());

  // a version is added; a successful Refresh shows it in the open list
  count = 3;
  await refresh.click();
  check('after a successful Refresh the list shows the newly added version', await until(async () => (await shown()) === '3,2,1', 10000), await shown());
  check('after a successful Refresh the count reads 3 versions', await until(async () => /3 versions/.test(await open.innerText()), 10000), await open.innerText());
  check('no stale alert after a successful Refresh', (await stale.count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
