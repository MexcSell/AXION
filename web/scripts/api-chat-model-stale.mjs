// api mode: Settings › AI Chat when a later re-read of GET /chat-model and GET /chat-model/usage fails.
// (1) The first load fails: only the "Could not load the chat model" role=alert shows, no model rows. Retry (once the
//     route read works) shows the rows; the usage read still fails, so "Could not load the chat usage" shows with no table;
//     its Retry (once the usage read works) shows the usage row and totals.
// (2) The panel's Refresh is clicked while both reads fail: the model rows, the usage rows and the totals stay, and each
//     panel shows a role=alert saying they may be out of date, with Retry. Retry (once the reads work) clears each alert.
// Both reads are answered with mocked data (the throw-away e2e server has no chat model configured and no chat usage).
// Every GET fails while its flag is set, until just before the Retry click (StrictMode runs the effect twice in dev).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-model-stale.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator: only administrators see the Chat usage panel
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const MODEL = 'mock-stale-model';
const entry = { id: MODEL, label: 'Mock stale model', model: 'mock-stale-1', configured: true, enabled: true, usable: true, reason: null, until: null };
const routeDto = { models: [MODEL], custom: false, entries: [entry], active: MODEL, updatedAt: null, updatedBy: null, canEdit: true };
const usageRow = { day: '2026-11-30', modelId: MODEL, calls: 3, errors: 0, answered: 3, inputTokens: 120, outputTokens: 45 };
const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) });

try {
  let routeFailing = true, usageFailing = true;
  let routeFailed = 0, routeThrough = 0, usageFailed = 0, usageThrough = 0;
  await p.route(/\/api\/v1\/chat-model(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (routeFailing) { routeFailed++; return fail(route); }
    routeThrough++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(routeDto) });
  });
  await p.route(/\/api\/v1\/chat-model\/usage(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const days = Number(new URL(route.request().url()).searchParams.get('days'));
    if (usageFailing) { usageFailed++; return fail(route); }
    usageThrough++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ days, rows: [usageRow], fallbacks: 0 }) });
  });

  // (1) the first load fails: no rows
  await p.goto(base + '/settings?tab=ai-chat', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const rows = p.locator('[data-chat-model]');
  const usageRows = p.locator('table.chatm-usage tbody tr').filter({ hasText: MODEL });
  const totals = p.locator('[data-chat-usage-total]');
  const loadAlert = p.locator('[role=alert]').filter({ hasText: 'Could not load the chat model' });
  const usageLoadAlert = p.locator('[role=alert]').filter({ hasText: 'Could not load the chat usage' });
  const staleAlert = p.locator('[role=alert][data-chat-model-stale]');
  const usageStaleAlert = p.locator('[role=alert][data-chat-usage-stale]');

  check('first load: the route read was answered with the mocked failure', await until(async () => routeFailed > 0, 15000), String(routeFailed));
  check('first load: "Could not load the chat model" alert shows', await until(async () => (await loadAlert.count()) === 1, 10000));
  check('first load: no model rows are shown', (await rows.count()) === 0, String(await rows.count()));
  check('first load: no "may be out of date" alert', (await staleAlert.count()) === 0);
  check('first load: no route read got through before Retry', routeThrough === 0, `through ${routeThrough}`);
  routeFailing = false;
  await loadAlert.getByRole('button', { name: 'Retry' }).click();
  check('after Retry the model row is shown', await until(async () => (await rows.count()) === 1, 10000), String(await rows.count()));
  check('after Retry the load alert is gone', await until(async () => (await loadAlert.count()) === 0, 5000));

  check('first usage load: "Could not load the chat usage" alert shows', await until(async () => (await usageLoadAlert.count()) === 1, 10000));
  check('first usage load: no usage rows are shown', (await usageRows.count()) === 0);
  check('first usage load: no "may be out of date" alert', (await usageStaleAlert.count()) === 0);
  usageFailing = false;
  await usageLoadAlert.getByRole('button', { name: 'Retry' }).click();
  check('after Retry the usage row is shown', await until(async () => (await usageRows.count()) === 1, 10000));
  check('after Retry the usage totals are shown', await until(async () => (await totals.count()) === 1, 5000));
  check('after Retry the usage load alert is gone', await until(async () => (await usageLoadAlert.count()) === 0, 5000));

  // (2) the next reads fail and Refresh is clicked: the rows stay, with a "may be out of date" alert
  routeFailing = true; usageFailing = true;
  const rf = routeFailed, uf = usageFailed;
  await p.getByRole('button', { name: 'Refresh model states' }).click();
  check('Refresh: the route re-read was answered with the mocked failure', await until(async () => routeFailed > rf, 10000), String(routeFailed));
  check('Refresh: the usage re-read was answered with the mocked failure', await until(async () => usageFailed > uf, 10000), String(usageFailed));
  check('Refresh: the chat model alert appears', await until(async () => (await staleAlert.count()) === 1, 10000));
  const t1 = (await staleAlert.count()) ? await staleAlert.innerText() : '';
  check('the chat model alert says "may be out of date"', /may be out of date/.test(t1), t1);
  check('the chat model alert holds a Retry button', (await staleAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('the model row of the earlier load is still shown', (await rows.count()) === 1, String(await rows.count()));
  check('the chat usage alert appears', await until(async () => (await usageStaleAlert.count()) === 1, 10000));
  const t2 = (await usageStaleAlert.count()) ? await usageStaleAlert.innerText() : '';
  check('the chat usage alert says "may be out of date"', /may be out of date/.test(t2), t2);
  check('the chat usage alert holds a Retry button', (await usageStaleAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('the usage row of the earlier load is still shown', (await usageRows.count()) === 1);
  check('the usage totals are still shown', (await totals.count()) === 1);
  check('no first-load error panels beside the rows', (await loadAlert.count()) === 0 && (await usageLoadAlert.count()) === 0);

  const rt = routeThrough, ut = usageThrough;
  routeFailing = false; usageFailing = false;
  await staleAlert.getByRole('button', { name: 'Retry' }).click();
  check('the chat model Retry sends the read', await until(async () => routeThrough > rt, 5000, 25), `through ${routeThrough}`);
  check('after Retry the chat model alert is gone', await until(async () => (await staleAlert.count()) === 0, 10000));
  await usageStaleAlert.getByRole('button', { name: 'Retry' }).click();
  check('the chat usage Retry sends the read', await until(async () => usageThrough > ut, 5000, 25), `through ${usageThrough}`);
  check('after Retry the chat usage alert is gone', await until(async () => (await usageStaleAlert.count()) === 0, 10000));
  check('after Retry the model row is shown', (await rows.count()) === 1);
  check('after Retry the usage row is shown', (await usageRows.count()) === 1);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
