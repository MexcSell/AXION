// api mode: Settings › Forecasts with an empty record, when a later re-read of GET /me/forecasts fails.
// The first read answers an empty ledger (built by the script): "No forecasts yet" shows. Then every GET /me/forecasts fails
// while `failing` is set and a task.reviewed event (handed to the sync through the test hook window.__axion.liveEvent)
// re-reads the ledger. Only the "Forecasts may be out of date" alert ([data-forecasts-stale]) with Retry shows: never
// "No forecasts yet" beside it. The flag is cleared just before the Retry click (StrictMode runs effects twice): the alert
// goes and "No forecasts yet" is back. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-my-forecasts-stale-empty.mjs  (the base URL comes from _base.mjs)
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

const edges = [[0, 0.1], [0.1, 0.2], [0.2, 0.3], [0.3, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1]];
const ledger = {
  forecaster: { id: 'u-luca', name: 'Luca' },
  question: 'Will the first review accept this task?',
  method: 'Brier score and log loss of each resolved forecast.',
  clamp: { lo: 0.01, hi: 0.99 },
  counts: { total: 0, open: 0, void: 0, resolved: 0, late: 0 },
  meanBrier: null, meanLogLoss: null,
  calibration: edges.map(([lo, hi]) => ({ lo, hi, n: 0, rate: null, meanForecast: null })),
  skill: { state: 'not_enough_evidence', n: 0, needed: 10, meanBrier: null, baselineBrier: null, skill: null, text: 'not enough evidence (0 of 10)' },
  byClass: [],
  forecasts: [],
};

try {
  let failing = false, failed = 0, through = 0;
  await p.route(/\/api\/v1\/me\/forecasts(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(ledger) }).catch(() => {});
  });

  await p.goto(base + '/settings?tab=forecasts', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const box = p.locator('[data-forecasts]');
  const stale = p.locator('[data-forecasts-stale]');
  const empty = () => p.getByText('No forecasts yet').count();

  check('Settings › Forecasts shows the empty record', await until(async () => (await box.count()) === 1, 15000));
  check('"No forecasts yet" shows after the empty read', await until(async () => (await empty()) === 1, 5000));
  check('no stale alert after a good read', (await stale.count()) === 0);
  check('test hooks present', await until(() => p.evaluate(() => typeof window.__axion?.liveEvent === 'function'), 10000));

  failing = true;
  const failedBefore = failed;
  const handed = await p.evaluate(() => window.__axion.liveEvent('task.reviewed', { type: 'task.reviewed', subject: { kind: 'task', id: 't-fc-stale-empty' }, payload: { taskId: 't-fc-stale-empty' } }));
  check('the review event reached the sync', handed === true, String(handed));
  check('the re-read was answered with the mocked failure', await until(async () => failed > failedBefore, 10000), `failed ${failed}`);
  check('the stale alert is visible', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  const t = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the forecasts may be out of date', /Forecasts may be out of date:/.test(t), t);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a visible Retry button', (await retry.count()) === 1 && await retry.isVisible());
  check('"No forecasts yet" is not shown beside the stale alert', await until(async () => (await empty()) === 0, 5000));
  check('the page does not fall back to the load error', (await p.getByText('Forecasts were not loaded').count()) === 0);

  const throughBefore = through;
  failing = false;
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > throughBefore, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry "No forecasts yet" is back', await until(async () => (await empty()) === 1, 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
