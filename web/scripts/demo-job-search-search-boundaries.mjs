// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the search box matches inside one field (the title, the
// company or a single skill), never across their joined text.
// Like demo-job-search-no-match.mjs, this mounts the real JobsTab (with the app's own React, router and stores) inside
// the signed-in page; the jobs store starts with its demo seed jobs.
// 1. Pick a seeded job and build a query from its title's last word joined to its company's first word (e.g.
//    "checkoutblue"); no field of any job contains it. Typing it shows "No matching jobs" and no rows.
// 2. Type part of that job's company name: that job's row is listed.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-search-boundaries.mjs  (the base URL comes from _base.mjs)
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
    // a job whose "title last word + company first word" is in no single field of any job
    const fields = jobs.flatMap((j) => [j.title, j.company, ...j.skills]).map((t) => t.toLowerCase());
    let target = null;
    for (const j of jobs) {
      const last = j.title.trim().split(/\s+/).pop() ?? '';
      const first = j.company.trim().split(/\s+/)[0] ?? '';
      const query = (last + first).toLowerCase();
      if (!last || !first || !j.title.trim().endsWith(last) || !j.company.trim().startsWith(first)) continue;
      if (fields.some((t) => t.includes(query))) continue;
      const part = j.company.trim().length > 3 ? j.company.trim().slice(1, -1) : j.company.trim();
      target = { query, part, title: j.title, company: j.company };
      break;
    }
    if (!target) return { err: 'no seeded job gives a cross-field query' };
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsj-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsj-jobs', style: { flex: 1 } }, h(JobsTab)))));
    return { target };
  }, { urls }).catch((e) => ({ err: String(e) }));
  check('the real JobsTab is mounted with seeded jobs', !!mounted.target, mounted.err ?? JSON.stringify(mounted.target));
  const t = mounted.target;

  const root = p.locator('#jsj-jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const search = root.getByLabel('Search jobs');

  check('job rows show before searching', await until(async () => (await rows.count()) > 0, 8000), `${await rows.count()} rows`);

  // 1. a query that spans the end of the title and the start of the company matches nothing
  await search.fill(t.query);
  check(`the cross-field query "${t.query}" hides every row`, await until(async () => (await rows.count()) === 0, 8000), `${await rows.count()} rows`);
  check('"No matching jobs" shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));

  // 2. part of the company name lists that job's row
  await search.fill(t.part);
  const row = rows.filter({ has: p.locator('b', { hasText: t.title }) }).filter({ hasText: t.company });
  check(`part of the company name ("${t.part}") lists the job "${t.title}"`, await until(async () => (await row.count()) >= 1, 8000), `${await rows.count()} rows`);
  check('"No matching jobs" is gone', await until(async () => (await noMatch.count()) === 0, 8000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
