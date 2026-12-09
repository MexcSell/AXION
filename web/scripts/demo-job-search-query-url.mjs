// Job Search (web/src/pages/plugins/JobSearch.tsx): the Jobs tab's search text lives in the ?jobq= search param
// (trimmed, replaced in history, removed when empty), next to ?status= and ?jobsite=, so a reload or shared link keeps
// all three filters; Clear filters removes status, jobsite and jobq in one update.
// The Job Search page has no route in the app, so this script mounts the real page (default export, from the Vite dev
// server, with the app's own React, router and stores) inside the signed-in page, in a MemoryRouter, the way
// demo-job-search-site-filter-url.mjs does. A small probe records the router URL.
// Every site is paused first, so the simulation does not add jobs while rows are counted.
// 1. Mount at ?tab=jobs, type a query (with outer spaces): the URL has jobq=<trimmed query> and the rows are filtered.
// 2. Mount again at that URL (a reload): the search box shows the query and the same rows are listed.
// 3. Emptying the search box removes ?jobq=.
// 4. Mount at ?tab=jobs&status=…&jobsite=…&jobq=<no match>: "No matching jobs"; Clear filters removes all three params,
//    empties the search box and every job is listed again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-query-url.mjs  (the base URL comes from _base.mjs)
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
  await p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    for (const s of useJobs.getState().sites) useJobs.getState().setSiteState(s.id, 'paused');
  });
};
/** mount the real Job Search page at `entry` in a MemoryRouter; the probe keeps the router URL in window.__jsqLoc */
const mount = (entry) => p.evaluate(async ({ urls, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const Page = mod.default;
  if (!Page) return 'JobSearchPage is not the default export';
  const h = pick(R, 'createElement');
  const useLocation = pick(RR, 'useLocation');
  const Probe = () => { const l = useLocation(); window.__jsqLoc = l.pathname + l.search; return null; };
  if (window.__jsqRoot) { window.__jsqRoot.unmount(); document.getElementById('jsq-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jsq-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jsqRoot = root;
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] },
    h(Probe), h('div', { id: 'jsq-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(Page)))));
  return 'ok';
}, { urls, entry }).catch((e) => String(e));

const root = p.locator('#jsq-page');
const search = root.getByLabel('Search jobs');
const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
const titles = () => rows.evaluateAll((els) => els.map((e) => e.querySelector('b')?.textContent ?? '').sort());
const loc = () => p.evaluate(() => window.__jsqLoc ?? '');
const param = (u, k) => new URLSearchParams(u.split('?')[1] ?? '').get(k);
const store = () => p.evaluate(async () => {
  const { useJobs } = await import('/src/store/jobs.ts');
  return useJobs.getState().jobs.map((j) => ({ title: j.title, company: j.company, skills: j.skills, status: j.status, siteId: j.siteId }));
});
const matches = (jobs, q) => jobs.filter((j) => [j.title, j.company, ...j.skills].some((t) => t.toLowerCase().includes(q.toLowerCase())));

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));
  const jobs = await store();
  // a query that matches some jobs but not all: the first job's company (or failing that, its title)
  const query = [jobs[0]?.company, jobs[0]?.title].find((c) => c && matches(jobs, c).length < jobs.length) ?? '';
  const want = matches(jobs, query).map((j) => j.title).sort();
  check('the seed has a query that matches some jobs but not all', !!query && want.length > 0 && want.length < jobs.length, `"${query}" ${want.length}/${jobs.length}`);

  // 1. type a query
  let m = await mount('/job-search?tab=jobs');
  check('the real Job Search page is mounted', m === 'ok', m);
  check('every job is listed before searching', await until(async () => (await rows.count()) === jobs.length, 8000), `${await rows.count()} rows`);
  await search.fill(`  ${query}  `);
  check('the URL has ?jobq= with the trimmed query', await until(async () => param(await loc(), 'jobq') === query, 8000), await loc());
  check('the rows are filtered by the query', await until(async () => JSON.stringify(await titles()) === JSON.stringify(want), 8000), `${await rows.count()} rows, want ${want.length}`);
  const saved = await loc();

  // 2. reload: the query comes back from the URL
  await open();
  m = await mount(saved);
  check('the page mounts again after a reload', m === 'ok', m);
  check('after a reload the search box shows the query', await until(async () => (await search.inputValue()) === query, 8000), await search.inputValue().catch(() => ''));
  check('after a reload the same filtered rows show', await until(async () => JSON.stringify(await titles()) === JSON.stringify(want), 8000), `${await rows.count()} rows, want ${want.length}`);

  // 3. emptying the search box removes ?jobq=
  await search.fill('');
  check('an empty search removes ?jobq=', await until(async () => param(await loc(), 'jobq') === null, 8000), await loc());
  check('an empty search lists every job', await until(async () => (await rows.count()) === jobs.length, 8000), `${await rows.count()} rows`);

  // 4. Clear filters removes status, jobsite and jobq together
  const j0 = jobs[0];
  m = await mount(`/job-search?tab=jobs&status=${encodeURIComponent(j0.status)}&jobsite=${encodeURIComponent(j0.siteId)}&jobq=zzqx-no-such-job-7`);
  check('the page mounts with all three filters', m === 'ok', m);
  check('the search box shows the no-match query', await until(async () => (await search.inputValue()) === 'zzqx-no-such-job-7', 8000));
  const clear = root.getByRole('button', { name: 'Clear filters', exact: true });
  check('"No matching jobs" with Clear filters shows', await until(async () => (await clear.count()) === 1 && (await rows.count()) === 0, 8000), `${await rows.count()} rows`);
  await clear.click();
  check('Clear filters removes status, jobsite and jobq', await until(async () => { const u = await loc(); return param(u, 'status') === null && param(u, 'jobsite') === null && param(u, 'jobq') === null; }, 8000), await loc());
  check('Clear filters keeps tab=jobs', param(await loc(), 'tab') === 'jobs', await loc());
  check('the search box is empty after Clear filters', await until(async () => (await search.inputValue()) === '', 8000));
  check('every job is listed after Clear filters', await until(async () => (await rows.count()) === jobs.length, 8000), `${await rows.count()} rows`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
