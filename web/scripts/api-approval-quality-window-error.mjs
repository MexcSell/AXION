// api mode: the Approval quality dialog (DL-100) when its read fails on a window switch.
// With 30d loaded, GET /approvals/quality fails while a flag is set and 7d is picked: data-approval-quality="error" with a Retry
// button, and none of the 30-day cells or the 30-day header stay. A Retry that fails again stays in the error state. The flag is
// cleared, Retry is clicked and the 7d numbers show (data-window=7, header "last 7 days").
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-approval-quality-window-error.mjs"  (the base URL comes from _base.mjs)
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

const fail500 = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) });
try {
  // aggregate read: passes through to the server until `failing` is set, then fails until it is cleared (StrictMode may load twice)
  let failing = false;
  const failedDays = [];
  await p.route(/\/api\/v1\/approvals\/quality(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failedDays.push(Number(new URL(route.request().url()).searchParams.get('windowDays'))); return fail500(route); }
    return route.continue();
  });

  await p.goto(base + '/notifications?tab=pending', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.locator('[data-open-approval-quality]').click();
  const q = p.locator('[data-dialog="DL-100"]');
  const box = q.locator('[data-approval-quality]');
  check('the dialog opens and the 30d numbers load', await until(async () => (await box.getAttribute('data-approval-quality')) === 'ready', 15000));
  check('it is on 30d', (await box.getAttribute('data-window')) === '30');
  check('the header says last 30 days', /last 30 days/.test(await q.locator('.aq-win').innerText()));
  check('the 30d cells show', (await q.locator('[data-cell]').count()) === 5);

  // the read fails on a window switch: the 30d numbers must not stay under 7d
  failing = true;
  await q.getByRole('radiogroup', { name: 'Window' }).getByRole('radio', { name: '7d' }).click();
  check('Window: the 7d read was failed', await until(async () => failedDays.includes(7), 5000), failedDays.join(','));
  check('Window: the dialog is in the error state', await until(async () => (await box.getAttribute('data-approval-quality')) === 'error', 10000), String(await box.getAttribute('data-approval-quality')));
  check('Window: the dialog is on 7d', (await box.getAttribute('data-window')) === '7');
  check('Window: 7d is selected', (await q.getByRole('radio', { name: '7d' }).getAttribute('aria-checked')) === 'true');
  const errAlert = q.locator('[role=alert]').filter({ has: p.getByRole('button', { name: 'Retry' }) });
  check('Window: an error with Retry shows', (await errAlert.count()) === 1);
  check('Window: the error says what failed', /mocked failure/.test(await errAlert.innerText()));
  check('Window: none of the 30d cells stay', (await q.locator('[data-cell]').count()) === 0);
  check('Window: the 30-day header is gone', !/last 30 days/.test(await q.innerText()));

  // a Retry that fails again stays an error, with no numbers
  const n0 = failedDays.length;
  await errAlert.getByRole('button', { name: 'Retry' }).click();
  check('Retry (still failing): the read was sent and failed', await until(async () => failedDays.length > n0, 5000));
  await new Promise((r) => setTimeout(r, 300));
  check('Retry (still failing): still the error state with Retry', (await box.getAttribute('data-approval-quality')) === 'error' && (await errAlert.count()) === 1);
  check('Retry (still failing): still no cells', (await q.locator('[data-cell]').count()) === 0);

  // the API is restored: Retry shows the 7d numbers
  failing = false;
  await errAlert.getByRole('button', { name: 'Retry' }).click();
  check('Retry: the 7d numbers load', await until(async () => (await box.getAttribute('data-approval-quality')) === 'ready', 10000));
  check('Retry: data-window is 7', (await box.getAttribute('data-window')) === '7');
  check('Retry: the header says last 7 days', /last 7 days/.test(await q.locator('.aq-win').innerText()));
  check('Retry: the cells show', (await q.locator('[data-cell]').count()) === 5);
  check('Retry: no alert is left', (await q.locator('[role=alert]').count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
