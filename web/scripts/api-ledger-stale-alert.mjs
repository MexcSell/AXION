// api mode: the mission Ledger tab when a refresh of GET /missions/:id/ledgers fails after the ledgers are on screen.
// useLedgers keeps the earlier ledgers, so the task ledger stays shown, and a role=alert [data-ledger-stale] says
// "Ledgers not refreshed: <error>. What is shown may be out of date." with a Retry button. Retry reads again; on success
// the alert is gone. The refresh is triggered the way the app does it: a new task ledger version saved through the page
// session emits ledger.updated, and the event stream re-reads the ledgers. The failure holds until just before Retry.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-stale-alert.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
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

let csrf = '';
const save = async (id, baseVersion, text) => {
  if (!csrf) csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const r = await p.request.post(base + `/api/v1/missions/${encodeURIComponent(id)}/ledgers/task`, { data: { baseVersion, body: { facts: { given: [{ text }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] } }, headers: { 'x-csrf': csrf } });
  return r.status();
};

try {
  const id = await newMission(p, base, 'ledger-stale-alert');
  check('a mission of our own exists', !!id);
  if (id) {
    check('a first task ledger version is saved', (await save(id, 0, 'stale check fact 1')) === 201);

    await p.goto(`${base}/missions/${id}?tab=ledger`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    const task = p.locator('[data-ledger="task"]');
    check('Ledger tab: the task ledger is shown', await until(async () => (await task.count()) === 1 && /stale check fact 1/.test(await task.innerText()), 10000));
    const stale = p.locator('[data-ledger-stale]');
    check('no stale alert after a good load', (await stale.count()) === 0);
    // the event stream must be live, so the ledger.updated of the next save reaches this page
    await until(async () => p.evaluate(() => window.__axion?.data?.getState().connection === 'live'), 15000);

    // every GET /missions/:id/ledgers answers 500 while failing is set, until just before the Retry click
    const LD = /\/api\/v1\/missions\/[^/]+\/ledgers(\?|$)/;
    let failing = true, failed = 0, through = 0;
    await p.route(LD, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      through++;
      return route.continue().catch(() => {});
    });

    // a second version through the page session: ledger.updated makes the tab re-read, and that read fails
    check('a second task ledger version is saved', (await save(id, 1, 'stale check fact 2')) === 201);
    check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));

    check('a "may be out of date" alert appears', await until(async () => (await stale.count()) === 1, 10000));
    const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
    check('the alert says the ledgers may be out of date', /Ledgers not refreshed:\s*\S.*may be out of date/.test(text), text.slice(0, 160));
    check('the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
    check('the alert holds a Retry button', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
    check('the task ledger is still shown', (await task.count()) === 1 && /stale check fact 1/.test(await task.innerText()));
    check('the tab stays in its ready view', (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1);
    check('no fall back to the load error', (await p.getByText('Could not load the ledgers').count()) === 0);
    check('no successful read before the Retry click', through === 0, `through ${through}`);

    failing = false;
    await stale.getByRole('button', { name: 'Retry' }).click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await p.locator('[data-ledger-stale]').count()) === 0, 10000));
    check('after Retry the task ledger shows the new version', await until(async () => /stale check fact 2/.test(await task.innerText()), 10000));
    await p.unroute(LD).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
