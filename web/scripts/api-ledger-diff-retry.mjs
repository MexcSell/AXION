// api mode: the Ledger tab's version diff when one of its two version loads fails. The first single-version GET
// (/ledgers/task/<n>) answers 500 once: the diff shows 'Could not load both versions.' in role=alert with a
// [data-diff-retry] button. Retry fetches both versions again with the same From/To: the diff (or 'No difference.')
// appears and the alert is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-diff-retry.mjs"  (the base URL comes from _base.mjs)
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

const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
let csrf = '';
const call = async (method, path, data, headers = {}) => {
  if (!csrf && method !== 'GET') csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const r = method === 'GET' ? await p.request.get(base + '/api/v1' + path, { headers }) : await p.request.post(base + '/api/v1' + path, { data, headers: { 'x-csrf': csrf, ...headers } });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};

try {
  const created = await call('POST', '/missions', { text: 'Ledger diff retry check mission.', files: [], shared: false }, { 'idempotency-key': `ledger-diff-retry-${Date.now()}` });
  const id = created.body.mission?.id;
  check('a mission exists', !!id, String(created.status));
  if (id) {
    const body = (text) => ({ facts: { given: [{ text }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] });
    let okSaves = true;
    for (let v = 0; v < 2; v++) okSaves = okSaves && (await call('POST', `/missions/${id}/ledgers/task`, { baseVersion: v, body: body(`diff fact ${v + 1}`) })).status === 201;
    check('two task ledger versions are saved', okSaves);

    // the first single-version GET (the diff's fetchLedgerVersion) fails exactly once
    const ONE = /\/api\/v1\/missions\/[^/]+\/ledgers\/(task|progress)\/\d+(\?|$)/;
    let failsLeft = 1, versionGets = 0;
    await p.route(ONE, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      versionGets++;
      if (failsLeft > 0) { failsLeft--; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      return route.continue();
    });

    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    const diff = p.locator('[data-ledger-diff]');
    const alert = diff.locator('[role=alert]');
    check('Diff: the failed load shows a role=alert error', await until(async () => (await alert.count()) === 1 && /Could not load both versions/.test((await alert.textContent()) ?? ''), 10000));
    check('Diff: the mocked failure was served', failsLeft === 0);
    const fromSel = p.getByLabel('Compare from version'), toSel = p.getByLabel('Compare to version');
    const before = [await fromSel.inputValue(), await toSel.inputValue()];
    check('Diff: From/To are v1 and v2', before[0] === '1' && before[1] === '2', before.join('/'));

    const retry = alert.locator('[data-diff-retry]');
    check('Diff: the alert offers a [data-diff-retry] button', (await retry.count()) === 1);
    const getsBefore = versionGets;
    await retry.click();
    const loaded = await until(async () => (await diff.locator('li[data-change]').count()) > 0 || /No difference\./.test((await diff.textContent()) ?? ''), 10000);
    check('Diff: after Retry the diff (or "No difference.") is shown', loaded, ((await diff.textContent()) ?? '').slice(0, 160));
    check('Diff: Retry fetched both versions again', versionGets - getsBefore >= 2, `${versionGets - getsBefore} GETs`);
    check('Diff: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
    const after = [await fromSel.inputValue(), await toSel.inputValue()];
    check('Diff: From/To are unchanged after Retry', after[0] === before[0] && after[1] === before[1], after.join('/'));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
