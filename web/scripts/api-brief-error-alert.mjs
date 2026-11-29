// api mode: when the task drawer's delegation-brief load fails, the error text is in the shared LiveStatus
// live region (role=alert), so a screen reader hears it, and it stays inline like the loading text.
// GET /missions/:id/delegation-briefs is answered with a 500.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-brief-error-alert.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };

try {
  // G1: a mission of our own with one task (_mission.mjs; the seeded DEMO missions are hidden by the web client)
  const target = await missionWithTask(p, base, 'brief-error-alert');
  check('a mission with a task exists', !!target);
  if (target) {
    const re = /\/api\/v1\/missions\/[^/]+\/delegation-briefs/;
    const h = (route) => route.request().method() !== 'GET' ? route.continue()
      : route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) });
    await p.route(re, h);
    await goto(`/missions/${target.mission}?tab=task-flow`);
    await p.locator(`[aria-label^="${target.task} "]`).first().click({ timeout: 15000 });
    const dlg = p.locator('[role="dialog"]').first();
    await dlg.waitFor({ timeout: 8000 });
    let seen = [];
    const ok = await until(async () => {
      seen = await dlg.locator('[role=alert]').evaluateAll((els) => els.map((e) => ({ t: (e.textContent || '').replace(/\s+/g, ' ').trim(), d: e.style.display })));
      return seen.some((x) => /\S/.test(x.t));
    }, 15000);
    check('Task drawer: the brief failed-load text is in role=alert', ok, ok ? '' : `saw: ${JSON.stringify(seen).slice(0, 160)}`);
    const hit = seen.find((x) => /\S/.test(x.t));
    // its own style (display: inline, like the loading text); the drawer body is a flex column, so the computed display of any
    // child, the plain <span> this replaced included, is blockified: the style is what this change controls (G1)
    check('Task drawer: the brief error text stays inline (style display: inline)', hit?.d === 'inline', hit?.d ?? '');
    await p.unroute(re, h).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
