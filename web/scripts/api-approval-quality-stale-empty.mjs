// api mode: the Approval quality dialog (DL-100) as an administrator, with an empty per-approver list, after a failed refresh.
// 30d loads with an empty approvers list ("No recorded decisions in this window."). The 7d read is held open, then 30d is picked
// again while GET /approvals/quality fails: the same-window state is kept, so the [data-approval-quality-stale] alert shows, and
// the empty message is replaced by a neutral "Approvers not refreshed." (data-approvers="unrefreshed"). A Retry that still fails keeps
// that. The flag is cleared just before the last Retry click (StrictMode runs effects twice in dev): the alert goes, the empty message returns.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-approval-quality-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const fail500 = (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {});
const held = [];
try {
  // per-approver read: always an empty list for the asked window
  await p.route(/\/api\/v1\/approvals\/quality\/approvers(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const wd = Number(new URL(route.request().url()).searchParams.get('windowDays') ?? 30);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ windowDays: wd, minEvidence: 5, approvers: [] }) }).catch(() => {});
  });
  // aggregate read: passes through; 7d reads are held open while `holding7`; reads fail while `failing` (until cleared)
  let failing = false, holding7 = false, failed = 0, served = 0;
  await p.route(/\/api\/v1\/approvals\/quality(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const wd = Number(new URL(route.request().url()).searchParams.get('windowDays'));
    if (holding7 && wd === 7) { held.push(route); return undefined; }
    if (failing) { failed++; return fail500(route); }
    served++;
    return route.continue();
  });

  await p.goto(base + '/notifications?tab=pending', { waitUntil: 'domcontentloaded' });
  await settle(p);
  await p.locator('[data-open-approval-quality]').click();
  const q = p.locator('[data-dialog="DL-100"]');
  const box = q.locator('[data-approval-quality]');
  const stale = q.locator('[data-approval-quality-stale]');
  const empty = q.locator('[data-approvers="empty"]');
  const unrefreshed = q.locator('[data-approvers="unrefreshed"]');
  check('the dialog opens and the 30d numbers load', await until(async () => (await box.getAttribute('data-approval-quality')) === 'ready', 15000));
  check('the empty approvers list shows "No recorded decisions in this window."', await until(async () => (await empty.count()) === 1, 10000));
  check('no stale alert before a failure', (await stale.count()) === 0);
  check('no "Approvers not refreshed." before a failure', (await unrefreshed.count()) === 0);

  // hold the 7d read, then go back to 30d while the reads fail: a failed same-window refresh
  holding7 = true;
  const radios = q.getByRole('radiogroup', { name: 'Window' });
  await radios.getByRole('radio', { name: '7d' }).click();
  check('the 7d read is held open', await until(async () => held.length > 0, 5000), String(held.length));
  failing = true;
  await radios.getByRole('radio', { name: '30d' }).click();
  check('the 30d refresh got the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('the stale alert is visible', await until(async () => (await stale.count()) === 1 && (await stale.isVisible()), 10000));
  check('no data-approvers=empty while stale', (await empty.count()) === 0);
  check('data-approvers=unrefreshed is shown', (await unrefreshed.count()) === 1 && /Approvers not refreshed\./.test(await unrefreshed.innerText()));
  check('"No recorded decisions in this window." is absent while stale', (await q.getByText('No recorded decisions in this window.').count()) === 0);

  // Retry while the read still fails: still stale, still the neutral line
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert has a Retry button', (await retry.count()) === 1);
  const f0 = failed;
  await retry.click();
  check('Retry (still failing): the read was sent and failed', await until(async () => failed > f0, 5000), String(failed));
  await new Promise((r) => setTimeout(r, 300));
  check('Retry (still failing): [data-approval-quality-stale] is visible', (await stale.count()) === 1 && (await stale.isVisible()));
  check('Retry (still failing): no [data-approvers=empty]', (await empty.count()) === 0);
  check('Retry (still failing): [data-approvers=unrefreshed] is shown', (await unrefreshed.count()) === 1 && (await unrefreshed.isVisible()));

  // the API is restored: the alert goes and the empty message returns
  failing = false;
  const s0 = served;
  await retry.click();
  check('Retry: the read is sent', await until(async () => served > s0, 5000, 25), `served ${served}`);
  check('Retry: the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('Retry: "No recorded decisions in this window." returns', await until(async () => (await empty.count()) === 1, 10000));
  check('Retry: "Approvers not refreshed." is gone', (await unrefreshed.count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
for (const r of held) await fail500(r);
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
