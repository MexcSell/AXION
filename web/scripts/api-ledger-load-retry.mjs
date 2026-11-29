// api mode: the ledger Edit dialog (DL-91) when its load of the current version fails. The latest-ledger GET answers 500
// until the Retry click (the dev server's StrictMode runs the dialog's load effect twice, so a fail-once mock would be used
// up by the discarded first run): the dialog shows a role=alert banner with Retry, Save and the inputs stay disabled (Save's title says the current
// version was not loaded). Retry loads again: the form adopts the server version and Save names the next version number.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-load-retry.mjs"  (the base URL comes from _base.mjs)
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
  const created = await call('POST', '/missions', { text: 'Ledger editor load retry check mission.', files: [], shared: false }, { 'idempotency-key': `ledger-retry-${Date.now()}` });
  const id = created.body.mission?.id;
  check('a mission exists', !!id, String(created.status));
  if (id) {
    // two task ledger versions on the server, so the next save is version 3
    const body = (text) => ({ facts: { given: [{ text }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] });
    let okSaves = true;
    for (let v = 0; v < 2; v++) okSaves = okSaves && (await call('POST', `/missions/${id}/ledgers/task`, { baseVersion: v, body: body(`server fact ${v + 1}`) })).status === 201;
    check('two task ledger versions are saved', okSaves);

    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));

    // from now on every latest-ledger GET (the one the dialog makes) fails, until just before the Retry click
    const LD = /\/api\/v1\/missions\/[^/]+\/ledgers(\?|$)/;
    let failing = true, served = 0, through = 0;
    await p.route(LD, (route) => {
      if (route.request().method() === 'GET' && failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (route.request().method() === 'GET') through++;
      return route.continue();
    });

    await p.getByRole('button', { name: 'Edit task ledger' }).click();
    const dlg = p.locator('[data-ledger-editor="task"]');
    await dlg.waitFor({ timeout: 8000 });
    const alert = dlg.locator('[role=alert]');
    check('Editor: the failed load shows a role=alert banner', await until(async () => (await alert.count()) === 1 && /Could not load the current ledger/.test((await alert.textContent()) ?? ''), 10000));
    check('Editor: the mocked failure was served', served > 0, `served ${served}`);
    const save = p.getByRole('button', { name: /^Save version/ });
    check('Editor: Save is disabled after the failed load', await save.isDisabled());
    check('Editor: Save says the current version was not loaded', (await save.getAttribute('title')) === 'The current version was not loaded', String(await save.getAttribute('title')));
    const inputs = ['#ld-given', '#ld-to_look_up', '#ld-to_derive', '#ld-guesses'];
    const allDisabled = (await Promise.all(inputs.map((s) => p.locator(s).isDisabled()))).every(Boolean);
    check('Editor: the fact inputs are disabled', allDisabled);
    check('Editor: Add step is disabled', await p.getByRole('button', { name: 'Add step', exact: true }).isDisabled());

    const retry = alert.getByRole('button', { name: 'Retry' });
    check('Editor: the alert offers Retry', (await retry.count()) === 1);
    // I3: the Retry click itself must send the read: nothing got through before it, and a GET goes through within about 1 s
    check('Editor: no request got through before the Retry click', through === 0, `through ${through}`);
    failing = false;
    await retry.click();
    check('Editor: the Retry click sends the read within about 1 s', await until(async () => through > 0, 1000, 25), `through ${through}`);
    check('Editor: after Retry the form shows the server version', await until(async () => (await p.locator('#ld-given').inputValue()) === 'server fact 2', 10000));
    check('Editor: after Retry the inputs are enabled', !(await p.locator('#ld-given').isDisabled()));
    check('Editor: after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
    check('Editor: Save names the next version (3)', await until(async () => (await p.getByRole('button', { name: /^Save version 3/ }).count()) === 1, 5000));
    check('Editor: Save no longer says the version was not loaded', (await save.getAttribute('title')) !== 'The current version was not loaded');
    await p.locator('#ld-guesses').fill('a new guess');
    check('Editor: an edit after Retry enables Save version 3', await until(async () => !(await p.getByRole('button', { name: /^Save version 3/ }).isDisabled()), 5000));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
