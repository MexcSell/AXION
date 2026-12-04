// api mode: System Operations › Queues, the Review capacity panel when a read of GET /review-capacity fails.
// (1) A first load that fails shows the bare error with Retry (no "out of date" text, there are no numbers yet); Retry loads the cells.
// (2) After a good load, GET /review-capacity fails and "Refresh now" is clicked: the arrivals/median cells stay and a role=alert says
//     the numbers may be out of date, with Retry. The flag is cleared, Retry is clicked and the alert is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-review-capacity-stale.mjs"  (the base URL comes from _base.mjs)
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

try {
  // GET /review-capacity answers 500 while `failing` is set, until just before the Retry click (StrictMode runs effects twice)
  let failing = true, failed = 0, through = 0;
  await p.route(/\/api\/v1\/review-capacity(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=queues', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-review-capacity]');
  const alert = panel.locator('[role=alert]').filter({ has: p.getByRole('button', { name: 'Retry' }) });
  const arrivals = p.locator('[data-cell="arrivals"]');
  const median = p.locator('[data-cell="median"]');

  // (1) the first load fails: the bare error with Retry, no "out of date"
  check('First load: the panel is in the error state', await until(async () => (await panel.getAttribute('data-review-capacity')) === 'error', 15000));
  check('First load: the mocked failure was served', failed > 0, String(failed));
  check('First load: an error with Retry shows', (await alert.count()) === 1);
  const firstText = (await alert.count()) ? await alert.innerText() : '';
  check('First load: no "out of date" text', !/out of date/i.test(firstText) && (await panel.getByText(/out of date/i).count()) === 0, firstText);
  check('First load: no cells', (await p.locator('[data-cell]').count()) === 0);
  check('First load: no read got through before Retry', through === 0, `through ${through}`);
  failing = false;
  await alert.getByRole('button', { name: 'Retry' }).click();
  check('First load: Retry loads the aggregate', await until(async () => (await panel.getAttribute('data-review-capacity')) === 'ready', 15000));
  check('First load: after Retry the cells show', await until(async () => (await arrivals.count()) === 1 && (await median.count()) === 1, 5000));
  check('First load: after Retry no alert', await until(async () => (await alert.count()) === 0, 5000));

  // (2) Refresh now fails after a good load: the numbers stay with a "may be out of date" alert and Retry
  const arrivalsText = await arrivals.innerText();
  const medianText = await median.innerText();
  failed = 0; through = 0; failing = true;
  await p.locator('.ops-review-capacity').getByRole('button', { name: 'Refresh now', exact: true }).click();
  check('Refresh: the mocked failure was served', await until(async () => failed > 0, 10000), String(failed));
  check('Refresh: a role=alert with Retry appears', await until(async () => (await alert.count()) === 1, 10000));
  const text = (await alert.count()) ? await alert.innerText() : '';
  check('Refresh: the alert says the numbers may be out of date', /may be out of date/.test(text), text);
  check('Refresh: the alert says they are from the last successful read', /last successful read/.test(text), text);
  check('Refresh: the arrivals and median cells stay', (await arrivals.count()) === 1 && (await median.count()) === 1);
  check('Refresh: the cells keep their numbers', (await arrivals.innerText()) === arrivalsText && (await median.innerText()) === medianText);
  check('Refresh: no read got through before Retry', through === 0, `through ${through}`);
  failing = false;
  await alert.getByRole('button', { name: 'Retry' }).click();
  check('Refresh: the Retry click sends the read', await until(async () => through > 0, 3000, 25), `through ${through}`);
  check('Refresh: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('Refresh: no "out of date" text after Retry', (await panel.getByText(/out of date/i).count()) === 0);
  check('Refresh: after Retry the cells show', (await arrivals.count()) === 1 && (await median.count()) === 1);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
