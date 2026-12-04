// api mode: the New organisation proposal dialog (DL-66) when a refresh of GET /organization/graph fails after a good load.
// The "from org revision N" chip stays, and a role=alert banner ([data-org-chart-stale]) says "The organisation chart may be
// out of date: <error>" with a Retry button. The first-load error ([data-org-chart-error], "chart not loaded") is not shown.
// Retry reads again; on success the banner is gone and the revision chip is still shown.
// The refresh is triggered the way the app does it: deleting a mission of my own emits mission.deleted, which reloads the
// agent catalog, and a new catalog makes useOrgGraph re-read GET /organization/graph.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-org-proposal-stale-chart.mjs"  (the base URL comes from _base.mjs)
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

const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // phase 'ok': the real answer; 'fail': every GET /organization/graph answers 500 until just before the Retry click
  // (StrictMode runs effects twice in dev, so the failure holds instead of failing once).
  let phase = 'ok', failed = 0, through = 0;
  const re = /\/api\/v1\/organization\/graph(\?|$)/;
  await p.route(re, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (failed > 0) through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=proposals', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const open = p.getByRole('button', { name: 'New proposal', exact: true });
  check('the admin sees the "New proposal" button', await until(async () => (await open.count()) > 0, 15000));
  await open.click();
  const dlg = p.locator('[role="dialog"]').first();
  const revChip = dlg.getByText(/from org revision \d+/);
  const stale = dlg.locator('[role="alert"][data-org-chart-stale]');
  const firstLoadError = dlg.locator('[data-org-chart-error], [data-org-chart-error-chip]');
  check('the dialog opens with the "from org revision N" chip', await until(async () => (await revChip.count()) === 1, 20000));
  const chipText = await revChip.innerText().catch(() => '');
  check('no out-of-date alert after a good load', (await stale.count()) === 0);

  // pick a change so we can check the edits are kept through the failed refresh
  await dlg.getByLabel('Agent 1').selectOption({ index: 1 }).catch(() => {});
  const picked = await dlg.getByLabel('Agent 1').inputValue().catch(() => '');

  // the next GET /organization/graph fails; deleting a mission of my own reloads the catalog, which re-reads the graph
  phase = 'fail';
  const mission = await newMission(p, base, 'org-proposal-stale-chart');
  check('a mission of my own was created', !!mission, String(mission));
  if (mission) {
    const me = await (await p.request.get(base + '/api/v1/me')).json();
    const del = await p.request.delete(base + `/api/v1/missions/${mission}`, { headers: { 'x-csrf': me.me.csrf } });
    check('the mission was deleted to trigger a catalog refresh', del.ok(), String(del.status()));
  }
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('a role=alert "may be out of date" banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the banner says the chart may be out of date, with the error', /may be out of date: mocked failure/.test(text), text);
  const retry = stale.getByRole('button', { name: /Retry/ });
  check('the banner holds a Retry button', (await retry.count()) === 1 && /Retry/.test(await retry.innerText().catch(() => '')));
  check('the revision chip is still shown', (await revChip.count()) === 1 && (await revChip.innerText()) === chipText, await revChip.innerText().catch(() => 'none'));
  check('the first-load error ("chart not loaded") is not shown', (await firstLoadError.count()) === 0);
  check('the picked agent is kept', (await dlg.getByLabel('Agent 1').inputValue().catch(() => '')) === picked, picked);

  // the route works again; Retry reads again and the banner clears
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'ok';
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the banner is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry the revision chip is still shown', (await revChip.count()) === 1);
  await p.unroute(re).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
