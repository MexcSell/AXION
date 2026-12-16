// api mode: the public suffix list tile (System Operations > Services) tooltip says "1 day old" (singular) when the
// snapshot is one day old, and keeps "120 days old" / tile text "120 d old" otherwise.
// GET /operations/health is answered by a full stub (no real read), so only publicSuffix.ageDays varies.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-psl-age-singular.mjs"  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  let ageDays = 1;
  const health = () => {
    const now = new Date().toISOString();
    return {
      version: 'e2e', api: { status: 'up', uptimeSec: 120 }, db: { status: 'up', sizeBytes: 1048576, missions: 2 },
      events: { count: 3, lastAt: now }, sse: { clients: 1 }, backup: { last: null, file: null, count: 0 },
      publicSuffix: { listVersion: 'e2e', date: '2026-01-01', ageDays, warnAfterDays: 90, stale: ageDays > 90, rules: 9000 },
      execution: 'disabled', checkedAt: now,
    };
  };
  await p.route(/\/api\/v1\/operations\/health(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(health()) });
  });

  const tooltipText = async () => (await p.locator('[role="tooltip"]').allInnerTexts().catch(() => [])).join(' ');
  for (const [days, wantTip, notTip, wantTile] of [[1, /\b1 day old/, /\b1 days old/, /\b1 d old/], [120, /\b120 days old/, null, /\b120 d old/]]) {
    ageDays = days;
    await p.goto(base + '/operations?tab=services', { waitUntil: 'domcontentloaded' });
    await settle(p);
    const tile = p.locator('[data-testid="psl-age"]').first();
    check(`${days}: the public suffix tile is shown`, await until(async () => (await tile.count()) === 1, 15000));
    const value = tile.locator('b').filter({ hasText: /d old/ }).first();
    check(`${days}: the tile says "${days} d old"`, await until(async () => wantTile.test(await value.innerText()), 10000), await value.innerText().catch(() => ''));
    await p.mouse.move(0, 0);
    await value.hover();
    const seen = await until(async () => wantTip.test(await tooltipText()), 5000);
    const tip = await tooltipText();
    check(`${days}: the tooltip says "${days} ${days === 1 ? 'day' : 'days'} old"`, seen, tip.slice(0, 200));
    if (notTip) check(`${days}: the tooltip does not say "${days} days old"`, !notTip.test(tip), tip.slice(0, 200));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
