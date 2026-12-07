// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the job detail panel follows the filtered list. A selected job
// that the status, site or search filter hides is not shown in the detail panel; the detail always matches a visible row.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real JobsTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-no-match.mjs does. The jobs store starts with its demo seed jobs.
// 1. Select a job (the second row, so the choice is explicit): the detail shows it.
// 2. Search for text that matches no job: "No matching jobs" shows and no job detail shows.
// 3. Search for text that matches one other job only: the detail shows that job and its row is aria-selected.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-detail-follows-filter.mjs  (the base URL comes from _base.mjs)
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
const NONE_QUERY = 'zzqx-no-such-job-5813';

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
    if (!JobsTab) return { error: 'JobsTab is not exported' };
    if (useJobs.getState().jobs.length < 2) return { error: 'the jobs store has fewer than two seed jobs' };
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsd-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsd-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    return { ok: true };
  }, { urls }).catch((e) => ({ error: String(e) }));
  check('the real JobsTab is mounted with seeded jobs', mounted?.ok === true, mounted?.error ?? '');

  const root = p.locator('#jsd-jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detail = root.locator('aside[aria-label="Job details"]');
  const detailTitle = detail.locator('.js-d-title');
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const search = root.getByLabel('Search jobs');

  // 1. select a job (the second row)
  check('at least two job rows show', await until(async () => (await rows.count()) >= 2, 8000), `${await rows.count()} rows`);
  await rows.nth(1).click();
  check('the clicked row is aria-selected', await until(async () => (await rows.nth(1).getAttribute('aria-selected')) === 'true', 8000));
  const aTitle = (await rows.nth(1).locator('b').first().innerText()).trim();
  check('the detail shows the selected job', await until(async () => (await detail.count()) === 1 && (await detailTitle.innerText()).trim() === aTitle, 8000), aTitle);

  // pick a query that matches exactly one job, and not the selected one (same haystack as JobsTab's search)
  const pickRes = await p.evaluate(async (aTitle) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const jobs = useJobs.getState().jobs;
    const hay = (j) => (j.title + j.company + j.skills.join(' ')).toLowerCase();
    const hits = (q) => jobs.filter((j) => hay(j).includes(q.toLowerCase()));
    for (const j of jobs) {
      if (j.title === aTitle) continue;
      for (const q of [j.title, j.company, j.title + j.company]) {
        const m = hits(q);
        if (m.length === 1 && m[0].id === j.id) return { q, title: j.title };
      }
    }
    return { error: 'no seeded job has a unique search text' };
  }, aTitle).catch((e) => ({ error: String(e) }));
  check('a search text that matches one other job only is found', !!pickRes?.q, pickRes?.error ?? '');

  // 2. a search with no match: empty state, no detail
  await search.fill(NONE_QUERY);
  check('a search with no match hides every row', await until(async () => (await rows.count()) === 0, 8000), `${await rows.count()} rows`);
  check('"No matching jobs" shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));
  check('no job detail shows beside "No matching jobs"', await until(async () => (await detail.count()) === 0, 8000), `${await detail.count()} detail panels`);

  // 3. a search that matches another job only
  if (pickRes?.q) {
    await search.fill(pickRes.q);
    check('exactly one row shows for the other job', await until(async () => (await rows.count()) === 1, 8000), `${await rows.count()} rows`);
    check('the row is the other job', ((await rows.first().locator('b').first().innerText()).trim()) === pickRes.title);
    check('"No matching jobs" is gone', await until(async () => (await noMatch.count()) === 0, 8000));
    check('the detail shows the other job', await until(async () => (await detail.count()) === 1 && (await detailTitle.innerText()).trim() === pickRes.title, 8000),
      `${await detail.count()} panels, title "${(await detail.count()) ? (await detailTitle.innerText()).trim() : ''}" want "${pickRes.title}"`);
    check('the detail is not the hidden selected job', pickRes.title !== aTitle);
    check('the other job\'s row is aria-selected', await until(async () => (await rows.first().getAttribute('aria-selected')) === 'true', 8000));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
