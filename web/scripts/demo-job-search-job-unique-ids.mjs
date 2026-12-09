// Job Search (web/src/store/jobs.ts): a job found by a scan gets an id no listed job has, so changing its status
// never changes a twin (tick() used to build `${site.id}-j${mine.length + 100}`; only the newest 200 jobs are saved,
// so a site's job count can drop after a reload and the new id could equal one still listed; setJobStatus updates by id).
// 1. Make s-upwork a scanning site whose only job has id s-upwork-j101 (mine.length + 100 = 101).
// 2. Stub Date.now so the tick's roll finds a job, call tick().
// 3. All job ids are distinct; setJobStatus on the new job leaves the old one unchanged.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-job-unique-ids.mjs  (the base URL comes from _base.mjs)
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
    const SITE = 's-upwork', OLD = `${SITE}-j101`;
    const site = useJobs.getState().sites.find((x) => x.id === SITE);
    if (!site) return { error: 'site s-upwork is not in the store' };
    const now0 = Date.now();
    const old = { id: OLD, siteId: SITE, title: 'Listed job', company: 'Test Co', remote: 'Remote', rate: '$40–60/h', skills: ['React'], match: 60, status: 'found', foundAt: now0 - 60_000, url: '/jobs/listed', summary: 'Listed job.' };
    useJobs.setState((s) => ({
      sites: s.sites.map((x) => (x.id === SITE ? { ...x, state: 'scanning' } : x)),
      jobs: [old, ...s.jobs.filter((j) => j.siteId !== SITE)],
    }));
    // tick() rolls seeded(siteId + mine.length + ':' + floor(now / 4000)); pick a time whose roll finds a job (< .55)
    let t = now0;
    for (let i = 0; i < 1000 && !(seeded(SITE + 1 + ':' + Math.floor(t / 4000))() < .55); i++) t += 4000;
    const realNow = Date.now;
    Date.now = () => t;
    try { useJobs.getState().tick(SITE); } finally { Date.now = realNow; }
    const jobs = useJobs.getState().jobs;
    const mine = jobs.filter((j) => j.siteId === SITE);
    const added = mine.find((j) => j !== undefined && j.foundAt === t && j.title !== 'Listed job') ?? null;
    const out = { ids: jobs.map((j) => j.id), mineIds: mine.map((j) => j.id), newId: added?.id ?? null, oldBefore: jobs.find((j) => j.id === OLD && j.title === 'Listed job')?.status ?? null };
    if (added) useJobs.getState().setJobStatus(added.id, 'skipped');
    const after = useJobs.getState().jobs;
    const oldAfter = after.filter((j) => j.title === 'Listed job' && j.siteId === SITE);
    return { ...out, oldAfter: oldAfter.map((j) => ({ id: j.id, status: j.status })), newAfter: after.filter((j) => j.id === added?.id).map((j) => j.status) };
  }).catch((e) => ({ error: String(e) }));

  check('the store test ran', !res.error, res.error ?? '');
  if (!res.error) {
    check('the tick found a new job', !!res.newId && res.mineIds.length === 2, JSON.stringify(res.mineIds));
    check('the new job does not reuse the listed id', !!res.newId && res.newId !== 's-upwork-j101', String(res.newId));
    check('all job ids are distinct', new Set(res.ids).size === res.ids.length, `${new Set(res.ids).size} of ${res.ids.length}`);
    check('the listed job was "found" before', res.oldBefore === 'found', String(res.oldBefore));
    check('setJobStatus marks the new job skipped', res.newAfter.length === 1 && res.newAfter[0] === 'skipped', JSON.stringify(res.newAfter));
    check('the listed job is unchanged', res.oldAfter.length === 1 && res.oldAfter[0].id === 's-upwork-j101' && res.oldAfter[0].status === 'found', JSON.stringify(res.oldAfter));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
