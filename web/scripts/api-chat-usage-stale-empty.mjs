// api mode: Settings › AI Chat › Chat usage when an earlier read had no rows and a later re-read fails.
// (1) The admin opens the page; the usage read succeeds with no rows: "No chat answers in this period" shows.
// (2) The usage read now fails and the panel's Refresh is clicked: the [data-chat-usage-stale] role=alert with Retry shows,
//     and "No chat answers in this period" is absent (a failed refresh does not mean there were no answers).
// (3) Retry (once the read works) clears the alert and the empty state comes back.
// Both reads are answered with mocked data. The usage GET fails while its flag is set, until just before the Retry click
// (StrictMode runs the effect twice in dev).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-chat-usage-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const MODEL = 'mock-empty-model';
const entry = { id: MODEL, label: 'Mock empty model', model: 'mock-empty-1', configured: true, enabled: true, usable: true, reason: null, until: null };
const routeDto = { models: [MODEL], custom: false, entries: [entry], active: MODEL, updatedAt: null, updatedBy: null, canEdit: true };
const fail = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) });

try {
  let usageFailing = false;
  let usageFailed = 0, usageThrough = 0;
  await p.route(/\/api\/v1\/chat-model(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(routeDto) });
  });
  await p.route(/\/api\/v1\/chat-model\/usage(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const days = Number(new URL(route.request().url()).searchParams.get('days'));
    if (usageFailing) { usageFailed++; return fail(route); }
    usageThrough++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ days, rows: [], fallbacks: 0 }) });
  });

  await p.goto(base + '/settings?tab=ai-chat', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const empty = p.getByText('No chat answers in this period');
  const usageStaleAlert = p.locator('[role=alert][data-chat-usage-stale]');
  const usageLoadAlert = p.locator('[role=alert]').filter({ hasText: 'Could not load the chat usage' });

  // (1) a good read with no rows: the empty state shows
  check('first load: the usage read got through', await until(async () => usageThrough > 0, 15000), String(usageThrough));
  check('first load: "No chat answers in this period" shows', await until(async () => (await empty.count()) === 1, 10000), String(await empty.count()));
  check('first load: no "may be out of date" alert', (await usageStaleAlert.count()) === 0);

  // (2) the re-read fails: only the stale alert with Retry, no empty state
  usageFailing = true;
  const uf = usageFailed;
  await p.getByRole('button', { name: 'Refresh model states' }).click();
  check('Refresh: the usage re-read was answered with the mocked failure', await until(async () => usageFailed > uf, 10000), String(usageFailed));
  check('Refresh: the chat usage stale alert appears', await until(async () => (await usageStaleAlert.count()) === 1, 10000));
  const t = (await usageStaleAlert.count()) ? await usageStaleAlert.innerText() : '';
  check('the chat usage alert says "may be out of date"', /may be out of date/.test(t), t);
  check('the chat usage alert holds a Retry button', (await usageStaleAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('"No chat answers in this period" is absent beside the alert', (await empty.count()) === 0, String(await empty.count()));
  check('no first-load error panel', (await usageLoadAlert.count()) === 0);

  // (3) Retry succeeds: the alert goes and the empty state comes back
  const ut = usageThrough;
  usageFailing = false;
  await usageStaleAlert.getByRole('button', { name: 'Retry' }).click();
  check('the chat usage Retry sends the read', await until(async () => usageThrough > ut, 5000, 25), `through ${usageThrough}`);
  check('after Retry the chat usage alert is gone', await until(async () => (await usageStaleAlert.count()) === 0, 10000));
  check('after Retry "No chat answers in this period" is back', await until(async () => (await empty.count()) === 1, 10000), String(await empty.count()));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
