// api mode: Settings > Browser > Site grants when GET /site-grants fails.
// (1) The first load fails: only the "Site grants not loaded" role=alert with Retry shows, never the "No site grants" empty
//     state, and "Grant a site" stays disabled. Retry (once the read works) loads the rows.
// (2) A later re-read fails while rows are shown: the rows stay, the panel is data-site-grants=stale and the alert says the
//     grants shown may be out of date, with Retry. Retry (once the read works) clears the alert.
// The list is answered by the route with one mocked grant (no grant is stored); the re-read is triggered the way the app
// does it: a revoke (its POST is mocked too) bumps the grants (api/siteGrants.ts).
// Every GET fails while `failing` is set, until just before the Retry click (StrictMode runs the effect twice in dev).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-site-grants-stale.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const grant = {
  id: 'sg-stale-1', origin: 'example.test', missionId: 'M-STALE', capabilities: ['read'], issuedBy: 'u-luca', issuedByName: 'Luca', issuedAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString(), state: 'active', tier: 'R3', revokedAt: null, revokedBy: null, revokedByName: null, reason: null,
};

try {
  let failing = true, failed = 0, through = 0;
  await p.route(/\/api\/v1\/site-grants(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }); }
    through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ grants: [grant], maxDays: 30, capabilities: ['read', 'screenshot'] }) });
  });
  await p.route(/\/api\/v1\/site-grants\/[^/]+\/revoke$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ grant: { ...grant, state: 'revoked', revokedAt: new Date().toISOString(), revokedByName: 'Luca' } }) });
  });

  // (1) the first load fails
  await p.goto(base + '/settings?tab=browser', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const box = p.locator('[data-site-grants]');
  const alert = p.locator('[data-site-grants] > [role=alert]');
  const rows = box.locator('[data-grant]');
  const grantBtn = p.getByRole('button', { name: 'Grant a site' });
  check('the first read was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('the panel is marked data-site-grants=error', await until(async () => (await p.locator('[data-site-grants="error"]').count()) === 1, 10000));
  check('a role=alert appears', await until(async () => (await alert.count()) === 1, 5000));
  const t1 = (await alert.count()) ? await alert.innerText() : '';
  check('the alert says the site grants were not loaded', /Site grants not loaded/.test(t1), t1);
  check('the alert holds a Retry button', (await alert.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('"No site grants" is not shown beside the alert', (await box.getByText('No site grants').count()) === 0);
  check('"Loading grants…" is not shown beside the alert', (await box.getByText('Loading grants…').count()) === 0);
  check('"Grant a site" stays disabled', (await grantBtn.count()) === 1 && await grantBtn.isDisabled());
  check('no grant rows are shown', (await rows.count()) === 0);

  check('no successful read before the first Retry click', through === 0, `through ${through}`);
  failing = false;
  await alert.getByRole('button', { name: 'Retry' }).click();
  check('after Retry the panel is data-site-grants=ready', await until(async () => (await p.locator('[data-site-grants="ready"]').count()) === 1, 10000));
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  check('after Retry the grant row is shown', await until(async () => (await rows.count()) === 1, 5000), String(await rows.count()));
  check('"Grant a site" is enabled once the grants are loaded', await until(async () => !(await grantBtn.isDisabled()), 5000));

  // (2) a later re-read fails while the row is shown: a revoke bumps the grants
  failing = true;
  const failedBefore = failed;
  const row = rows.first();
  await row.getByRole('button', { name: `Revoke the grant for ${grant.origin}` }).click();
  await row.getByRole('button', { name: 'Revoke', exact: true }).click();
  check('the re-read was answered with the mocked failure', await until(async () => failed > failedBefore, 15000), String(failed));
  check('the panel is marked data-site-grants=stale', await until(async () => (await p.locator('[data-site-grants="stale"]').count()) === 1, 10000));
  check('a role=alert appears', await until(async () => (await alert.count()) === 1, 5000));
  const t2 = (await alert.count()) ? await alert.innerText() : '';
  check('the alert says the grants shown may be out of date', /may be out of date/.test(t2), t2);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('the grant row of the earlier load is still shown', (await rows.count()) === 1, String(await rows.count()));
  check('"No site grants" is not shown', (await box.getByText('No site grants').count()) === 0);

  const throughBefore = through;
  failing = false;
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > throughBefore, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the panel is data-site-grants=ready', await until(async () => (await p.locator('[data-site-grants="ready"]').count()) === 1, 10000));
  check('after Retry the grant row is shown', (await rows.count()) === 1, String(await rows.count()));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
