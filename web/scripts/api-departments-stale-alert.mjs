// api mode: the Departments panel (Agents > Departments in System Operations) when a live-event re-read of GET /departments
// fails after a good load. The department cards of the earlier load stay, the panel is data-departments=stale, and a
// role=alert says "Department facts may be out of date: <error>" with a Retry button. Retry reads again; on success the
// alert is gone and the panel is data-departments=ready. The re-read is triggered the way the app does it: a new mission
// emits mission.created, which bumps the departments (api/events.ts).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-departments-stale-alert.mjs"  (the base URL comes from _base.mjs)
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
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // every GET /departments answers 500 while failing is set, until just before the Retry click (StrictMode runs the
  // effect twice in dev, so the failure holds instead of failing once)
  let failing = false, failed = 0, through = 0;
  await p.route(/\/api\/v1\/departments(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (failed > 0) through++;
    return route.continue();
  });

  await p.goto(base + '/operations?tab=agents&sub=departments', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('section.panel', { has: p.locator('[data-departments]') }).first();
  const cards = panel.locator('[data-dept]');
  const alert = panel.locator('[role=alert]');
  check('the first load marks the panel data-departments=ready', await until(async () => (await p.locator('[data-departments="ready"]').count()) === 1, 20000));
  const before = await cards.count();
  check('the first load shows department cards', before > 0, String(before));
  check('no alert after a good load', (await alert.count()) === 0);

  // the next GET /departments fails; a new mission's mission.created event bumps the departments
  failing = true;
  const mission = await newMission(p, base, 'departments-stale');
  check('a mission was created to trigger the re-read', !!mission, String(mission));
  check('the re-read was answered with the mocked failure', await until(async () => failed > 0, 15000), String(failed));
  check('the panel is marked data-departments=stale', await until(async () => (await p.locator('[data-departments="stale"]').count()) === 1, 10000));
  check('a role=alert appears', await until(async () => (await alert.count()) === 1, 5000));
  const text = (await alert.count()) ? await alert.innerText() : '';
  check('the alert says the department facts may be out of date', /Department facts may be out of date:\s*mocked failure/.test(text), text);
  const retry = alert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await retry.count()) === 1);
  check('the department cards of the earlier load are still shown', (await cards.count()) === before, String(await cards.count()));
  check('the panel does not fall back to Counting', (await panel.getByText('Counting department facts…').count()) === 0);

  // the route works again; Retry reads again and the alert clears
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  failing = false;
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 10000));
  check('after Retry the panel is data-departments=ready', await until(async () => (await p.locator('[data-departments="ready"]').count()) === 1, 10000));
  check('after Retry the department cards are shown', (await cards.count()) > 0, String(await cards.count()));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
