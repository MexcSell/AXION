// api mode: the mission Ledger tab of a mission with no ledgers, when a re-read of GET /missions/:id/ledgers fails.
// Beside the role=alert [data-ledger-stale] (with Retry) the Task panel, the Progress panel and the History list must not
// say "No task ledger yet" / "No progress ledger yet" / "no versions yet"; a neutral "None in the last successful load."
// shows instead. After a successful Retry the alert is gone and the normal empty states come back.
// GET /missions/:id/ledgers is answered by the script with the mission's real empty ledgers (read before any save). The
// re-read is triggered the real way: a task ledger version saved through the page session emits ledger.updated and the
// event stream re-reads the ledgers. The failure holds until just before the Retry click (StrictMode runs effects twice).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const FALSE_EMPTY = ['No task ledger yet', 'No progress ledger yet', 'no versions yet'];
const countText = async (t) => p.getByText(t, { exact: true }).count();

try {
  const id = await newMission(p, base, 'ledger-stale-empty');
  check('a mission of our own exists', !!id);
  if (id) {
    // the mission's ledgers before any save (read through the page session, not intercepted by page.route)
    const emptyRes = await p.request.get(base + `/api/v1/missions/${encodeURIComponent(id)}/ledgers`);
    const empty = await emptyRes.json();
    check('the mission has no ledgers', emptyRes.status() === 200 && !empty.ledgers?.task && !empty.ledgers?.progress);

    const LD = /\/api\/v1\/missions\/[^/]+\/ledgers(\?|$)/;
    let failing = false, failed = 0, through = 0;
    await p.route(LD, (route) => {
      if (route.request().method() !== 'GET') return route.continue().catch(() => {});
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
      through++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(empty) }).catch(() => {});
    });

    // ---- a good load with no ledgers
    await p.goto(`${base}/missions/${id}?tab=ledger`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    for (const t of FALSE_EMPTY) check(`the first load shows "${t}"`, await until(async () => (await countText(t)) === 1, 10000));
    const stale = p.locator('[data-ledger-stale]');
    check('no stale alert after a good load', (await stale.count()) === 0);
    check('no neutral note after a good load', (await p.locator('[data-ledger-stale-empty]').count()) === 0);
    // the event stream must be live, so the ledger.updated of the next save reaches this page
    await until(async () => p.evaluate(() => window.__axion?.data?.getState().connection === 'live'), 15000);

    // ---- a re-read fails
    failing = true; failed = 0; through = 0;
    const me = await (await p.request.get(base + '/api/v1/me')).json();
    const r = await p.request.post(base + `/api/v1/missions/${encodeURIComponent(id)}/ledgers/task`, { data: { baseVersion: 0, body: { facts: { given: [{ text: 'stale empty check' }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] } }, headers: { 'x-csrf': me.me.csrf } });
    check('a task ledger version is saved (to trigger the re-read)', r.status() === 201, String(r.status()));
    check('the re-read was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));

    check('a [data-ledger-stale] alert appears', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
    const text = (await stale.count()) ? (await stale.innerText()).replace(/\s+/g, ' ') : '';
    check('the alert says the ledgers may be out of date', /may be out of date/.test(text), text.slice(0, 160));
    check('the alert is role=alert', (await stale.getAttribute('role').catch(() => null)) === 'alert');
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the alert holds a Retry button', (await retry.count()) === 1);
    for (const t of FALSE_EMPTY) check(`"${t}" is not shown beside the alert`, (await countText(t)) === 0);
    for (const w of ['task', 'progress', 'history']) {
      check(`a neutral "None in the last successful load." note in ${w}`, (await p.locator(`[data-ledger-stale-empty="${w}"]`).filter({ hasText: 'None in the last successful load.' }).count()) === 1);
    }
    check('the tab stays in its ready view', (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1);
    check('no successful read before the Retry click', through === 0, `through ${through}`);

    // ---- Retry succeeds
    failing = false;
    if (await retry.count()) await retry.click();
    check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
    check('after Retry the alert is gone', await until(async () => (await p.locator('[data-ledger-stale]').count()) === 0, 10000));
    for (const t of FALSE_EMPTY) check(`after Retry "${t}" comes back`, await until(async () => (await countText(t)) === 1, 10000));
    check('after Retry the neutral notes are gone', (await p.locator('[data-ledger-stale-empty]').count()) === 0);
    await p.unroute(LD).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
