// api mode: the Ledger tab's version diff Retry button is styled like every other Retry button (btn sm ghost).
// The single-version GETs (/ledgers/task/<n>) answer 500 while `failing` is set: the diff shows 'Could not load both
// versions.' in role=alert with a [data-diff-retry] button, which must carry the classes btn, sm and ghost. The flag is
// cleared just before the Retry click, and the diff (or 'No difference.') then appears.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-diff-retry-style.mjs"  (the base URL comes from _base.mjs)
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

const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
let csrf = '';
const post = async (path, data) => {
  if (!csrf) csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const r = await p.request.post(base + '/api/v1' + path, { data, headers: { 'x-csrf': csrf } });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};

try {
  const id = await newMission(p, base, 'ledger-diff-retry-style');
  check('a mission of our own exists', !!id);
  if (id) {
    const body = (text) => ({ facts: { given: [{ text }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] });
    let okSaves = true;
    for (let v = 0; v < 2; v++) okSaves = okSaves && (await post(`/missions/${id}/ledgers/task`, { baseVersion: v, body: body(`style fact ${v + 1}`) })).status === 201;
    check('two task ledger versions are saved', okSaves);

    // every single-version GET fails while `failing` is set (StrictMode may run the diff effect twice)
    const ONE = /\/api\/v1\/missions\/[^/]+\/ledgers\/(task|progress)\/\d+(\?|$)/;
    let failing = true, failed = 0;
    await p.route(ONE, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      return route.continue();
    });

    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    const diff = p.locator('[data-ledger-diff]');
    const alert = diff.locator('[role=alert]');
    check('Diff: the failed load shows "Could not load both versions"', await until(async () => (await alert.count()) === 1 && /Could not load both versions/.test((await alert.textContent()) ?? ''), 10000));
    check('Diff: the mocked failure was served', failed > 0, String(failed));

    const retry = alert.locator('[data-diff-retry]');
    check('Diff: the alert offers a [data-diff-retry] button', (await retry.count()) === 1);
    const cls = ((await retry.getAttribute('class').catch(() => '')) ?? '').split(/\s+/).filter(Boolean);
    check('Diff: the Retry button has the classes btn, sm and ghost', ['btn', 'sm', 'ghost'].every((c) => cls.includes(c)), cls.join(' '));

    failing = false;
    await retry.click();
    const loaded = await until(async () => (await diff.locator('li[data-change]').count()) > 0 || /No difference\./.test((await diff.textContent()) ?? ''), 10000);
    check('Diff: after Retry the diff (or "No difference.") is shown', loaded, ((await diff.textContent()) ?? '').slice(0, 160));
    check('Diff: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
    await p.unroute(ONE).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
