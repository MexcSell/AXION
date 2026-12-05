// api mode: the Departments panel (Agents > Departments in System Operations) with zero departments, when a later re-read fails.
// GET /departments answers an empty list: "No departments" shows. Then every GET /departments fails while `failing` is set
// and a re-read (bumpDepartments) runs. The panel is data-departments=stale and only the "may be out of date" role=alert
// with Retry shows: never "No departments" beside it. The flag is cleared just before the Retry click (StrictMode runs
// effects twice): the alert goes and "No departments" is back. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-departments-stale-empty.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // GET /departments answers an empty list for the asked window, or a 500 while `failing` is set
  let failing = false, failed = 0, through = 0;
  await p.route(/\/api\/v1\/departments(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    through++;
    const q = new URL(route.request().url()).searchParams;
    const window = q.get('window') || '30d';
    const now = new Date().toISOString();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ window, from: now, to: now, includeDemo: q.get('includeDemo') === '1', departments: [] }) }).catch(() => {});
  });

  await p.goto(base + '/operations?tab=agents&sub=departments', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('section.panel', { has: p.locator('[data-departments]') }).first();
  const alert = panel.locator('[role=alert]');
  const stale = panel.locator('[role=alert][data-state="stale"]');
  const empty = () => panel.getByText('No departments', { exact: true }).count();

  check('the first load marks the panel data-departments=ready', await until(async () => (await p.locator('[data-departments="ready"]').count()) === 1, 20000));
  check('the empty list was served', through > 0, `through ${through}`);
  check('"No departments" shows after the empty load', await until(async () => (await empty()) === 1, 10000));
  check('no alert after a good load', (await alert.count()) === 0);
  check('no department cards', (await panel.locator('[data-dept]').count()) === 0);

  failing = true;
  const failedBefore = failed;
  await p.evaluate(async () => { (await import('/src/api/departments.ts')).bumpDepartments(); });
  check('the re-read was answered with the mocked failure', await until(async () => failed > failedBefore, 10000), `failed ${failed}`);
  check('the panel is marked data-departments=stale', await until(async () => (await p.locator('[data-departments="stale"]').count()) === 1, 10000));
  check('the stale role=alert appears', await until(async () => (await stale.count()) === 1 && await stale.isVisible(), 10000));
  const t = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the department facts may be out of date', /Department facts may be out of date/.test(t), t);
  const retry = stale.getByRole('button', { name: 'Retry' });
  check('the alert holds a visible Retry button', (await retry.count()) === 1 && await retry.isVisible());
  check('"No departments" is not shown beside the stale alert', await until(async () => (await empty()) === 0, 5000));
  check('the panel does not fall back to Counting', (await panel.getByText('Counting department facts…').count()) === 0);

  const throughBefore = through;
  failing = false;
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > throughBefore, 5000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the panel is data-departments=ready', await until(async () => (await p.locator('[data-departments="ready"]').count()) === 1, 10000));
  check('after Retry "No departments" is back', await until(async () => (await empty()) === 1, 5000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
