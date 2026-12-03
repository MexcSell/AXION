// api mode: Agents › Development › Skills (administrator). The strip has loaded proposals; then every GET
// /skills/retirement-proposals answers 500 and a Keep (mocked to succeed) bumps a refresh. The proposals stay listed,
// a role=alert [data-retirement-stale] "may be out of date" with Retry appears, and Retire/Keep are disabled.
// After Retry succeeds, the alert is gone and Retire/Keep are enabled again.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-retirement-stale-alert.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const SKILL = 'e2e-stale-skill';
const body = {
  floor: 0.4, minN: 5, dataState: 'fixture',
  proposals: [{ skillId: SKILL, name: 'Stale check skill', version: 1, score: 0.2, n: 6, outcomeId: 1, recordedAt: new Date().toISOString(), source: 'fixture' }],
};

try {
  // GETs answer the fixed proposal list; while `failing` is set they answer 500 (held until just before the Retry click,
  // since StrictMode runs effects twice in the dev server). The Keep write is mocked so no record changes.
  let failing = false, failed = 0, served = 0, kept = 0;
  await p.route(/\/api\/v1\/skills\/retirement-proposals(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    served++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
  await p.route(/\/api\/v1\/skills\/[^/]+\/retirement-dismiss(\?|$)/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    kept++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });

  await p.goto(base + '/operations?tab=agents&sub=development', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.getByRole('radio', { name: /Skills/ }).click();

  const strip = p.locator('[data-retirement]');
  const row = strip.locator(`[data-retirement-proposal="${SKILL}"]`);
  const keep = row.getByRole('button', { name: /Keep skill/ });
  const retire = row.getByRole('button', { name: /Retire skill/ });
  check('the strip lists the proposal', await until(async () => (await row.count()) === 1, 15000), `served ${served}`);
  check('Keep and Retire start enabled', (await keep.isEnabled()) && (await retire.isEnabled()));
  check('no stale alert before a failure', (await strip.locator('[data-retirement-stale]').count()) === 0);

  // later reads fail; the Keep write bumps the refresh
  failing = true;
  await keep.click();
  check('the Keep write was sent', await until(async () => kept > 0, 5000), String(kept));
  check('the bumped refresh got the mocked failure', await until(async () => failed > 0, 10000), String(failed));

  const stale = strip.locator('[data-retirement-stale]');
  check('a data-retirement-stale alert appears', await until(async () => (await stale.count()) === 1, 10000));
  check('the stale alert has role=alert', (await stale.getAttribute('role')) === 'alert');
  check('the alert says the proposals may be out of date', (await stale.innerText()).includes('may be out of date'));
  check('the alert names the failure', (await stale.innerText()).includes('mocked failure'));
  const retry = stale.getByRole('button', { name: /Retry/ });
  check('the alert has a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
  check('the proposals are still listed', (await row.count()) === 1);
  check('the strip is not in the error or loading state', /^\d+$/.test((await strip.getAttribute('data-retirement')) ?? ''), String(await strip.getAttribute('data-retirement')));
  check('Keep is disabled while stale', await until(async () => await keep.isDisabled(), 5000));
  check('Retire is disabled while stale', await retire.isDisabled());
  check('the not-loaded alert is not shown', (await strip.locator('[data-retirement-error]').count()) === 0);

  failing = false;
  const before = served;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served > before, 5000, 25), `served ${served}`);
  check('after Retry the stale alert is gone', await until(async () => (await strip.locator('[data-retirement-stale]').count()) === 0, 10000));
  check('after Retry no alert is left in the strip', (await strip.getByRole('alert').count()) === 0);
  check('after Retry Keep and Retire are enabled again', await until(async () => (await keep.isEnabled()) && (await retire.isEnabled()), 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
