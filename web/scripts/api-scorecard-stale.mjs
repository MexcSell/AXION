// api mode: the Company Scorecard panel (Overview) when a refresh of GET /company/scorecard and GET /company/throughput
// fails after a good load. The rows of the earlier read stay ([data-row]), the throughput chart stays ([data-tput-ready]),
// and each shows a role=alert "... may be out of date" with a Retry button; Retry reads again and, once the API
// recovers, both alerts are gone. The refresh is triggered the way the app does it on events: bumpScorecard.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-scorecard-stale.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET of both endpoints answers 500 while `failing` is set, until just before the Retry click (StrictMode runs
  // the effect twice in the dev server, and events may re-read, so the failure holds instead of failing once)
  let failing = false, failedSc = 0, failedTp = 0, through = 0;
  const mock = (onFail) => (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { onFail(); return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (failedSc + failedTp > 0) through++;
    return route.continue();
  };
  await p.route(/\/api\/v1\/company\/scorecard(\?|$)/, mock(() => { failedSc++; }));
  await p.route(/\/api\/v1\/company\/throughput(\?|$)/, mock(() => { failedTp++; }));

  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('section[data-scorecard]');
  const rows = panel.locator('[data-row]');
  const chart = panel.locator('[data-tput-ready="1"]');
  const scAlert = panel.locator('[role=alert][data-scorecard-stale]');
  const tpAlert = panel.locator('[role=alert][data-tput-stale]');
  check('the first load shows the scorecard rows', await until(async () => (await panel.getAttribute('data-scorecard')) === 'ready' && (await rows.count()) > 0, 20000));
  check('the first load shows the throughput chart', await until(async () => (await chart.count()) === 1, 15000));
  check('no alert after a good load', (await panel.locator('[role=alert]').count()) === 0);
  const rowCount = await rows.count();

  // a later refresh fails
  failing = true;
  await p.evaluate(async () => { (await import('/src/api/scorecard.ts')).bumpScorecard(); });
  check('the scorecard refresh was answered with the mocked failure', await until(async () => failedSc > 0, 10000), String(failedSc));
  check('the throughput refresh was answered with the mocked failure', await until(async () => failedTp > 0, 10000), String(failedTp));
  check('a scorecard "may be out of date" alert appears', await until(async () => (await scAlert.count()) === 1, 10000));
  check('a throughput "may be out of date" alert appears', await until(async () => (await tpAlert.count()) === 1, 10000));
  const scText = (await scAlert.count()) ? await scAlert.innerText() : '';
  const tpText = (await tpAlert.count()) ? await tpAlert.innerText() : '';
  check('the scorecard alert says the rows may be out of date', /may be out of date/.test(scText), scText);
  check('the scorecard alert carries the error text', scText.includes('mocked failure'), scText);
  check('the throughput alert says the chart may be out of date', /may be out of date/.test(tpText), tpText);
  check('the throughput alert carries the error text', tpText.includes('mocked failure'), tpText);
  const retry = scAlert.getByRole('button', { name: 'Retry' });
  check('the scorecard alert holds a Retry button', (await retry.count()) === 1);
  check('the throughput alert holds a Retry button', (await tpAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('the rows of the earlier read stay', (await rows.count()) === rowCount, `${await rows.count()} of ${rowCount}`);
  check('the panel stays ready (no fallback to the error state)', (await panel.getAttribute('data-scorecard')) === 'ready');
  check('the throughput chart stays', (await chart.count()) === 1);
  check('no "not loaded" throughput alert', (await panel.locator('[data-tput-error]').count()) === 0);

  // the API recovers; Retry reads again and both alerts clear
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the reads within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the scorecard alert is gone', await until(async () => (await scAlert.count()) === 0, 10000));
  check('after Retry the throughput alert is gone', await until(async () => (await tpAlert.count()) === 0, 10000));
  check('after Retry the rows are shown', (await rows.count()) === rowCount);
  check('after Retry the chart is shown', (await chart.count()) === 1);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
