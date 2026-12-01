// api mode: the ledger Edit dialog (DL-91) after a LEDGER_CONFLICT whose re-read of the newer version fails. The dialog
// loads version 2, another save makes version 3, and my save is refused (409). The latest-ledger GET then answers 500 until
// the Retry click (held, not fail-once, so StrictMode double effects cannot use the mock up): the conflict banner is a
// role=alert that says the newer version could not be read and offers Retry, with no "Save mine as the next version" or
// "Load their version". Retry reads again: the banner names version 3 and the two choices come back.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-edit-conflict-reread-retry.mjs"  (the base URL comes from _base.mjs)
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
  const id = await newMission(p, base, 'ledger-conflict-reread');
  check('a mission exists', !!id);
  if (id) {
    const body = (text) => ({ facts: { given: [{ text }], to_look_up: [], to_derive: [], guesses: [] }, steps: [] });
    let okSaves = true;
    for (let v = 0; v < 2; v++) okSaves = okSaves && (await post(`/missions/${id}/ledgers/task`, { baseVersion: v, body: body(`server fact ${v + 1}`) })).status === 201;
    check('two task ledger versions are saved', okSaves);

    await goto(`/missions/${id}?tab=ledger`);
    check('Ledger tab: the ledgers load', await until(async () => (await p.locator('.ld-root[data-ledger-state="ready"]').count()) === 1, 15000));
    await p.getByRole('button', { name: 'Edit task ledger' }).click();
    const dlg = p.locator('[data-ledger-editor="task"]');
    await dlg.waitFor({ timeout: 8000 });
    check('Editor: the form loads version 2', await until(async () => (await p.locator('#ld-given').inputValue()) === 'server fact 2', 10000));

    // the other session saves version 3 while this dialog still holds version 2
    const other = await post(`/missions/${id}/ledgers/task`, { baseVersion: 2, body: body('other session fact') });
    check('the other session saves version 3', other.status === 201 && other.body.ledger?.version === 3, String(other.status));

    // from now on every latest-ledger GET fails, until just before the Retry click
    const LD = /\/api\/v1\/missions\/[^/]+\/ledgers(\?|$)/;
    let failing = true, served = 0, through = 0;
    await p.route(LD, (route) => {
      if (route.request().method() === 'GET' && failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (route.request().method() === 'GET') through++;
      return route.continue();
    });

    await p.locator('#ld-guesses').fill('my guess');
    const save = p.getByRole('button', { name: /^Save version 3/ });
    check('Editor: Save version 3 is enabled after the edit', await until(async () => !(await save.isDisabled()), 5000));
    await save.click();

    const banner = dlg.locator('[data-ledger-conflict]');
    check('Editor: the conflict banner is a role=alert', await until(async () => (await banner.count()) === 1 && (await banner.getAttribute('role')) === 'alert', 10000));
    check('Editor: the banner says the newer version could not be read', await until(async () => /Could not read the newer version/.test((await banner.innerText()) ?? ''), 5000), (await banner.innerText().catch(() => '')).slice(0, 160));
    check('Editor: the mocked re-read failure was served', served > 0, `served ${served}`);
    const retry = banner.getByRole('button', { name: 'Retry' });
    check('Editor: the banner offers Retry', (await retry.count()) === 1);
    check('Editor: no "Save mine as the next version" button', (await p.getByRole('button', { name: /Save mine as the next version/ }).count()) === 0);
    check('Editor: no "Load their version" button', (await p.getByRole('button', { name: /Load their version/ }).count()) === 0);
    check('Editor: the banner does not claim the ledger changed', !/The ledger changed while you were editing/.test(await banner.innerText()));
    check('Editor: Save stays disabled while the newer version is unread', await save.isDisabled());

    check('Editor: no re-read got through before the Retry click', through === 0, `through ${through}`);
    failing = false;
    await retry.click();
    check('Editor: the Retry click sends the read', await until(async () => through > 0, 3000, 25), `through ${through}`);
    check('Editor: after Retry the banner names version 3', await until(async () => /version 3/.test(await banner.innerText()), 10000), (await banner.innerText().catch(() => '')).slice(0, 160));
    check('Editor: after Retry the "could not read" text is gone', !/Could not read the newer version/.test(await banner.innerText()));
    check('Editor: after Retry "Save mine as the next version" is offered', await until(async () => (await p.getByRole('button', { name: /Save mine as the next version/ }).count()) === 1, 5000));
    check('Editor: after Retry "Load their version" is offered', (await p.getByRole('button', { name: /Load their version/ }).count()) === 1);
    check('Editor: after Retry the banner has no Retry', (await retry.count()) === 0);
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
