// api mode: the "Needs you" queue (Overview) when a refresh of GET /attention fails after an earlier good load.
// The rows of the earlier load stay, and a role=alert banner above them ([data-attention-stale]) says the queue was not
// refreshed and the rows may be out of date, with a Retry button ([data-attention-retry]). Retry reads again; on success the
// banner is gone and the rows are the ones of the new response. GET /attention is answered by the script (fixed rows), so
// the check does not depend on what the seed puts in the queue.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-needs-you-stale-retry.mjs"  (the base URL comes from _base.mjs)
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

/** one queue row (a lesson awaiting review) with one member; `why` is the text the row shows */
const row = (id, why) => {
  const evidence = { check: 'Compare the lesson with its sources.', facts: [{ label: 'Lesson', value: id }] };
  return {
    id, reason: 'lesson_awaiting_review', kind: 'lesson', icon: 'lightbulb', tier: null, why, subject: `Lesson ${id}`, ageSec: 3600, expiresInSec: null, ageNote: null, count: 1,
    members: [{ id: `lesson:${id}`, subject: `Lesson ${id}`, ageSec: 3600, expiresInSec: null, route: '/operations', tier: null, ageNote: null, canAct: true, note: null, demo: false, evidence }],
    action: { label: 'Open the lesson', route: '/operations', canAct: true, note: null }, evidence, groupedBy: null, missionId: null,
  };
};
const queue = (rows) => ({ rows, totals: { items: rows.length, rows: rows.length, collapsed: 0 }, settings: { waitingHours: 24, nearExpiryHours: 48, failureWindowDays: 30 }, ranking: 'Tier first.', checkedAt: new Date().toISOString() });
const FIRST = queue([row('nys-a1', 'First load: lesson one waits for review.'), row('nys-a2', 'First load: lesson two waits for review.')]);
const SECOND = queue([row('nys-b1', 'Second load: lesson three waits for review.'), row('nys-b2', 'Second load: lesson four waits for review.'), row('nys-b3', 'Second load: lesson five waits for review.')]);
const whys = (q) => q.rows.map((r) => r.why);

const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // phase 'first': the first queue; 'fail': every read answers 500 until just before the Retry click (StrictMode runs the
  // effect twice in dev, and live events can re-read at any time, so the failure holds instead of failing once); 'second': the new queue
  let phase = 'first', failed = 0, through = 0;
  await p.route(/\/api\/v1\/attention(\?|$)/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (phase === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (phase === 'second') through++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(phase === 'first' ? FIRST : SECOND) });
  });

  await p.goto(base + '/overview?tab=needs-you', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const panel = p.locator('.ny-list-panel');
  const banner = panel.locator('[data-attention-stale]');
  const shown = () => panel.locator('.ny-li .ny-why').allInnerTexts();
  check('the first load shows its rows', await until(async () => JSON.stringify(await shown()) === JSON.stringify(whys(FIRST)), 20000), JSON.stringify(await shown()));
  check('no stale banner after a good load', (await banner.count()) === 0);

  // a refresh that fails: creating a mission sends a mission event, and the queue re-reads on it
  phase = 'fail';
  const mission = await newMission(p, base, 'nys');
  check('a mission was created to trigger a refresh', !!mission);
  // the once-a-minute re-read is the fallback if the event is slow
  check('the refresh was answered with the mocked failure', await until(async () => failed > 0, 70000), String(failed));
  check('a role=alert banner appears above the rows', await until(async () => (await banner.count()) === 1 && (await banner.getAttribute('role')) === 'alert', 10000));
  const text = (await banner.count()) ? await banner.innerText() : '';
  check('the banner says the queue was not refreshed, with the error, and that the rows may be out of date', /Queue not refreshed: mocked failure\. These rows may be out of date\./.test(text), text);
  const retry = banner.locator('[data-attention-retry]');
  check('the banner offers a Retry button', (await retry.count()) === 1 && /Retry/.test(await retry.innerText()));
  check('the rows of the earlier load remain', JSON.stringify(await shown()) === JSON.stringify(whys(FIRST)), JSON.stringify(await shown()));
  check('the banner sits above the rows', await p.evaluate(() => { const s = document.querySelector('.ny-list-panel [data-attention-stale]'); const l = document.querySelector('.ny-list-panel .ny-rows'); return !!s && !!l && s.getBoundingClientRect().bottom <= l.getBoundingClientRect().top + 1; }));
  check('the full-panel error of a first load is not shown instead', (await panel.locator('.ny-state[role=alert]').count()) === 0);

  // the request succeeds again; the Retry click reads the new queue
  check('no successful read before the Retry click', through === 0, `through ${through}`);
  phase = 'second';
  await retry.click();
  check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
  check('after Retry the banner is gone', await until(async () => (await banner.count()) === 0, 10000));
  check('after Retry the rows match the new response', await until(async () => JSON.stringify(await shown()) === JSON.stringify(whys(SECOND)), 10000), JSON.stringify(await shown()));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
