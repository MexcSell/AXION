// api mode: Settings > Browser > Site grants with zero grants, when a later re-read fails.
// The first load answers an empty list: "No site grants" shows. Then every GET /site-grants fails while `failing` is set and
// a grant.* event (handed to the sync through the test hook window.__axion.liveEvent) re-reads the list. Only the
// "may be out of date" role=alert with Retry shows: never "No site grants" / "Agents have no website access" beside it.
// The flag is cleared just before the Retry click (StrictMode runs effects twice): the alert goes and "No site grants" is back.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-site-grants-stale-empty.mjs  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  let failing = false, failed = 0, through = 0;
  await p.route(/\/api\/v1\/site-grants(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ grants: [], maxDays: 30, capabilities: ['read', 'screenshot'] }) }).catch(() => {});
  });

  await p.goto(base + '/settings?tab=browser', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const box = p.locator('[data-site-grants]');
  const alert = p.locator('[data-site-grants] > [role=alert]');
  const empty = () => box.getByText('No site grants').count();
  const noAccess = () => box.getByText(/Agents have no website access/).count();

  check('the panel is ready with zero grants', await until(async () => (await p.locator('[data-site-grants="ready"]').count()) === 1, 15000));
  check('"No site grants" shows after the empty load', await until(async () => (await empty()) === 1, 5000));
  check('no alert after a good load', (await alert.count()) === 0);
  check('test hooks present', await until(() => p.evaluate(() => typeof window.__axion?.liveEvent === 'function'), 10000));

  failing = true;
  const failedBefore = failed;
  const handed = await p.evaluate(() => window.__axion.liveEvent('grant.issued', { type: 'grant.issued', subject: { kind: 'grant', id: 'sg-stale-empty' }, payload: { id: 'sg-stale-empty' } }));
  check('the grant event reached the sync', handed === true, String(handed));
  check('the re-read was answered with the mocked failure', await until(async () => failed > failedBefore, 10000), `failed ${failed}`);
  check('the panel is marked data-site-grants=stale', await until(async () => (await p.locator('[data-site-grants="stale"]').count()) === 1, 10000));
  check('a role=alert appears', await until(async () => (await alert.count()) === 1, 5000));
  const t = (await alert.count()) ? await alert.innerText() : '';
  check('the alert says the grants shown may be out of date', /may be out of date/.test(t), t);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('"No site grants" is not shown beside the stale alert', await until(async () => (await empty()) === 0, 5000));
  check('"Agents have no website access" is not shown beside the stale alert', (await noAccess()) === 0);

  const throughBefore = through;
  failing = false;
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > throughBefore, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the panel is data-site-grants=ready', await until(async () => (await p.locator('[data-site-grants="ready"]').count()) === 1, 10000));
  check('after Retry "No site grants" is back', await until(async () => (await empty()) === 1, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
