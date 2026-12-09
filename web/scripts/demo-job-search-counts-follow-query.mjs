// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the Bid status counts follow the search text as well as the
// site, so each button's count matches the rows it shows (no "Skipped 3" or "All 12" that opens fewer rows).
// Like demo-job-search-counts-follow-site.mjs, this mounts the real JobsTab (with the app's own React, router and stores)
// inside the signed-in page; the jobs store starts with its demo seed jobs.
// 1. Type a query (a seeded skill) that matches some but not all jobs.
// 2. "All N": N equals the rendered row count and the number of matching jobs.
// 3. Every status button: its count equals the rows shown after clicking it.
// 4. Clear the query: "All N" and every status count follow every job again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-counts-follow-query.mjs  (the base URL comes from _base.mjs)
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
    const jobs = useJobs.getState().jobs;
    if (!jobs.length) return { err: 'the jobs store has no seed jobs' };
    const matches = (j, q) => [j.title, j.company, ...j.skills].some((t) => t.toLowerCase().includes(q));
    // a query (a seeded skill) that matches some, but not all, jobs; prefer one whose matches span the most statuses
    const cands = [...new Set(jobs.flatMap((j) => j.skills.map((s) => s.toLowerCase())))]
      .map((q) => { const m = jobs.filter((j) => matches(j, q)); return { q, n: m.length, st: new Set(m.map((j) => j.status)).size }; })
      .filter((c) => c.n > 0 && c.n < jobs.length)
      .sort((a, c) => (c.st - a.st) || (c.n - a.n) || a.q.localeCompare(c.q));
    if (!cands.length) return { err: 'no seeded skill matches some but not all jobs' };
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jcq-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jcq-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    return { query: cands[0].q, total: jobs.length };
  }, { urls }).catch((e) => ({ err: String(e) }));
  check('the real JobsTab is mounted with a query to type', !mounted.err, mounted.err ?? `query "${mounted.query}"`);
  if (mounted.err) throw new Error(mounted.err);
  const { query } = mounted;

  // the jobs in the store now, optionally narrowed by the query (same rule as the tab: one field, trimmed, lower case)
  const storeJobs = (q) => p.evaluate(async (q) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs
      .filter((j) => !q || [j.title, j.company, ...j.skills].some((t) => t.toLowerCase().includes(q)))
      .map((j) => ({ status: j.status }));
  }, q);

  const root = p.locator('#jcq-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const radios = group.getByRole('radio');
  const allOpt = group.getByRole('radio', { name: /^All \d+$/ });
  const search = root.getByLabel('Search jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const numOf = async (loc) => Number(/(\d+)$/.exec((await loc.innerText()).trim())?.[1] ?? NaN);

  check('the Bid status buttons show', await until(async () => (await allOpt.count()) === 1, 8000));

  // 1. type a query that matches only some jobs
  await search.fill(query);
  check('the query is typed', await until(async () => (await search.inputValue()) === query, 8000), query);

  // 2. "All N" equals the matching jobs and the rendered rows
  const nMatch = (await storeJobs(query)).length;
  check('"All N" counts only the jobs matching the query', await until(async () => (await numOf(allOpt)) === nMatch, 8000), `All ${await numOf(allOpt)}, ${nMatch} match`);
  check('"All N" equals the row count', await until(async () => (await rows.count()) === (await numOf(allOpt)), 8000), `All ${await numOf(allOpt)}, ${await rows.count()} rows`);

  // 3. every status button: its count equals the rows shown after clicking it
  const n = await radios.count();
  check('there are status buttons besides All', n > 1, `${n} buttons`);
  for (let i = 0; i < n; i++) {
    const r = radios.nth(i);
    const label = (await r.innerText()).trim();
    await r.click();
    await until(async () => (await r.getAttribute('aria-checked')) === 'true', 8000);
    const ok = await until(async () => (await rows.count()) === (await numOf(r)), 8000);
    check(`"${label}" count equals the rows it shows`, ok, `count ${await numOf(r)}, ${await rows.count()} rows`);
  }

  // 4. clear the query: the full counts come back
  await allOpt.click();
  await until(async () => (await allOpt.getAttribute('aria-checked')) === 'true', 8000);
  await search.fill('');
  const all = await storeJobs('');
  check('"All N" counts every job once the query is cleared', await until(async () => (await numOf(allOpt)) === all.length && (await rows.count()) === all.length, 8000), `All ${await numOf(allOpt)}, ${await rows.count()} rows, store ${all.length}`);
  // the status counts (every status has a button) add up to every job again
  const sum = async () => { let s = 0; for (let i = 0; i < n; i++) { const r = radios.nth(i); if (!/^All \d+$/.test((await r.innerText()).trim())) s += await numOf(r); } return s; };
  check('the status counts add up to every job', await until(async () => (await sum()) === all.length, 8000), `sum ${await sum()}, ${all.length} jobs`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
