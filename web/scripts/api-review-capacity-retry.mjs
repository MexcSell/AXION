// api mode: System Operations › Queues, the Review capacity panel when its reads fail.
// (1) GET /review-capacity/people answers 500 while a flag is set: clicking Show gives a role=alert with Retry in the per-person
//     section (not "Reading people…" forever). The flag is cleared, Retry is clicked and the people table appears (one mocked row,
//     since the throw-away e2e database may have no decisions).
// (2) With 30d loaded, GET /review-capacity fails and 7d is picked: an error with Retry shows and the 30d cells are gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-review-capacity-retry.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator: only administrators may show the per-person table
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const PERSON = 'Mock Reviewer';
const fail500 = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) });
try {
  // per-person read: fails while `peopleFailing` is set (a dev StrictMode double effect may send a load twice)
  let peopleFailing = true, peopleFailed = 0, peopleThrough = 0;
  await p.route(/\/api\/v1\/review-capacity\/people(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (peopleFailing) { peopleFailed++; return fail500(route); }
    peopleThrough++;
    const windowDays = Number(new URL(route.request().url()).searchParams.get('windowDays'));
    const person = { userId: 'mock-user', name: PERSON, decided: 7, p50Ms: 60000, p95Ms: 120000, medianQueueSize: 1 };
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ windowDays, minPercentileN: 5, people: [person] }) });
  });
  // aggregate read: passes through to the server until `aggFailing` is set
  let aggFailing = false;
  const aggFailedDays = [];
  await p.route(/\/api\/v1\/review-capacity(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (aggFailing) { aggFailedDays.push(Number(new URL(route.request().url()).searchParams.get('windowDays'))); return fail500(route); }
    return route.continue();
  });

  await p.goto(base + '/operations?tab=queues', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('[data-review-capacity]');
  check('Review capacity: the 30d aggregate loads', await until(async () => (await panel.getAttribute('data-review-capacity')) === 'ready', 15000));
  check('Review capacity: the 30d cells show', (await p.locator('[data-cell="arrivals"]').count()) === 1);

  // (1) per-person read fails
  const people = p.locator('.rc-people');
  await people.getByRole('button', { name: 'Show' }).click();
  const peopleAlert = people.locator('[role=alert]').filter({ has: p.getByRole('button', { name: 'Retry' }) });
  check('People: the failed read shows a role=alert with Retry', await until(async () => (await peopleAlert.count()) === 1, 10000));
  check('People: the mocked failure was served', peopleFailed > 0, String(peopleFailed));
  check('People: no "Reading people…" while the read failed', (await people.getByText('Reading people…').count()) === 0);
  check('People: no people table while the read failed', (await p.locator('table[data-table="people"]').count()) === 0);
  check('People: the aggregate cells stay for the same window', (await p.locator('[data-cell="arrivals"]').count()) === 1);
  check('People: no request got through before Retry', peopleThrough === 0, `through ${peopleThrough}`);
  peopleFailing = false;
  await peopleAlert.getByRole('button', { name: 'Retry' }).click();
  check('People: the Retry click sends the read', await until(async () => peopleThrough > 0, 3000, 25), `through ${peopleThrough}`);
  check('People: after Retry the people table renders with its row', await until(async () => (await p.locator('table[data-table="people"] tr[data-person]').filter({ hasText: PERSON }).count()) === 1, 10000));
  check('People: after Retry the alert is gone', await until(async () => (await peopleAlert.count()) === 0, 5000));

  // (2) the aggregate fails on a window switch: the 30d numbers must not stay under 7d
  aggFailing = true;
  await p.getByRole('radiogroup', { name: 'Window' }).getByRole('radio', { name: '7d' }).click();
  check('Window: the 7d aggregate read was failed', await until(async () => aggFailedDays.includes(7), 5000), aggFailedDays.join(','));
  check('Window: the panel is in the error state', await until(async () => (await panel.getAttribute('data-review-capacity')) === 'error', 10000));
  check('Window: the panel is on 7d', (await panel.getAttribute('data-window')) === '7');
  const aggAlert = panel.locator('[role=alert]').filter({ has: p.getByRole('button', { name: 'Retry' }) });
  check('Window: an error with Retry shows', (await aggAlert.count()) === 1);
  check('Window: the old 30d cells are gone', (await p.locator('[data-cell]').count()) === 0);
  check('Window: 7d is selected', (await p.getByRole('radio', { name: '7d' }).getAttribute('aria-checked')) === 'true');
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
