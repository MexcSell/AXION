// Job Search (web/src/pages/plugins/JobSearch.tsx): the Jobs tab's selected job lives in the ?job= search param, so a
// reload or shared link reopens the same job detail. An unknown id falls back to the first listed row, and the KPI
// tiles clear ?job= when they rewrite the filters.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real page
// (default export, from the Vite dev server, with the app's own React, router and stores) inside the signed-in page,
// in a MemoryRouter, the way demo-job-search-site-filter-url.mjs does. A small probe records the router URL.
// Every site is paused first, so the simulation does not add jobs while rows are compared.
// 1. Mount at ?tab=jobs, click the second row: the URL has ?job=<id>.
// 2. Reload (mount again at that URL): the second row is aria-selected and the detail title matches its title.
// 3. Mount at ?tab=jobs&job=bogus: the first row is selected and the detail shows it.
// 4. Mount at the saved URL, click the "Jobs researched" tile: ?job= is gone.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-job-url.mjs  (the base URL comes from _base.mjs)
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
  // pause every site, so the simulation does not add or change jobs while rows are compared
  await p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    for (const s of useJobs.getState().sites) useJobs.getState().setSiteState(s.id, 'paused');
  });
};
/** mount the real Job Search page at `entry` in a MemoryRouter; the probe keeps the router URL in window.__jsjLoc */
const mount = (entry) => p.evaluate(async ({ urls, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const Page = mod.default;
  if (!Page) return 'JobSearchPage is not the default export';
  const h = pick(R, 'createElement');
  const useLocation = pick(RR, 'useLocation');
  const Probe = () => { const l = useLocation(); window.__jsjLoc = l.pathname + l.search; return null; };
  if (window.__jsjRoot) { window.__jsjRoot.unmount(); document.getElementById('jsj-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jsj-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jsjRoot = root;
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] },
    h(Probe), h('div', { id: 'jsj-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(Page)))));
  return 'ok';
}, { urls, entry }).catch((e) => String(e));

const root = p.locator('#jsj-page');
const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
const detailTitle = root.locator('aside[aria-label="Job details"] .js-d-title');
const tile = (label) => root.getByRole('button', { name: new RegExp(`^${esc(label)}: \\d+$`) });
const rowTitle = (i) => rows.nth(i).locator('b.ellipsis').innerText();
const selectedIdx = () => rows.evaluateAll((els) => els.map((e, i) => (e.getAttribute('aria-selected') === 'true' ? i : -1)).filter((i) => i >= 0));
const loc = () => p.evaluate(() => window.__jsjLoc ?? '');
const param = (u, k) => new URLSearchParams(u.split('?')[1] ?? '').get(k);
const storeJob = (id) => p.evaluate(async (id) => {
  const { useJobs } = await import('/src/store/jobs.ts');
  return useJobs.getState().jobs.find((j) => j.id === id)?.title ?? null;
}, id);
const sameSel = async (i) => { const s = await selectedIdx(); return s.length === 1 && s[0] === i && (await detailTitle.count()) === 1 && (await detailTitle.innerText()).trim() === (await rowTitle(i)).trim(); };

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  // 1. select the second row: ?job=<id>
  let m = await mount('/job-search?tab=jobs');
  check('the real Job Search page is mounted', m === 'ok', m);
  check('the list has at least two rows', await until(async () => (await rows.count()) >= 2, 8000), `${await rows.count()} rows`);
  check('the first row is selected by default', await until(() => sameSel(0), 8000), JSON.stringify(await selectedIdx()));
  const second = (await rowTitle(1)).trim();
  await rows.nth(1).click();
  check('the URL has ?job=<id>', await until(async () => !!param(await loc(), 'job'), 8000), await loc());
  const id = param(await loc(), 'job');
  check('?job= is the id of the second row\'s job', (await storeJob(id)) === second, `${id} -> ${await storeJob(id)}, row "${second}"`);
  check('the second row is selected and the detail shows it', await until(() => sameSel(1), 8000), JSON.stringify(await selectedIdx()));
  const saved = await loc();

  // 2. reload: the same row is selected and the detail title matches
  await open();
  m = await mount(saved);
  check('the page mounts again after a reload', m === 'ok', m);
  check('after a reload the second row is aria-selected and the detail title matches', await until(async () => (await rowTitle(1)).trim() === second && await sameSel(1), 8000), JSON.stringify(await selectedIdx()));

  // 3. ?job=bogus falls back to the first row
  m = await mount('/job-search?tab=jobs&job=bogus');
  check('the page mounts at job=bogus', m === 'ok', m);
  check('?job=bogus selects the first row', await until(async () => (await rows.count()) >= 2 && await sameSel(0), 8000), JSON.stringify(await selectedIdx()));

  // 4. a KPI tile clears ?job=
  m = await mount(saved);
  check('the page mounts at the saved URL', m === 'ok', m);
  check('the Jobs researched tile shows', await until(async () => (await tile('Jobs researched').count()) === 1 && await sameSel(1), 8000));
  await tile('Jobs researched').click();
  check('clicking a KPI tile removes ?job=', await until(async () => { const u = await loc(); return param(u, 'tab') === 'jobs' && param(u, 'job') === null; }, 8000), await loc());
  check('after the tile the first row is selected', await until(() => sameSel(0), 8000), JSON.stringify(await selectedIdx()));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
