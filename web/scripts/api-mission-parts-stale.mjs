// api mode: a mission's tasks and hierarchy loaded, then a later reload of them fails. Task flow, Hierarchy and the
// Conversations agents pane keep showing what was loaded, with a role=alert note above it: "... may be out of date",
// the error and Retry. Retry with the API restored reads again and the note goes away.
// The script creates its own mission with one task (_mission.mjs). Each view is checked on its own page load: the first
// load passes, then GET /missions/:id/tasks and /hierarchy fail (while a flag is set, so StrictMode double effects and the
// automatic retries fail too) and the reload is started the way a reconnect does it (refreshLoadedMissionControl).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-parts-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { missionWithTask } from './_mission.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.missions.agentsView', 'list'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  const fx = await missionWithTask(p, base, 'parts-stale');
  const mid = fx?.mission;
  check('a mission of our own with a task', !!fx?.task, `mission ${mid ?? 'none'}`);
  if (fx?.task) {
    let fail = false, failed = 0, passed = 0;
    const re = new RegExp(`/api/v1/missions/${mid}/(tasks|hierarchy)(\\?.*)?$`);
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (fail) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      passed++;
      return route.continue().catch(() => {});
    });

    const views = [
      { label: 'Task flow', tab: 'task-flow', part: 'tasks', rows: p.locator(`[aria-label^="${fx.task} "]`) },
      { label: 'Hierarchy', tab: 'hierarchy', part: 'hierarchy', rows: p.locator('.hnode[data-agent]') },
      { label: 'Conversations agents', tab: 'conversations', part: 'hierarchy', rows: p.locator('.conv-agents .conv-row') },
    ];
    for (const v of views) {
      fail = false;
      await p.goto(base + `/missions/${mid}?tab=${v.tab}`, { waitUntil: 'domcontentloaded' });
      await settle(p);
      check(`${v.label}: the loaded rows render`, await until(async () => (await v.rows.count()) > 0, 20000));
      const stale = p.locator(`[role=alert][data-part="${v.part}"]`).filter({ hasText: /may be out of date/ });
      check(`${v.label}: no stale note after a good load`, (await stale.count()) === 0);

      fail = true;
      const before = failed;
      const started = await p.evaluate(async () => { const mc = await import('/src/api/missionControl.ts'); mc.refreshLoadedMissionControl(); return true; }).catch((e) => String(e));
      check(`${v.label}: the reload was started`, started === true, String(started));
      check(`${v.label}: the mocked reload failure was served`, await until(async () => failed > before, 8000), String(failed - before));
      check(`${v.label}: a role=alert says what is shown may be out of date`, await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
      const text = (await stale.innerText().catch(() => '')) || '';
      check(`${v.label}: the note shows the error`, text.includes('mocked failure'), text.slice(0, 160));
      check(`${v.label}: the rows are still shown`, (await v.rows.count()) > 0);
      check(`${v.label}: no "Could not load" error replaces the rows`, (await p.locator('[role=alert][data-state="error"]').count()) === 0);
      const retry = stale.getByRole('button', { name: 'Retry' });
      check(`${v.label}: the note offers Retry`, (await retry.count()) === 1);
      if ((await retry.count()) === 1) {
        const ok = passed;
        fail = false;
        await retry.click();
        check(`${v.label}: Retry reads again`, await until(async () => passed > ok, 4000, 50), `${ok} → ${passed}`);
        check(`${v.label}: after Retry the note goes away`, await until(async () => (await stale.count()) === 0, 8000));
        check(`${v.label}: after Retry the rows are shown`, (await v.rows.count()) > 0);
      }
    }
    fail = false;
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
