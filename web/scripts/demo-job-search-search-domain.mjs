// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the search box also matches the job's site domain (shown on
// every row), as one more field matched on its own; the rows and the per-status counts use the same matcher.
// Like demo-job-search-query-url.mjs, this mounts the real page (default export, from the Vite dev server, with the
// app's own React, router and stores) inside the signed-in page, in a MemoryRouter; a small probe records the router URL.
// Every site is paused first, so the simulation does not add jobs while rows are counted.
// 1. Type "freelancer.com" in Search jobs: every listed row shows freelancer.com, the rows are exactly the store's
//    freelancer.com jobs, the "All N" count equals the number of rows, and the URL has ?jobq=freelancer.com.
// 2. A query that matches nothing still shows "No matching jobs".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-search-domain.mjs  (the base URL comes from _base.mjs)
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

const DOMAIN = 'freelancer.com';
const NO_MATCH = 'No matching jobs';

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls, DOMAIN }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const mod = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const Page = mod.default;
    if (!Page) return { err: 'JobSearchPage is not the default export' };
    for (const s of useJobs.getState().sites) useJobs.getState().setSiteState(s.id, 'paused');
    const { jobs, sites } = useJobs.getState();
    const site = sites.find((s) => s.domain === DOMAIN);
    if (!site) return { err: `no seeded site ${DOMAIN}` };
    const want = jobs.filter((j) => j.siteId === site.id).length;
    // the domain must not also be in a title, company or skill, so the rows found come from the domain field alone
    const elsewhere = jobs.filter((j) => [j.title, j.company, ...j.skills].some((t) => t.toLowerCase().includes(DOMAIN))).length;
    const h = pick(R, 'createElement');
    const useLocation = pick(RR, 'useLocation');
    const Probe = () => { const l = useLocation(); window.__jsdLoc = l.pathname + l.search; return null; };
    const host = document.createElement('div');
    host.id = 'jsd-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: ['/job-search?tab=jobs'] },
      h(Probe), h('div', { id: 'jsd-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(Page)))));
    return { want, total: jobs.length, elsewhere };
  }, { urls, DOMAIN }).catch((e) => ({ err: String(e) }));
  check('the real Job Search page is mounted with seeded jobs', !mounted.err, mounted.err ?? JSON.stringify(mounted));
  if (mounted.err) throw new Error(mounted.err);
  check(`the seed has some, but not all, jobs on ${DOMAIN}`, mounted.want > 0 && mounted.want < mounted.total, `${mounted.want}/${mounted.total}`);
  check(`no title, company or skill contains "${DOMAIN}"`, mounted.elsewhere === 0, String(mounted.elsewhere));

  const root = p.locator('#jsd-page');
  const search = root.getByLabel('Search jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const allOpt = root.getByRole('radiogroup', { name: 'Bid status' }).getByRole('radio', { name: /^All \d+$/ });
  const allNum = async () => Number(/(\d+)$/.exec((await allOpt.innerText()).trim())?.[1] ?? NaN);
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const loc = () => p.evaluate(() => window.__jsdLoc ?? '');
  const param = (u, k) => new URLSearchParams(u.split('?')[1] ?? '').get(k);

  check('every job is listed before searching', await until(async () => (await rows.count()) === mounted.total, 8000), `${await rows.count()} rows`);

  // 1. search by the site's domain
  await search.fill(DOMAIN);
  check(`typing "${DOMAIN}" lists that site's jobs`, await until(async () => (await rows.count()) === mounted.want, 8000), `${await rows.count()} rows, want ${mounted.want}`);
  const rowTexts = await rows.evaluateAll((els) => els.map((e) => e.textContent ?? ''));
  check(`every listed row shows ${DOMAIN}`, rowTexts.length > 0 && rowTexts.every((t) => t.includes(DOMAIN)), `${rowTexts.length} rows`);
  check('the "All N" count equals the number of rows', await until(async () => (await allNum()) === (await rows.count()), 8000), `All ${await allNum()}, ${await rows.count()} rows`);
  check(`the URL has ?jobq=${DOMAIN}`, await until(async () => param(await loc(), 'jobq') === DOMAIN, 8000), await loc());
  check('"No matching jobs" does not show', (await noMatch.count()) === 0);

  // 2. a query matching nothing
  await search.fill('zzqx-no-such-job-7');
  check('a query matching nothing hides every row', await until(async () => (await rows.count()) === 0, 8000), `${await rows.count()} rows`);
  check('"No matching jobs" still shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));
  check('the "All N" count is 0', await until(async () => (await allNum()) === 0, 8000), `All ${await allNum()}`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
