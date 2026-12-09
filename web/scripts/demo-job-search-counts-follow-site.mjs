// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the Bid status counts follow the site chosen in
// "Filter by site", so each button's count matches the rows it shows (no "Skipped 3" that opens an empty list).
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real JobsTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-skipped-filter.mjs does. The jobs store starts with its demo seed jobs.
// 1. Pick one site (one that holds some but not all jobs) in "Filter by site".
// 2. "All N": N equals the row count and the number of that site's jobs.
// 3. Every status button: its count equals the rows shown after clicking it, and every row is from the chosen site.
// 4. Back to "All sites": "All N" counts every job again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-counts-follow-site.mjs  (the base URL comes from _base.mjs)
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

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // the dependency URLs the app itself uses (same module instances as the running app)
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { JobsTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!JobsTab) return { err: 'JobsTab is not exported' };
    const { jobs, sites } = useJobs.getState();
    // a site that holds some, but not all, of the jobs: its counts differ from the all-sites counts
    const per = sites.map((s) => ({ id: s.id, domain: s.domain, n: jobs.filter((j) => j.siteId === s.id).length }))
      .filter((s) => s.n > 0 && s.n < jobs.length).sort((a, b) => b.n - a.n);
    if (!per.length) return { err: 'no seeded site holds some but not all jobs' };
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jcf-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jcf-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    return { site: per[0], total: jobs.length };
  }, { urls }).catch((e) => ({ err: String(e) }));
  check('the real JobsTab is mounted with a seeded site to pick', !mounted.err, mounted.err ?? '');
  if (mounted.err) throw new Error(mounted.err);
  const { site } = mounted;

  const storeJobs = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.map((j) => ({ siteId: j.siteId, status: j.status }));
  });

  const root = p.locator('#jcf-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const radios = group.getByRole('radio');
  const allOpt = group.getByRole('radio', { name: /^All \d+$/ });
  const siteSel = root.getByLabel('Filter by site');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const numOf = async (loc) => Number(/(\d+)$/.exec((await loc.innerText()).trim())?.[1] ?? NaN);

  check('the Bid status buttons show', await until(async () => (await allOpt.count()) === 1, 8000));

  // 1. pick one site
  await siteSel.selectOption(site.id);
  check('the site is chosen', await until(async () => (await siteSel.inputValue()) === site.id, 8000), site.domain);

  // 2. "All N" equals the rows and the site's jobs
  const nSite = (await storeJobs()).filter((j) => j.siteId === site.id).length;
  check('"All N" counts only the chosen site\'s jobs', await until(async () => (await numOf(allOpt)) === nSite, 8000), `All ${await numOf(allOpt)}, site has ${nSite}`);
  check('"All N" equals the row count', await until(async () => (await rows.count()) === (await numOf(allOpt)), 8000), `All ${await numOf(allOpt)}, ${await rows.count()} rows`);

  // 3. every status button: its count equals the rows shown after clicking it
  const n = await radios.count();
  check('there are status buttons besides All', n > 1, `${n} buttons`);
  for (let i = 0; i < n; i++) {
    const r = radios.nth(i);
    const label = (await r.innerText()).trim();
    const want = await numOf(r);
    await r.click();
    await until(async () => (await r.getAttribute('aria-checked')) === 'true', 8000);
    const ok = await until(async () => (await rows.count()) === (await numOf(r)), 8000);
    check(`"${label}" count equals the rows it shows`, ok, `count ${await numOf(r)} (was ${want}), ${await rows.count()} rows`);
    const domains = await rows.evaluateAll((els) => els.map((e) => e.querySelector('.dim.ellipsis')?.textContent ?? ''));
    check(`"${label}" rows are all from ${site.domain}`, domains.every((d) => d.includes(site.domain)), JSON.stringify(domains.slice(0, 5)));
  }

  // 4. back to All sites: All counts every job
  await allOpt.click();
  await siteSel.selectOption('all');
  const nAll = (await storeJobs()).length;
  check('"All N" counts every job with All sites', await until(async () => (await numOf(allOpt)) === nAll && (await rows.count()) === nAll, 8000), `All ${await numOf(allOpt)}, ${await rows.count()} rows, store ${nAll}`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
