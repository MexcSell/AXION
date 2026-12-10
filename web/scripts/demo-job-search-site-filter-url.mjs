// Job Search (web/src/pages/plugins/JobSearch.tsx): the Jobs tab's site filter lives in the ?jobsite= search param
// (not ?site=, which is Investigate's selection), and the Investigate preview has a "View N jobs" button that opens
// the Jobs tab with ?jobsite= set to that site.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real page
// (default export, from the Vite dev server, with the app's own React, router and stores) inside the signed-in page,
// in a MemoryRouter, the way demo-job-search-kpi-filter.mjs does. A small probe records the router URL.
// Every site is paused first, so the simulation does not add jobs while rows are counted.
// 1. Mount at ?tab=jobs&jobsite=s-upwork: "Filter by site" shows upwork.com and every row is from upwork.com.
// 2. Mount at ?tab=jobs&jobsite=bogus: "Filter by site" shows All sites and every job is listed.
// 3. Mount at ?tab=investigate&site=s-upwork, click "View N jobs": the URL has tab=jobs and jobsite=s-upwork, the filter
//    shows upwork.com and the row count equals N. Mounting again at that URL (a reload) keeps the filter.
// 4. Picking All sites removes ?jobsite= from the URL.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-filter-url.mjs  (the base URL comes from _base.mjs)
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

let urls = null;
const open = async () => {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  // pause every site, so the simulation does not add or change jobs while rows are counted
  await p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    for (const s of useJobs.getState().sites) useJobs.getState().setSiteState(s.id, 'paused');
  });
};
/** mount the real Job Search page at `entry` in a MemoryRouter; the probe keeps the router URL in window.__jsfLoc */
const mount = (entry) => p.evaluate(async ({ urls, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const Page = mod.default;
  if (!Page) return 'JobSearchPage is not the default export';
  const h = pick(R, 'createElement');
  const useLocation = pick(RR, 'useLocation');
  const Probe = () => { const l = useLocation(); window.__jsfLoc = l.pathname + l.search; return null; };
  if (window.__jsfRoot) { window.__jsfRoot.unmount(); document.getElementById('jsf-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jsf-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jsfRoot = root;
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] },
    h(Probe), h('div', { id: 'jsf-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(Page)))));
  return 'ok';
}, { urls, entry }).catch((e) => String(e));

const root = p.locator('#jsf-page');
const siteSel = root.getByLabel('Filter by site');
const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
const viewBtn = root.locator('section[aria-label="Site preview"]').getByRole('button', { name: /^View \d+ jobs?$/ });
const selText = () => siteSel.evaluate((el) => el.options[el.selectedIndex]?.textContent ?? '');
const domains = () => rows.evaluateAll((els) => els.map((e) => e.querySelector('.dim.ellipsis')?.textContent ?? ''));
const loc = () => p.evaluate(() => window.__jsfLoc ?? '');
const param = (u, k) => new URLSearchParams(u.split('?')[1] ?? '').get(k);
const storeCount = (siteId) => p.evaluate(async (siteId) => {
  const { useJobs } = await import('/src/store/jobs.ts');
  const jobs = useJobs.getState().jobs;
  return siteId ? jobs.filter((j) => j.siteId === siteId).length : jobs.length;
}, siteId);
const onlyUpwork = async () => { const d = await domains(); return d.length > 0 && d.every((x) => x.includes('upwork.com')) && d.length === await storeCount('s-upwork'); };

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));
  const nUp = await storeCount('s-upwork');
  check('the seed has upwork jobs, but not every job', nUp > 0 && nUp < await storeCount(null), `upwork ${nUp}`);

  // 1. ?jobsite=s-upwork
  let m = await mount('/job-search?tab=jobs&jobsite=s-upwork');
  check('the real Job Search page is mounted', m === 'ok', m);
  check('the site filter shows upwork.com', await until(async () => (await siteSel.inputValue()) === 's-upwork' && (await selText()) === 'upwork.com', 8000), await selText().catch(() => ''));
  check('every row is from upwork.com and all its jobs are listed', await until(onlyUpwork, 8000), JSON.stringify((await domains()).slice(0, 5)));

  // 2. ?jobsite=bogus falls back to All sites
  m = await mount('/job-search?tab=jobs&jobsite=bogus');
  check('the page mounts at jobsite=bogus', m === 'ok', m);
  check('?jobsite=bogus shows All sites', await until(async () => (await siteSel.inputValue()) === 'all' && (await selText()) === 'All sites', 8000), await selText().catch(() => ''));
  check('?jobsite=bogus lists every job', await until(async () => (await rows.count()) === await storeCount(null), 8000), `${await rows.count()} rows`);

  // 3. "View N jobs" in Investigate
  m = await mount('/job-search?tab=investigate&site=s-upwork');
  check('the page mounts on Investigate', m === 'ok', m);
  check('the preview shows a "View N jobs" button', await until(async () => (await viewBtn.count()) === 1, 8000));
  const n = Number(/(\d+)/.exec((await viewBtn.innerText()).trim())?.[1] ?? NaN);
  check('N equals the number of upwork jobs', n === nUp, `N ${n}, upwork ${nUp}`);
  await viewBtn.click();
  check('the URL has tab=jobs and jobsite=s-upwork', await until(async () => { const u = await loc(); return param(u, 'tab') === 'jobs' && param(u, 'jobsite') === 's-upwork'; }, 8000), await loc());
  check('Investigate\'s ?site= is kept', param(await loc(), 'site') === 's-upwork', await loc());
  check('the site filter shows upwork.com', await until(async () => (await siteSel.inputValue()) === 's-upwork' && (await selText()) === 'upwork.com', 8000), await selText().catch(() => ''));
  check('the row count equals N and every row is from upwork.com', await until(async () => (await rows.count()) === n && (await domains()).every((d) => d.includes('upwork.com')), 8000), `${await rows.count()} rows, N ${n}`);
  const saved = await loc();

  // reload: the filter comes back from the URL
  await open();
  m = await mount(saved);
  check('the page mounts again after a reload', m === 'ok', m);
  check('after a reload the filter still shows upwork.com', await until(async () => (await siteSel.inputValue()) === 's-upwork', 8000));
  check('after a reload only upwork rows show', await until(onlyUpwork, 8000), JSON.stringify((await domains()).slice(0, 5)));

  // 4. All sites removes ?jobsite=
  await siteSel.selectOption('all');
  check('picking All sites removes ?jobsite=', await until(async () => param(await loc(), 'jobsite') === null, 8000), await loc());
  check('All sites lists every job', await until(async () => (await rows.count()) === await storeCount(null), 8000), `${await rows.count()} rows`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
