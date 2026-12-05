// api mode: the "Needs you" queue (Overview) when the first load of GET /attention has no rows and a later refresh fails.
// The stale alert ([data-attention-stale]) with Retry must show, and the "Nothing needs you" empty state must NOT show beside
// it (a failed refresh never tells the owner nothing is waiting). Retry reads again; on success the alert is gone and the
// normal empty state is back. GET /attention is answered by the script, so the check does not depend on the seed.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-attention-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const EMPTY = { rows: [], totals: { items: 0, rows: 0, collapsed: 0 }, settings: { waitingHours: 24, nearExpiryHours: 48, failureWindowDays: 30 }, ranking: 'Tier first.', checkedAt: new Date().toISOString() };

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // phase 'ok': an empty queue; 'fail': every read answers 500 until just before the Retry click (StrictMode runs effects twice
  // in dev and live events can re-read at any time, so the failure holds instead of failing once); 'again': empty queue again
  let phase = 'ok', failed = 0, through = 0;
  await p.route(/\/api\/v1\/attention(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (phase === 'again') through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(EMPTY) });
  });

  await p.goto(base + '/overview?tab=needs-you', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('.ny-list-panel');
  const banner = panel.locator('[data-attention-stale]');
  const nothing = panel.getByText('Nothing needs you');
  check('the first (empty) load shows the empty state', await until(async () => (await nothing.count()) > 0 && await nothing.first().isVisible(), 20000));
  check('no stale alert after a good load', (await banner.count()) === 0);

  // a refresh that fails: creating a mission sends a mission event, and the queue re-reads on it (the minute re-read is the fallback)
  phase = 'fail';
  const mission = await newMission(p, base, 'nyse');
  check('a mission was created to trigger a refresh', !!mission);
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 70000), String(failed));
  check('the stale alert is visible', await until(async () => (await banner.count()) === 1 && await banner.isVisible() && (await banner.getAttribute('role')) === 'alert', 10000));
  const text = (await banner.count()) ? await banner.innerText() : '';
  check('the alert says the queue was not refreshed and is not known', /Queue not refreshed: mocked failure\./.test(text) && /not known until it loads again/.test(text), text);
  check('no "Nothing needs you" beside the stale alert', (await nothing.count()) === 0);
  check('the panel does not claim 0 items', !/0 items/.test(await panel.innerText()));
  const retry = banner.locator('[data-attention-retry]');
  check('the alert offers a Retry button', (await retry.count()) === 1 && /Retry/.test(await retry.innerText()));

  // the read succeeds again; Retry brings the normal empty state back
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'again';
  await retry.click();
  check('the Retry click sends the read', await until(async () => through > 0, 3000, 25), `through ${through}`);
  check('after Retry the alert is gone', await until(async () => (await banner.count()) === 0, 10000));
  check('after Retry the normal empty state is back', await until(async () => (await nothing.count()) > 0 && await nothing.first().isVisible(), 10000));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
