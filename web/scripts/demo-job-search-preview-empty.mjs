// Job Search site preview (web/src/pages/plugins/JobSearch.tsx): with no jobs yet, "Loading results…" (role=status) shows
// only while the site is scanning. A paused or idle site shows "No jobs found on this site yet. Start it to investigate."
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real SitesPane and
// Preview (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// api-version-proposals-stale-error.mjs mounts its list. The page's simulation driver is not mounted, so no job appears.
// 1. Add a site: it is scanning with no jobs, the preview says "Loading results…".
// 2. Pause it (before any job appears): no loading status, the "No jobs found on this site yet" line shows.
// 3. Start it again (the preview's Start button): the loading status comes back.
// 4. Idle (set through the jobs store): no loading status, the empty line shows.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-preview-empty.mjs  (the base URL comes from _base.mjs)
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

const DOMAIN = 'emptyboard.dev';
const LOADING = 'Loading results…';
const EMPTY = 'No jobs found on this site yet';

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
    const { SitesPane, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane || !Preview) return 'SitesPane or Preview is not exported';
    const h = pick(R, 'createElement'), useState = pick(R, 'useState');
    const host = document.createElement('div');
    host.id = 'jsp-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;gap:12px;background:#111;overflow:auto';
    document.body.appendChild(host);
    function Harness() {
      const sites = useJobs((s) => s.sites);
      const [selId, setSelId] = useState(null);
      const sel = sites.find((s) => s.id === selId);
      return h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
        h('aside', { id: 'jsp-sites', style: { width: 320 } }, h(SitesPane, { sel, onSel: setSelId })),
        h('section', { id: 'jsp-preview', 'aria-label': 'Site preview', 'data-site': sel?.id ?? '', style: { flex: 1 } }, sel ? h(Preview, { site: sel }) : null)));
    }
    pick(D, 'createRoot')(host).render(h(Harness));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane and Preview are mounted', mounted === 'ok', mounted);

  const preview = p.locator('#jsp-preview');
  const loading = preview.locator('[role=status]').filter({ hasText: LOADING });
  const empty = preview.getByText(EMPTY);
  const jobsShown = preview.locator('.js-mock-job');

  // 1. add a site
  await p.locator('#jsp-sites').getByLabel('Job site URL').fill(DOMAIN);
  await p.locator('#jsp-sites').getByRole('button', { name: 'Add site and start searching' }).click();
  check('the added site is selected in the preview', await until(async () => ((await preview.getAttribute('data-site')) ?? '').length > 0, 8000), String(await preview.getAttribute('data-site')));
  const siteId = await preview.getAttribute('data-site');
  check('the new site has no jobs', (await jobsShown.count()) === 0, `${await jobsShown.count()} jobs`);
  check('scanning with no jobs: the preview says "Loading results…"', await until(async () => (await loading.count()) === 1 && await loading.isVisible(), 8000));
  check('scanning: no "No jobs found" line', (await empty.count()) === 0);

  // 2. pause it before any job appears
  const row = p.locator('#jsp-sites [role=option]').filter({ hasText: DOMAIN });
  await row.hover();
  await p.locator('#jsp-sites').getByRole('button', { name: `Pause ${DOMAIN}`, exact: true }).click();
  check('the site shows PAUSED in the preview', await until(async () => (await preview.locator('.js-live').innerText()).includes('PAUSED'), 8000));
  check('paused with no jobs: no "Loading results…" status', await until(async () => (await loading.count()) === 0, 8000), `${await loading.count()} shown`);
  check('paused: the preview has no loading text at all', (await preview.getByText(LOADING).count()) === 0);
  check('paused: "No jobs found on this site yet. Start it to investigate." shows', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 8000));
  check('paused: still no jobs (paused before any job appeared)', (await jobsShown.count()) === 0);

  // 3. start it again
  await preview.getByRole('button', { name: 'Start', exact: true }).click();
  check('the site is live again', await until(async () => (await preview.locator('.js-live').innerText()).includes('LIVE'), 8000));
  check('started again: the "Loading results…" status comes back', await until(async () => (await loading.count()) === 1 && await loading.isVisible(), 8000));
  check('started again: the "No jobs found" line is gone', (await empty.count()) === 0);

  // 4. idle
  const idled = await p.evaluate(async (id) => { (await import('/src/store/jobs.ts')).useJobs.getState().setSiteState(id, 'idle'); return true; }, siteId).catch((e) => String(e));
  check('the site was set to idle', idled === true, String(idled));
  check('idle with no jobs: no "Loading results…" status', await until(async () => (await loading.count()) === 0, 8000));
  check('idle: the "No jobs found on this site yet" line shows', await until(async () => (await empty.count()) === 1 && await empty.isVisible(), 8000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
