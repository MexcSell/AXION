// Job Search (web/src/store/jobs.ts): two ticks in the same 4 s roll window no longer repeat the same step. tick()
// rolled seeded(siteId + job count + floor(now / 4000)), but ticks run every 2.6 s: a tick that only opened a page or
// learned something left the job count unchanged, so the next tick in the same window got the same roll and logged
// the same 'Learned: …' line again. When the site already ran in this window, its page is now part of the seed.
// 1. Make s-upwork a scanning site with no jobs (so no drafting bid and no open bid), page 5, last run a minute ago.
// 2. Stub Date.now to the start of a 4 s window whose roll takes the 'learn' branch; call tick(), then again 2.6 s later
//    (same window).
// 3. The site's last two steps are not the same text: a 'Learned: …' line, then a different step.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-tick-no-repeat.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const res = await p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const { seeded } = await import('/src/data/agents.ts');
    const SITE = 's-upwork', PAGE = 5;
    if (!useJobs.getState().sites.some((x) => x.id === SITE)) return { error: 'site s-upwork is not in the store' };
    // the first tick rolls seeded(SITE + 0 + ':' + bucket): pick a window whose roll takes the 'learn' branch (>= .8).
    // The second tick in that window (the site ran in it, page now PAGE + 1) rolls with the page in the seed; pick a
    // window where that roll opens the next page, so the expected second step is known.
    let bucket = Math.floor(Date.now() / 4000) + 1;
    let found = false;
    for (let i = 0; i < 20000; i++, bucket++) {
      const r1 = seeded(SITE + 0 + ':' + bucket)();
      const r2 = seeded(SITE + 0 + ':' + bucket + ':p' + (PAGE + 1))();
      if (r1 >= .8 && r2 >= .55 && r2 < .8) { found = true; break; }
    }
    if (!found) return { error: 'no window found whose roll takes the learn branch' };
    const t = bucket * 4000;
    useJobs.setState((s) => ({
      sites: s.sites.map((x) => (x.id === SITE ? { ...x, state: 'scanning', page: PAGE, lastRunAt: t - 60_000 } : x)),
      jobs: s.jobs.filter((j) => j.siteId !== SITE),
    }));
    const realNow = Date.now;
    try {
      Date.now = () => t;
      useJobs.getState().tick(SITE);
      Date.now = () => t + 2600;
      useJobs.getState().tick(SITE);
    } finally { Date.now = realNow; }
    const mine = useJobs.getState().steps.filter((x) => x.siteId === SITE && x.at >= t);
    const last2 = mine.slice(-2).map((x) => ({ kind: x.kind, text: x.text, at: x.at }));
    return { t, last2, same: Math.floor((t + 2600) / 4000) === Math.floor(t / 4000) };
  }).catch((e) => ({ error: String(e) }));

  check('the store test ran', !res.error, res.error ?? '');
  if (!res.error) {
    check('both ticks ran in the same 4 s window', res.same);
    check('the two ticks logged two steps', res.last2.length === 2, JSON.stringify(res.last2));
    if (res.last2.length === 2) {
      const [a, c] = res.last2;
      check('the first tick learned something', a.kind === 'learn' && a.text.startsWith('Learned: ') && a.at === res.t, JSON.stringify(a));
      check('the second tick was at the later time', c.at === res.t + 2600, JSON.stringify(c));
      check('the last two steps are not the same text', a.text !== c.text, JSON.stringify(res.last2));
      check('the second tick opened the next results page', c.kind === 'open' && c.text === 'Opened results page 7', JSON.stringify(c));
    }
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
