// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): when the only active filter is ?jobsite= and that site has
// no jobs at all (e.g. after "View 0 jobs" on a newly added site), the list says "No jobs on <domain> yet" with a
// "Show all sites" button, not the generic "No matching jobs". With a search (or status) filter on, "No matching jobs" stays.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real JobsTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, in a MemoryRouter,
// the way demo-job-search-no-match.mjs does. The jobs store starts with its demo seed jobs.
// 1. addSite() a new domain (then pause it), mount at ?jobsite=<id>: "No jobs on <domain> yet" shows, "No matching jobs" does not.
// 2. Click "Show all sites": the seeded rows show and the empty state is gone.
// 3. Mount at ?jobsite=s-upwork&jobq=zzz: "No matching jobs" shows, the site message does not.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-empty-site.mjs  (the base URL comes from _base.mjs)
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

const NO_MATCH = 'No matching jobs';
const DOMAIN = `emptysite${Date.now().toString(36)}.com`;

/** mount the real JobsTab at `entry` in a MemoryRouter (replacing an earlier mount) */
const mount = (urls, entry) => p.evaluate(async ({ urls, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const { JobsTab } = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  if (!JobsTab) return 'JobsTab is not exported';
  const h = pick(R, 'createElement');
  if (window.__jesRoot) { window.__jesRoot.unmount(); document.getElementById('jes-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jes-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jesRoot = root;
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] }, h('div', { id: 'jes-jobs', style: { flex: 1 } }, h(JobsTab)))));
  return 'ok';
}, { urls, entry }).catch((e) => String(e));

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // the dependency URLs the app itself uses (same module instances as the running app)
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  // add a new site and pause every site, so no job is added while the list is checked
  const added = await p.evaluate(async (domain) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    if (!useJobs.getState().jobs.length) return { error: 'the jobs store has no seed jobs' };
    const r = useJobs.getState().addSite(domain);
    if (!r.ok) return { error: r.error };
    for (const s of useJobs.getState().sites) useJobs.getState().setSiteState(s.id, 'paused');
    return { id: r.site.id, domain: r.site.domain, mine: useJobs.getState().jobs.filter((j) => j.siteId === r.site.id).length };
  }, DOMAIN).catch((e) => ({ error: String(e) }));
  check('a new site is added with no jobs', !!added.id && added.mine === 0, JSON.stringify(added));
  const siteMsg = `No jobs on ${added.domain ?? DOMAIN} yet`;

  const root = p.locator('#jes-jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const noSite = root.getByText(siteMsg, { exact: true });
  const showAll = root.getByRole('button', { name: 'Show all sites', exact: true });

  // 1. ?jobsite=<new site>
  let m = await mount(urls, `/job-search?tab=jobs&jobsite=${encodeURIComponent(added.id ?? '')}`);
  check('the real JobsTab is mounted at the new site', m === 'ok', m);
  check(`"${siteMsg}" shows`, await until(async () => (await noSite.count()) === 1 && await noSite.isVisible(), 8000));
  check('"No matching jobs" does not show', (await noMatch.count()) === 0);
  check('no rows show', (await rows.count()) === 0, `${await rows.count()} rows`);
  check('a "Show all sites" button shows', (await showAll.count()) === 1 && await showAll.isVisible());

  // 2. Show all sites
  await showAll.click();
  check('the seeded rows show after "Show all sites"', await until(async () => (await rows.count()) > 0, 8000), `${await rows.count()} rows`);
  check('the site message is gone', await until(async () => (await noSite.count()) === 0, 8000));
  check('"No matching jobs" still does not show', (await noMatch.count()) === 0);
  check('the site filter shows All sites', (await root.getByLabel('Filter by site').inputValue()) === 'all');

  // 3. a search with no match on a site with jobs keeps "No matching jobs"
  m = await mount(urls, '/job-search?tab=jobs&jobsite=s-upwork&jobq=zzz');
  check('the real JobsTab is mounted at jobsite=s-upwork&jobq=zzz', m === 'ok', m);
  check('"No matching jobs" shows with a search on', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));
  check('no "No jobs on … yet" message with a search on', (await root.getByText(/^No jobs on .* yet$/).count()) === 0);
  check('no rows show with the search', (await rows.count()) === 0, `${await rows.count()} rows`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
