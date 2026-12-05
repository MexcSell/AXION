// api mode: the Add mission dialog (DL-01) previews the executor and "brings N agents" from the agent catalog. When a
// reload of GET /agents after the first good load fails, the dialog shows a role=alert [data-mission-catalog-stale]
// saying the preview may be out of date (the server staffs the mission from the active organisation), with a Retry that
// reloads the catalog. Adding a mission stays allowed. With a healthy catalog there is no alert.
// The reload is triggered the real way: an agent edit (PATCH /agents/:id through the page session) sends agent.updated
// on the event stream and the app reloads the catalog. The failure holds until just before the Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-add-catalog-stale.mjs"  (the base URL comes from _base.mjs)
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

const dialog = () => p.locator('[data-dialog="DL-01"]').first();
const alertEl = () => p.locator('[data-dialog="DL-01"] [data-mission-catalog-stale]');
const openAdd = async () => {
  await p.evaluate(() => window.__axion.openDialog('mission-create', {}));
  await dialog().waitFor({ timeout: 8000 });
};
const closeAdd = async () => {
  await dialog().getByRole('button', { name: 'Cancel' }).click();
  return until(async () => (await p.locator('[data-dialog="DL-01"]').count()) === 0, 5000);
};

try {
  await p.goto(`${base}/missions`, { waitUntil: 'domcontentloaded' }); await settle(p);
  check('test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog), 15000));

  // ------------------------------------------------------------ healthy catalog: no alert
  await openAdd();
  await dialog().locator('textarea').fill('Research our three main competitors and write a short report.');
  check('healthy catalog: the staffing preview shows', await until(async () => (await dialog().getByText(/brings \d+ agents/).count()) > 0));
  check('healthy catalog: no stale alert', (await alertEl().count()) === 0);
  check('healthy catalog: closed the dialog', await closeAdd());

  // ------------------------------------------------------------ a catalog reload fails
  const me = await (await p.request.get(base + '/api/v1/me')).json();
  const list = await (await p.request.get(base + '/api/v1/agents')).json();
  const agent = (list.agents ?? [])[0];
  check('an agent to edit exists', !!agent);

  const AG = /\/api\/v1\/agents(\?|$)/;
  let failing = true, failed = 0, through = 0;
  await p.route(AG, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    return route.continue().catch(() => {});
  });

  if (agent) {
    const r = await p.request.patch(`${base}/api/v1/agents/${agent.id}`, {
      data: { description: `${String(agent.description ?? '').slice(0, 1900)} (catalog stale check ${Date.now()})`.trim() },
      headers: { 'x-csrf': me.me.csrf, 'if-match': String(agent.rowVersion ?? 1) },
    });
    check('the agent edit is accepted', r.status() === 200, String(r.status()));
  }
  check('the catalog reload was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));

  await openAdd();
  await dialog().locator('textarea').fill('Research our three main competitors and write a short report.');
  check('the "may be out of date" alert appears in Add mission', await until(async () => (await alertEl().count()) === 1, 10000));
  const text = (await alertEl().count()) ? (await alertEl().innerText()).replace(/\s+/g, ' ') : '';
  check('the alert says the preview may be out of date', /may be out of date/.test(text), text.slice(0, 200));
  check('the alert says the server staffs from the active organisation', /active organisation/.test(text), text.slice(0, 200));
  check('the alert is role=alert', (await alertEl().getAttribute('role').catch(() => null)) === 'alert');
  check('the alert holds a Retry button', (await alertEl().getByRole('button', { name: 'Retry' }).count()) === 1);
  check('adding a mission stays allowed', await dialog().locator('button', { hasText: 'Add mission' }).last().isEnabled());
  check('the staffing preview is still shown', (await dialog().getByText(/brings \d+ agents/).count()) > 0);
  check('no successful catalog read before the Retry click', through === 0, `through ${through}`);

  // ------------------------------------------------------------ the route answers again: Retry clears the alert
  failing = false;
  await alertEl().getByRole('button', { name: 'Retry' }).click();
  check('the Retry click sends the read', await until(async () => through > 0, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alertEl().count()) === 0, 10000));
  check('after Retry the dialog is still open', (await p.locator('[data-dialog="DL-01"]').count()) === 1);
  await p.unroute(AG).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
