// Job Search (web/src/store/jobs.ts): the tick answers the oldest open bid first. It used jobs.find(...), and jobs are
// added to the front of the list, so the newest bid of the site was answered and an early bid could stay
// "Waiting for the client" for good.
// 1. Make s-upwork a scanning site with only two 'bid' jobs: the newer one first in the list, the older one (earlier
//    bidAt) after it; both sent more than 20 s ago.
// 2. Stub Date.now to a time whose roll answers a bid (> .7), call tick().
// 3. The older bid is won or lost; the newer one is still 'bid'.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-oldest-bid-answered.mjs  (the base URL comes from _base.mjs)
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
    const SITE = 's-upwork', NEWER = `${SITE}-jnewer`, OLDER = `${SITE}-jolder`;
    if (!useJobs.getState().sites.some((x) => x.id === SITE)) return { error: 'site s-upwork is not in the store' };
    const now0 = Date.now();
    const job = (id, title, bidAt) => ({ id, siteId: SITE, title, company: 'Test Co', remote: 'Remote', rate: '$40–60/h', skills: ['React'], match: 80, status: 'bid', foundAt: bidAt - 60_000, bidAt, url: '/jobs/' + id, summary: title + '.' });
    // the newer bid is first in the list (as tick() adds jobs to the front), the older one later
    const newer = job(NEWER, 'Newer bid', now0 - 30_000);
    const older = job(OLDER, 'Older bid', now0 - 5 * 60_000);
    useJobs.setState((s) => ({
      sites: s.sites.map((x) => (x.id === SITE ? { ...x, state: 'scanning' } : x)),
      jobs: [newer, older, ...s.jobs.filter((j) => j.siteId !== SITE)],
    }));
    // tick() rolls seeded(siteId + mine.length + ':' + floor(now / 4000)); a roll > .7 answers a bid (mine.length is 2)
    let t = now0;
    let found = false;
    for (let i = 0; i < 2000; i++) { if (seeded(SITE + 2 + ':' + Math.floor(t / 4000))() > .7) { found = true; break; } t += 4000; }
    if (!found) return { error: 'no time found whose roll answers a bid' };
    const realNow = Date.now;
    Date.now = () => t;
    try { useJobs.getState().tick(SITE); } finally { Date.now = realNow; }
    const jobs = useJobs.getState().jobs;
    const get = (id) => jobs.find((j) => j.id === id);
    const steps = useJobs.getState().steps.filter((x) => x.siteId === SITE && x.kind === 'result' && x.at === t).map((x) => x.text);
    return { older: get(OLDER)?.status ?? null, olderDecided: get(OLDER)?.decidedAt ?? null, newer: get(NEWER)?.status ?? null, t, steps };
  }).catch((e) => ({ error: String(e) }));

  check('the store test ran', !res.error, res.error ?? '');
  if (!res.error) {
    check('the older bid got an answer (won or lost)', res.older === 'won' || res.older === 'lost', String(res.older));
    check('the older bid records when it was decided', res.olderDecided === res.t, String(res.olderDecided));
    check('the newer bid is still waiting', res.newer === 'bid', String(res.newer));
    check('the result step names the older bid', res.steps.length === 1 && res.steps[0].includes('Older bid'), JSON.stringify(res.steps));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
