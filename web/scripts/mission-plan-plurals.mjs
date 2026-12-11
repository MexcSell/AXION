// api mode: count labels use the singular for 1 (as M-385 / M-401 did in Job Search).
// 1. The mission Workspace Overview "Plan" line reads "1 task · 1 phase · 1 agent" for a mission with one of each, and
//    "2 tasks · 2 phases · 2 agents" for two. The script creates its own mission and sets the counts in the data store
//    through the test hook (a new real mission has no tasks yet).
// 2. The Add mission dialog (DL-01) says "brings 1 agent" for a one-agent staffing plan, with no "1 agents" anywhere.
//    No mission kind has a one-agent plan in the fixture, so the page's copy of the staffing-plan module is answered with
//    the dev server's own code plus one line that trims the research recruits to the first one. With the real module the
//    same dialog still says "brings N agents" (N > 1).
// Run: ./scripts/api-e2e.sh mission-plan-plurals.mjs  (the base URL comes from _base.mjs)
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

const TEXT = 'Research our three main competitors and write a short report.';

/** Sets the mission's task, phase and agent counts to n in the store, then reads the Plan line. */
const planWith = async (id, n) => {
  let got = '';
  const ok = await until(async () => {
    await p.evaluate(({ id, n }) => {
      const ids = ['researcher-01', 'analyst-01', 'writer-01'].slice(0, n);
      const phases = Array.from({ length: n }, (_, i) => ({ key: `p${i}`, label: `Phase ${i + 1}`, state: i === 0 ? 'active' : 'next', date: '' }));
      window.__axion.data.setState((s) => ({ missions: s.missions.map((m) => (m.id === id ? { ...m, tasksTotal: n, phases, agentIds: ids } : m)) }));
    }, { id, n });
    const v = p.locator('.ov-pnn span[title]').first();
    got = (await v.count()) ? String(await v.getAttribute('title')) : '';
    return got.startsWith(`${n} task`);
  }, 10000);
  return ok ? got : got || '(no Plan line)';
};

try {
  // ------------------------------------------------------------ Workspace Overview: the Plan line
  const id = await newMission(p, base, 'mission-plan-plurals');
  check('a mission of our own exists', !!id);
  if (id) {
    await p.goto(`${base}/missions/${id}`, { waitUntil: 'domcontentloaded' }); await settle(p);
    check('the snapshot loads', await until(async () => p.evaluate(() => !!window.__axion?.data?.getState().loaded), 15000));
    check('the mission is open', await until(async () => (await p.locator(`.mission-list [data-mission="${id}"]`).count()) === 1, 15000));
    const tab = p.locator('[role=tab][data-tab="Overview"]');
    check('the Overview tab is offered', await until(async () => (await tab.count()) === 1, 10000));
    await tab.click();
    check('the Plan line shows', await until(async () => (await p.locator('.ov-pnn span[title]').count()) > 0, 10000));

    const one = await planWith(id, 1);
    check('one of each: "1 task · 1 phase · 1 agent"', one === '1 task · 1 phase · 1 agent', one);
    check('one of each: no "1 tasks", "1 phases" or "1 agents"', !/\b1 (tasks|phases|agents)\b/.test(one), one);
    const two = await planWith(id, 2);
    check('two of each: "2 tasks · 2 phases · 2 agents"', two === '2 tasks · 2 phases · 2 agents', two);
  }

  // ------------------------------------------------------------ Add mission: the real plan stays plural
  await p.evaluate(() => window.__axion.openDialog('mission-create', {}));
  const dlg = p.locator('[data-dialog="DL-01"]').first();
  await dlg.waitFor({ timeout: 8000 });
  await dlg.locator('textarea').fill(TEXT);
  check('a several-agent plan reads "brings N agents"', await until(async () => (await dlg.getByText(/^brings ([2-9]|\d\d+) agents$/).count()) === 1));
  await p.close();

  // ------------------------------------------------------------ Add mission: a one-agent staffing plan
  const q = await ctx.newPage();
  q.on('pageerror', (e) => errors.push(e.message));
  let rewritten = 0;
  const MOD = /\/src\/features\/mission\/staffing-plan\.ts(\?|$)/;
  await q.route(MOD, async (route) => {
    const res = await q.request.get(route.request().url());
    const code = await res.text();
    if (!/\bconst RECRUITS\b/.test(code)) return route.fulfill({ response: res, body: code });
    rewritten++;
    return route.fulfill({ status: 200, contentType: 'application/javascript', body: `${code}\nRECRUITS.research.splice(1);\n` });
  });
  await q.goto(`${base}/missions`, { waitUntil: 'domcontentloaded' }); await settle(q);
  check('test hook is available', await until(async () => q.evaluate(() => !!window.__axion?.openDialog), 15000));
  await q.evaluate(() => window.__axion.openDialog('mission-create', {}));
  const dlg1 = q.locator('[data-dialog="DL-01"]').first();
  await dlg1.waitFor({ timeout: 8000 });
  await dlg1.locator('textarea').fill(TEXT);
  check('the staffing plan was trimmed to one agent', rewritten > 0, String(rewritten));
  check('a one-agent plan reads "brings 1 agent"', await until(async () => (await dlg1.getByText('brings 1 agent', { exact: true }).count()) === 1));
  const all = (await dlg1.innerText()).replace(/\s+/g, ' ');
  check('no "1 agents" anywhere in the dialog', !/\b1 agents\b/.test(all), all.slice(0, 200));
  await q.unroute(MOD).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
