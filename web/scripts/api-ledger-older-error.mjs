// api mode: a failed 'Load older versions' page in the Ledger tab's history is announced in the shared LiveStatus live
// region (role=alert) with a retry; when the retry succeeds the older versions appear and the alert is gone.
// The mission gets 101 task ledger versions, so the history has two pages (the page size is 100).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-older-error.mjs"  (the base URL comes from _base.mjs)
import { chromium, request } from 'playwright';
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
// ledger writes are limited per session (30 a minute): when one answers 429, sign in again as a fresh session
const writers = [];
const writer = async () => {
  const rc = await request.newContext();
  const r = await rc.post(base + '/api/v1/auth/connect', { data: { name: 'Luca', password: 'script-pass-1', device: { name: 'Chrome on Linux (script)', kind: 'desktop', browser: 'Chrome' } } });
  const body = await r.json().catch(() => ({}));
  if (r.status() !== 200) throw new Error('writer sign-in failed: ' + r.status());
  writers.push(rc);
  return { rc, csrf: body.me.csrf };
};
const texts = (scope) => scope.locator('[role=alert]').evaluateAll((els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));

try {
  const created = await call('POST', '/missions', { text: 'Ledger older versions error check mission.', files: [], shared: false }, { 'idempotency-key': `ledger-older-${Date.now()}` });
  const id = created.body.mission?.id;
  check('a mission exists', !!id, String(created.status));
  if (id) {
    const body = (v) => ({ facts: { given: [{ text: `fact ${v}` }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] });
    let w = await writer();
    let saved = 0, sessions = 1;
    while (saved < 101 && sessions <= 8) {
      const r = await w.rc.post(base + `/api/v1/missions/${id}/ledgers/task`, { data: { baseVersion: saved, body: body(saved + 1) }, headers: { 'x-csrf': w.csrf } });
      if (r.status() === 201) saved++;
      else if (r.status() === 429) { w = await writer(); sessions++; }
      else break;
    }
    check('101 task ledger versions are saved (two history pages)', saved === 101, `saved ${saved}`);

    // the older page (?before=) answers 500 until released
    const OLDER = /\/api\/v1\/missions\/[^/]+\/ledgers\/task\/versions\?before=/;
    let failing = true;
    await p.route(OLDER, (route) => (failing && route.request().method() === 'GET'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) })
      : route.continue()));

    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    const hist = p.locator('[data-ledger-history]');
    const older = hist.locator('[data-load-older]');
    check('History: "Load older versions" is offered', await until(async () => (await older.count()) === 1, 10000));
    check('History: v1 is not listed yet', (await hist.locator('[data-version="1"]').count()) === 0);
    check('History: no alert before loading older versions', (await texts(hist)).length === 0);

    await older.click();
    let seen = [];
    const named = await until(async () => { seen = await texts(hist); return seen.some((t) => /Could not load older versions/.test(t)); }, 10000);
    check('History: the failed older page is announced in role=alert', named, named ? '' : `saw: ${seen.join(' | ').slice(0, 160)}`);
    check('History: v1 is still not listed after the failure', (await hist.locator('[data-version="1"]').count()) === 0);

    failing = false;
    const retry = hist.locator('[role=alert]').getByRole('button', { name: 'Retry' });
    check('History: the alert offers a retry', (await retry.count()) === 1);
    await retry.click();
    check('History: after the retry the older versions appear', await until(async () => (await hist.locator('[data-version="1"]').count()) === 1, 10000));
    check('History: after the retry the alert is gone', await until(async () => (await texts(hist)).length === 0, 10000), (await texts(hist).catch(() => [])).join(' | ').slice(0, 160));
    check('History: all pages are loaded (no more "Load older versions")', (await older.count()) === 0);
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
for (const rc of writers) await rc.dispose().catch(() => {});
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
