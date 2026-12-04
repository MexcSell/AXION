// api mode: a mission's conversations (threads) loaded, then a later reload of them fails. The open conversation keeps
// showing its messages, with a role=alert note above it: "... may be out of date", the error and Retry. Retry with the API
// restored reads again and the note goes away.
// The script creates its own mission (_mission.mjs), opens the conversation with its lead agent and sends one command, so
// the thread has a message. Then GET /missions/:id/threads fails (while a flag is set, so StrictMode double effects and the
// automatic retries fail too) and the reload is started the way a reconnect does it (refreshLoadedMissionControl).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-threads-stale.mjs"  (the base URL comes from _base.mjs)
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

try {
  const mid = await newMission(p, base, 'threads-stale');
  check('a mission of our own', !!mid, `mission ${mid ?? 'none'}`);
  let lead = null;
  if (mid) await until(async () => { const nodes = (await (await p.request.get(base + `/api/v1/missions/${mid}/hierarchy`)).json()).nodes ?? []; lead = (nodes.find((n) => !n.parent) ?? nodes[0])?.agentId ?? null; return !!lead; }, 30000, 300);
  check('the mission is staffed', !!lead, String(lead));
  if (mid && lead) {
    let fail = false, failed = 0, passed = 0;
    const re = new RegExp(`/api/v1/missions/${mid}/threads(\\?.*)?$`);
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (fail) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      passed++;
      return route.continue().catch(() => {});
    });

    await p.goto(base + `/missions/${mid}?tab=conversations&agent=${encodeURIComponent(lead)}`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const composer = p.locator('.conv-main .composer').first();
    await composer.waitFor({ timeout: 20000 });
    const text = `threads stale check ${Date.now()}`;
    await composer.locator('textarea').fill(text);
    await composer.getByRole('button', { name: 'Send message' }).click();
    const rows = p.locator('.conv-main [data-mid]').filter({ hasText: text });
    check('the sent message is shown in the conversation', await until(async () => (await rows.count()) > 0, 20000));
    // the threads list was read (again) after the send, so the part is loaded with this thread
    check('the threads were loaded', await until(async () => passed > 0, 10000), String(passed));
    await new Promise((r) => setTimeout(r, 500));
    const stale = p.locator('[role=alert][data-part="threads"][data-state="stale"]').filter({ hasText: /may be out of date/ });
    check('no stale note after a good load', (await stale.count()) === 0);

    fail = true;
    const before = failed;
    const started = await p.evaluate(async () => { const mc = await import('/src/api/missionControl.ts'); mc.refreshLoadedMissionControl(); return true; }).catch((e) => String(e));
    check('the reload was started', started === true, String(started));
    check('the mocked reload failure was served', await until(async () => failed > before, 8000), String(failed - before));
    check('a role=alert says what is shown may be out of date', await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
    const note = (await stale.innerText().catch(() => '')) || '';
    check('the note shows the error', note.includes('mocked failure'), note.slice(0, 160));
    check('the messages are still shown', (await rows.count()) > 0);
    check('no "Could not load" error replaces the conversation', (await p.locator('[role=alert][data-state="error"]').count()) === 0);
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the note offers Retry', (await retry.count()) === 1);
    if ((await retry.count()) === 1) {
      const ok = passed;
      fail = false;
      await retry.click();
      check('Retry reads again', await until(async () => passed > ok, 4000, 50), `${ok} → ${passed}`);
      check('after Retry the note goes away', await until(async () => (await stale.count()) === 0, 8000));
      check('after Retry the messages are shown', (await rows.count()) > 0);
    }
    fail = false;
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
