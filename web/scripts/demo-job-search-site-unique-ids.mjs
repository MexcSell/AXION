// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): sites whose domains differ only in punctuation get
// distinct ids, so removing one keeps the other (jobs.ts addSite used to build 's-' + domain with punctuation replaced
// by '-', so my-jobs.com and my.jobs.com both became 's-my-jobs-com'; removeSite filters sites and jobs by id).
// The Job Search page has no route in the app, so this script mounts the real SitesPane inside the signed-in page,
// the way demo-job-search-site-undo.mjs does.
// 1. Add my-jobs.com and my.jobs.com through the URL input; both rows show and the two ids differ (store and persisted store).
// 2. Give each site a job through the store (the scan simulation is random), so each row shows "1 jobs".
// 3. Click "Remove my.jobs.com": my-jobs.com is still listed with its row and its job; my.jobs.com and its job are gone.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-unique-ids.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const KEEP = 'my-jobs.com', DROP = 'my.jobs.com';

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { SitesPane } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane) return 'SitesPane is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsu-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsu-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsu-sites');
  const rows = root.locator('.js-site');
  const row = (domain) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const input = root.getByRole('textbox', { name: 'Job site URL', exact: true });
  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain })), jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId })) };
  });
  const persisted = () => p.evaluate(() => {
    try { return (JSON.parse(localStorage.getItem('axion.jobs.v1') ?? 'null')?.state?.sites ?? []).map((x) => ({ id: x.id, domain: x.domain })); } catch { return []; }
  });

  check('the Job sites list shows rows', await until(async () => (await rows.count()) > 0, 8000));
  const before = await state();

  for (const d of [KEEP, DROP]) {
    await input.fill(d);
    await input.press('Enter');
    check(`${d} is listed after adding it`, await until(async () => (await row(d).count()) === 1, 8000));
  }

  const added = await state();
  const keep = added.sites.find((s) => s.domain === KEEP), drop = added.sites.find((s) => s.domain === DROP);
  check('the store holds both new sites', !!keep && !!drop && added.sites.length === before.sites.length + 2, JSON.stringify(added.sites));
  check('the two sites have different ids', !!keep && !!drop && keep.id !== drop.id, JSON.stringify([keep, drop]));
  check('all site ids in the store are distinct', new Set(added.sites.map((s) => s.id)).size === added.sites.length);
  check('the persisted store holds both sites with different ids', await until(async () => {
    const ps = await persisted();
    const a = ps.find((s) => s.domain === KEEP), z = ps.find((s) => s.domain === DROP);
    return !!a && !!z && a.id !== z.id && a.id === keep?.id && z.id === drop?.id;
  }, 4000), JSON.stringify(await persisted()));

  if (keep && drop) {
    // the scan simulation is random, so give each site one job directly in the store
    await p.evaluate(async ({ ids }) => {
      const { useJobs } = await import('/src/store/jobs.ts');
      const now = Date.now();
      const mk = (siteId, domain) => ({ id: `${siteId}-j0`, siteId, title: `Test job on ${domain}`, company: 'Test Co', remote: 'Remote', rate: '$40–60/h', skills: ['React'], match: 60, status: 'found', foundAt: now, url: `/jobs/${domain}`, summary: 'Test job.' });
      useJobs.setState((s) => ({ jobs: [mk(ids.keep, 'my-jobs.com'), mk(ids.drop, 'my.jobs.com'), ...s.jobs] }));
    }, { ids: { keep: keep.id, drop: drop.id } });
    const withJobs = await state();
    check('each new site has its own job', withJobs.jobs.filter((j) => j.siteId === keep.id).length === 1 && withJobs.jobs.filter((j) => j.siteId === drop.id).length === 1);
    check('job ids are distinct', new Set(withJobs.jobs.map((j) => j.id)).size === withJobs.jobs.length);
    const jobsText = async (d) => (await row(d).locator('.dim').first().textContent().catch(() => null)) ?? '';
    check(`the ${KEEP} row shows 1 job`, await until(async () => (await jobsText(KEEP)).startsWith('1 jobs'), 4000), await jobsText(KEEP));

    await row(DROP).hover();
    await row(DROP).getByRole('button', { name: `Remove ${DROP}`, exact: true }).click();
    check(`${DROP} is no longer listed`, await until(async () => (await row(DROP).count()) === 0, 8000));
    check(`${KEEP} is still listed`, (await row(KEEP).count()) === 1);
    check(`the ${KEEP} row still shows its job`, await until(async () => (await jobsText(KEEP)).startsWith('1 jobs'), 3000), await jobsText(KEEP));
    const after = await state();
    check(`the store still holds ${KEEP}`, after.sites.some((s) => s.id === keep.id && s.domain === KEEP), JSON.stringify(after.sites));
    check(`the store no longer holds ${DROP}`, !after.sites.some((s) => s.domain === DROP));
    check(`the store still holds the job of ${KEEP}`, after.jobs.filter((j) => j.siteId === keep.id).length === 1);
    check(`the store no longer holds the job of ${DROP}`, after.jobs.filter((j) => j.siteId === drop.id).length === 0);
    check('the other sites are untouched', after.sites.length === before.sites.length + 1, `${after.sites.length}, want ${before.sites.length + 1}`);
    check(`the persisted store still holds ${KEEP}`, await until(async () => {
      const ps = await persisted();
      return ps.some((s) => s.id === keep.id && s.domain === KEEP) && !ps.some((s) => s.domain === DROP);
    }, 4000), JSON.stringify(await persisted()));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
