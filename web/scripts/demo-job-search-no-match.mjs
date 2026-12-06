// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): when jobs exist but the status, site or search filter hides
// all of them, the list says "No matching jobs" with a Clear filters button, not "No jobs here yet".
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real JobsTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-preview-empty.mjs mounts SitesPane and Preview. The jobs store starts with its demo seed jobs.
// 1. The seeded jobs show as rows.
// 2. Type a search with no match: "No matching jobs" shows, "No jobs here yet" does not, no rows.
// 3. Click Clear filters: the search box is empty and the job rows return.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-no-match.mjs  (the base URL comes from _base.mjs)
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
const NO_JOBS = 'No jobs here yet';
const QUERY = 'zzqx-no-such-job-9271';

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
    if (!JobsTab) return 'JobsTab is not exported';
    if (!useJobs.getState().jobs.length) return 'the jobs store has no seed jobs';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsj-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsj-jobs', style: { flex: 1 } }, h(JobsTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab is mounted with seeded jobs', mounted === 'ok', mounted);

  const root = p.locator('#jsj-jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const noJobs = root.getByText(NO_JOBS);
  const search = root.getByLabel('Search jobs');

  // 1. seeded jobs show
  check('job rows show before filtering', await until(async () => (await rows.count()) > 0, 8000), `${await rows.count()} rows`);
  const before = await rows.count();
  check('no empty state while jobs show', (await noMatch.count()) === 0 && (await noJobs.count()) === 0);

  // 2. a search with no match
  await search.fill(QUERY);
  check('a search with no match hides every row', await until(async () => (await rows.count()) === 0, 8000), `${await rows.count()} rows`);
  check('"No matching jobs" shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));
  check('"No jobs here yet" does not show', (await noJobs.count()) === 0);
  const clear = root.getByRole('button', { name: 'Clear filters', exact: true });
  check('a Clear filters button shows', (await clear.count()) === 1 && await clear.isVisible());

  // 3. clear filters
  await clear.click();
  check('the search box is empty after Clear filters', await until(async () => (await search.inputValue()) === '', 8000));
  check('the job rows return after Clear filters', await until(async () => (await rows.count()) >= before, 8000), `${await rows.count()} of ${before}`);
  check('"No matching jobs" is gone', await until(async () => (await noMatch.count()) === 0, 8000));
  check('"No jobs here yet" still not shown', (await noJobs.count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
