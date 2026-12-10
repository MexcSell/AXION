// Job Search (web/src/pages/plugins/JobSearch.tsx): the KPI tiles and the Investigate preview's "View N jobs" button
// clear the other Jobs filters, so the list shows what was counted.
// The tiles count over every job: a click sets ?tab and ?status and also removes a leftover ?jobsite= and ?jobq=, in one
// URL update. "View N jobs" counts every job of its site: it sets ?jobsite= and removes ?status= and a leftover ?jobq=.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real page
// (default export, from the Vite dev server, with the app's own React, router and stores) inside the signed-in page,
// in a MemoryRouter, the way demo-job-search-site-filter-url.mjs does. A small probe records the router URL.
// Every site is paused first, so the simulation does not add jobs while rows are counted.
// 1. Mount at ?tab=jobs&jobsite=s-upwork&jobq=<text> (the list is narrowed), click "Bids sent": the URL has status=bid
//    and no jobsite/jobq, the site filter shows All sites, the search box is empty, and the rows are every "Bid sent"
//    job. The tile counts bid + won + not selected (its existing meaning), so the tile equals the sum of those three
//    segment counts, and the row count equals the Bid sent segment.
// 2. Mount again with the same stale filters, click "Won": no jobsite/jobq, and the row count equals the tile value.
// 3. Mount at ?tab=investigate&site=s-upwork&jobq=<text>, click "View N jobs": the URL has jobsite=s-upwork and no jobq,
//    the search box is empty and N rows show, all from upwork.com.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-kpi-clears-filters.mjs  (the base URL comes from _base.mjs)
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
/** mount the real Job Search page at `entry` in a MemoryRouter; the probe keeps the router URL in window.__jskcLoc */
const mount = (entry) => p.evaluate(async ({ urls, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const Page = mod.default;
  if (!Page) return 'JobSearchPage is not the default export';
  const h = pick(R, 'createElement');
  const useLocation = pick(RR, 'useLocation');
  const Probe = () => { const l = useLocation(); window.__jskcLoc = l.pathname + l.search; return null; };
  if (window.__jskcRoot) { window.__jskcRoot.unmount(); document.getElementById('jskc-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jskc-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jskcRoot = root;
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] },
    h(Probe), h('div', { id: 'jskc-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(Page)))));
  return 'ok';
}, { urls, entry }).catch((e) => String(e));

const root = p.locator('#jskc-page');
const group = root.getByRole('radiogroup', { name: 'Bid status' });
const seg = (re) => group.getByRole('radio', { name: re });
const siteSel = root.getByLabel('Filter by site');
const search = root.getByLabel('Search jobs');
const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
const viewBtn = root.locator('section[aria-label="Site preview"]').getByRole('button', { name: /^View \d+ jobs?$/ });
const tile = (label) => root.getByRole('button', { name: new RegExp(`^${esc(label)}: \\d+$`) });
const tileNum = async (label) => Number(/(\d+)$/.exec((await tile(label).getAttribute('aria-label')) ?? '')?.[1] ?? NaN);
const segNum = async (re) => Number(/(\d+)$/.exec((await seg(re).innerText()).trim())?.[1] ?? NaN);
const chips = () => rows.evaluateAll((els) => els.map((e) => e.querySelector(':scope > .chip')?.textContent?.trim() ?? ''));
const domains = () => rows.evaluateAll((els) => els.map((e) => e.querySelector('.dim.ellipsis')?.textContent ?? ''));
const loc = () => p.evaluate(() => window.__jskcLoc ?? '');
const param = (u, k) => new URLSearchParams(u.split('?')[1] ?? '').get(k);
const storeCount = (siteId, statuses) => p.evaluate(async ({ siteId, statuses }) => {
  const { useJobs } = await import('/src/store/jobs.ts');
  return useJobs.getState().jobs.filter((j) => (!siteId || j.siteId === siteId) && (!statuses || statuses.includes(j.status))).length;
}, { siteId, statuses });
/** a search text that keeps some but not all of the site's jobs (the same per-field match as the Jobs tab), else one that keeps none */
const narrowingQuery = (siteId) => p.evaluate(async (siteId) => {
  const { useJobs } = await import('/src/store/jobs.ts');
  const mine = useJobs.getState().jobs.filter((j) => j.siteId === siteId);
  const hits = (q) => mine.filter((j) => [j.title, j.company, ...j.skills].some((t) => t.toLowerCase().includes(q))).length;
  for (const j of mine) for (const t of j.skills) { const q = t.trim().toLowerCase(); if (/^[a-z0-9]+$/.test(q) && hits(q) > 0 && hits(q) < mine.length) return q; }
  return 'zzqxnomatch';
}, siteId);
const entry = (params) => '/job-search?' + new URLSearchParams(params).toString();

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));
  const nAll = await storeCount(null, null);
  const nUp = await storeCount('s-upwork', null);
  check('the seed has upwork jobs, but not every job', nUp > 0 && nUp < nAll, `upwork ${nUp}, all ${nAll}`);
  const q = await narrowingQuery('s-upwork');
  const nBid = await storeCount(null, ['bid']);
  const nWon = await storeCount(null, ['won']);
  check('the seed has Bid sent and Won jobs', nBid > 0 && nWon > 0, `bid ${nBid}, won ${nWon}`);

  // 1. "Bids sent" with a stale site filter and search
  const stale = { tab: 'jobs', jobsite: 's-upwork', jobq: q };
  let m = await mount(entry(stale));
  check('the real Job Search page is mounted', m === 'ok', m);
  check('the stale filters narrow the list first', await until(async () => (await group.count()) === 1 && (await rows.count()) < nAll && (await search.inputValue()) === q, 8000), `${await rows.count()} rows of ${nAll}, q "${q}"`);
  check('the Bids sent tile shows', await until(async () => (await tile('Bids sent').count()) === 1, 8000));
  await tile('Bids sent').click();
  check('the URL has status=bid and no jobsite/jobq', await until(async () => { const u = await loc(); return param(u, 'tab') === 'jobs' && param(u, 'status') === 'bid' && param(u, 'jobsite') === null && param(u, 'jobq') === null; }, 8000), await loc());
  check('the site filter shows All sites', await until(async () => (await siteSel.inputValue()) === 'all', 8000));
  check('the search box is empty', await until(async () => (await search.inputValue()) === '', 8000), await search.inputValue().catch(() => ''));
  check('every Bid sent job is listed (not narrowed by the old filters)', await until(async () => { const c = await chips(); return c.length === nBid && c.every((x) => x === 'Bid sent'); }, 8000), `${(await chips()).length} rows, ${nBid} bid jobs`);
  check('the row count equals the Bid sent segment', await until(async () => (await rows.count()) === await segNum(/^Bid sent \d+$/), 8000));
  // the tile counts bid + won + not selected over every job: with the filters cleared, the segments add up to it
  const bidsTile = await tileNum('Bids sent');
  const segSum = (await segNum(/^Bid sent \d+$/)) + (await segNum(/^Won \d+$/)) + (await segNum(/^Not selected \d+$/));
  check('the Bids sent tile equals the Bid sent + Won + Not selected rows it counts', bidsTile === segSum && bidsTile === await storeCount(null, ['bid', 'won', 'lost']), `tile ${bidsTile}, segments ${segSum}`);

  // 2. "Won" with the same stale filters: the rows equal the tile value
  m = await mount(entry(stale));
  check('the page mounts again with the stale filters', m === 'ok', m);
  check('the Won tile shows', await until(async () => (await tile('Won').count()) === 1 && (await rows.count()) < nAll, 8000));
  await tile('Won').click();
  check('Won: the URL has status=won and no jobsite/jobq', await until(async () => { const u = await loc(); return param(u, 'status') === 'won' && param(u, 'jobsite') === null && param(u, 'jobq') === null; }, 8000), await loc());
  check('Won: the row count equals the tile value', await until(async () => { const c = await chips(); return c.length === nWon && c.every((x) => x === 'Won') && c.length === await tileNum('Won'); }, 8000), `${(await chips()).length} rows, tile ${await tileNum('Won')}`);

  // 3. "View N jobs" with a stale search
  m = await mount(entry({ tab: 'investigate', site: 's-upwork', jobq: q }));
  check('the page mounts on Investigate', m === 'ok', m);
  check('the preview shows a "View N jobs" button', await until(async () => (await viewBtn.count()) === 1, 8000));
  const n = Number(/(\d+)/.exec((await viewBtn.innerText()).trim())?.[1] ?? NaN);
  check('N equals the number of upwork jobs', n === nUp, `N ${n}, upwork ${nUp}`);
  await viewBtn.click();
  check('the URL has jobsite=s-upwork and no jobq', await until(async () => { const u = await loc(); return param(u, 'tab') === 'jobs' && param(u, 'jobsite') === 's-upwork' && param(u, 'jobq') === null; }, 8000), await loc());
  check('the search box is empty', await until(async () => (await search.inputValue()) === '', 8000), await search.inputValue().catch(() => ''));
  check('N rows show, all from upwork.com', await until(async () => { const d = await domains(); return d.length === n && d.every((x) => x.includes('upwork.com')); }, 8000), `${await rows.count()} rows, N ${n}`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
