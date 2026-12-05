// api mode: an open mission conversation is loaded, then its re-read after a reconnect (refreshLoadedMissionControl →
// rereadThread) fails. The conversation keeps showing its messages, with a role=alert note above it: "The messages shown may
// be out of date", the error and Retry. Retry with the API restored re-reads the thread and the note goes away. At no point
// does an empty state ("No messages" / "Could not load this conversation") replace the messages.
// The script creates its own mission (_mission.mjs), opens the conversation with its lead agent and sends one command, so
// the thread has a message. GET /threads/:id/messages fails while a flag is set (so StrictMode double effects fail too),
// cleared just before the Retry click.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-mission-thread-stale.mjs"  (the base URL comes from _base.mjs)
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

const re = /\/api\/v1\/threads\/[^/?]+\/messages(\?.*)?$/;
try {
  const mid = await newMission(p, base, 'thread-stale');
  check('a mission of our own', !!mid, `mission ${mid ?? 'none'}`);
  let lead = null;
  if (mid) await until(async () => { const nodes = (await (await p.request.get(base + `/api/v1/missions/${mid}/hierarchy`)).json()).nodes ?? []; lead = (nodes.find((n) => !n.parent) ?? nodes[0])?.agentId ?? null; return !!lead; }, 30000, 300);
  check('the mission is staffed', !!lead, String(lead));
  if (mid && lead) {
    let fail = false, failed = 0, rereads = 0;
    await p.route(re, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const reread = route.request().url().includes('mark=0');
      if (fail) { if (reread) failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (reread) rereads++;
      return route.continue().catch(() => {});
    });

    await p.goto(base + `/missions/${mid}?tab=conversations&agent=${encodeURIComponent(lead)}`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const composer = p.locator('.conv-main .composer').first();
    await composer.waitFor({ timeout: 20000 });
    const text = `thread stale check ${Date.now()}`;
    await composer.locator('textarea').fill(text);
    await composer.getByRole('button', { name: 'Send message' }).click();
    const rows = p.locator('.conv-main [data-mid]').filter({ hasText: text });
    check('the sent message is shown in the conversation', await until(async () => (await rows.count()) > 0, 20000));
    await new Promise((r) => setTimeout(r, 500));
    const stale = p.locator('[role=alert][data-thread-stale]').filter({ hasText: /may be out of date/ });
    const empty = p.locator('.conv-main .empty');
    check('no stale note after a good load', (await stale.count()) === 0);
    check('no empty state while the messages are shown', (await empty.count()) === 0);
    // from here on, any empty state in the conversation (even briefly) is a false one
    await p.evaluate(() => {
      const w = window; w.__threadEmptySeen = 0;
      const look = () => { if (document.querySelector('.conv-main .empty')) w.__threadEmptySeen++; };
      new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
    });

    fail = true;
    const before = failed;
    const started = await p.evaluate(async () => { const mc = await import('/src/api/missionControl.ts'); mc.refreshLoadedMissionControl(); return true; }).catch((e) => String(e));
    check('the re-read was started', started === true, String(started));
    check('the mocked re-read failure was served', await until(async () => failed > before, 8000), String(failed - before));
    check('a role=alert says the messages may be out of date', await until(async () => (await stale.count()) === 1, 10000), String(await stale.count()));
    const note = (await stale.innerText().catch(() => '')) || '';
    check('the note shows the error', note.includes('mocked failure'), note.slice(0, 160));
    check('the messages are still shown', (await rows.count()) > 0);
    check('no empty state replaces the conversation', (await empty.count()) === 0);
    const retry = stale.getByRole('button', { name: 'Retry' });
    check('the note offers Retry', (await retry.count()) === 1);
    if ((await retry.count()) === 1) {
      const ok = rereads;
      fail = false;
      await retry.click();
      check('Retry re-reads the thread', await until(async () => rereads > ok, 5000, 50), `${ok} → ${rereads}`);
      check('after Retry the note goes away', await until(async () => (await stale.count()) === 0, 8000));
      check('after Retry the messages are shown', (await rows.count()) > 0);
    }
    fail = false;
    const seen = await p.evaluate(() => window.__threadEmptySeen ?? -1).catch(() => -1);
    check('no false empty state at any point', seen === 0 && (await empty.count()) === 0, `seen ${seen}`);
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await p.unroute(re).catch(() => {});
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
