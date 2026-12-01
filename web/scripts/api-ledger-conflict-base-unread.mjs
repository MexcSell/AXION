// api mode: the ledger Edit dialog (DL-91) after a LEDGER_CONFLICT whose read of the base version fails. The dialog loads
// version 2, another save makes version 3, and my save is refused (409). The latest-ledger read works, but GET
// /missions/:id/ledgers/task/2 (the version I started from) answers 500 until the Retry click (held, not fail-once, so
// StrictMode double effects cannot use the mock up). The banner names version 3, shows no diff (no 'added' rows made up
// from an empty ledger), says it could not read what changed since version 2 and offers Retry; the two choices stay.
// Retry reads version 2 again and the real diff appears (version 2's fact removed, the other session's fact added).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-ledger-conflict-base-unread.mjs"  (the base URL comes from _base.mjs)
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
  const id = await newMission(p, base, 'ledger-conflict-base-unread');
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

    // from now on every GET of version 2 fails, until just before the Retry click
    const V2 = /\/api\/v1\/missions\/[^/]+\/ledgers\/task\/2(\?|$)/;
    let failing = true, served = 0, through = 0;
    await p.route(V2, (route) => {
      if (route.request().method() === 'GET' && failing) { served++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (route.request().method() === 'GET') through++;
      return route.continue();
    });

    await p.locator('#ld-guesses').fill('my guess');
    const save = p.getByRole('button', { name: /^Save version 3/ });
    check('Editor: Save version 3 is enabled after the edit', await until(async () => !(await save.isDisabled()), 5000));
    await save.click();

    const banner = dlg.locator('[data-ledger-conflict]');
    check('Editor: the conflict banner names version 3', await until(async () => (await banner.count()) === 1 && /version 3/.test(await banner.innerText()), 10000), (await banner.innerText().catch(() => '')).slice(0, 160));
    check('Editor: the banner says it could not read what changed since version 2', await until(async () => /Could not read what changed since version 2/.test(await banner.innerText()), 5000), (await banner.innerText().catch(() => '')).slice(0, 200));
    check('Editor: the mocked base-version failure was served', served > 0, `served ${served}`);
    const diff = dlg.locator('[data-ledger-conflict-diff]');
    check('Editor: no conflict diff is shown', (await diff.count()) === 0);
    check('Editor: no "added" rows are shown', (await dlg.locator('[data-ledger-conflict-diff] [data-change="added"]').count()) === 0);
    const retry = dlg.locator('[data-ledger-diff-retry]');
    check('Editor: the banner offers Retry', (await retry.count()) === 1 && /Retry/.test(await retry.innerText()));
    check('Editor: "Save mine as the next version" still works', (await p.getByRole('button', { name: /Save mine as the next version/ }).count()) === 1);
    check('Editor: "Load their version" still works', (await p.getByRole('button', { name: /Load their version/ }).count()) === 1);

    check('Editor: no base read got through before the Retry click', through === 0, `through ${through}`);
    failing = false;
    await retry.click();
    check('Editor: the Retry click sends the read', await until(async () => through > 0, 3000, 25), `through ${through}`);
    check('Editor: after Retry the real diff appears', await until(async () => (await diff.count()) === 1, 10000));
    const text = (await diff.innerText().catch(() => '')) ?? '';
    check('Editor: the diff shows the removed version 2 fact', (await diff.locator('[data-change="removed"]').count()) === 1 && /removed: server fact 2/.test(text), text.slice(0, 200));
    check('Editor: the diff shows the added other-session fact', (await diff.locator('[data-change="added"]').count()) === 1 && /added: other session fact/.test(text), text.slice(0, 200));
    check('Editor: after Retry the "could not read" note is gone', !/Could not read what changed/.test(await banner.innerText()));
    check('Editor: after Retry the note has no Retry', (await retry.count()) === 0);

    // Keep mine still works: the form becomes version 4 on top of version 3
    await p.getByRole('button', { name: /Save mine as the next version/ }).click();
    check('Editor: Keep mine offers Save version 4', await until(async () => (await p.getByRole('button', { name: /^Save version 4/ }).count()) === 1, 5000));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
