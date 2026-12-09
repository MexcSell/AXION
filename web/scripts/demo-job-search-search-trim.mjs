// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the search box uses the trimmed query, so outer spaces don't
// hide matches and a spaces-only query filters nothing.
// Like demo-job-search-no-match.mjs, this mounts the real JobsTab (with the app's own React, router and stores) inside
// the signed-in page; the jobs store starts with its demo seed jobs (no simulation ticks run outside the full page).
// 1. Typing "react" lists the jobs with "react" in their title, company or a skill; "  react  " lists the same rows.
// 2. An empty search lists every job; "   " lists the same rows, and "No matching jobs" does not show.
// Rows are compared by their titles in display order, polling until the list settles (rows animate out).
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-search-trim.mjs  (the base URL comes from _base.mjs)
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
    // the rows the tab should list (same order as the tab sorts them)
    const order = (xs) => [...xs].sort((a, c) => (c.bidAt ?? c.foundAt) - (a.bidAt ?? a.foundAt)).map((j) => j.title);
    const all = order(jobs);
    const react = order(jobs.filter((j) => [j.title, j.company, ...j.skills].some((t) => t.toLowerCase().includes('react'))));
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsj-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsj-jobs', style: { flex: 1 } }, h(JobsTab)))));
    return { all, react };
  }, { urls }).catch((e) => ({ err: String(e) }));
  const ok = Array.isArray(mounted.all) && Array.isArray(mounted.react);
  check('the real JobsTab is mounted with seeded jobs', ok, mounted.err ?? `${mounted.all?.length} jobs, ${mounted.react?.length} match "react"`);
  check('some seeded jobs match "react"', ok && mounted.react.length > 0, ok ? `${mounted.react.length} of ${mounted.all.length}` : '');

  const root = p.locator('#jsj-jobs');
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const search = root.getByLabel('Search jobs');
  const titles = async () => rows.evaluateAll((els) => els.map((e) => e.querySelector('b')?.textContent ?? ''));
  const same = (a, c) => a.length === c.length && a.every((x, i) => x === c[i]);
  const listsExactly = async (want) => {
    let last = [];
    const okList = await until(async () => { last = await titles(); return same(last, want); }, 10000);
    return { okList, last };
  };

  if (ok) {
    // 1. "react" and "  react  " list the same rows
    await search.fill('react');
    let r = await listsExactly(mounted.react);
    check('"react" lists the jobs matching react', r.okList, `${r.last.length} rows, want ${mounted.react.length}`);
    await search.fill('');
    r = await listsExactly(mounted.all);
    check('an empty search lists every job', r.okList, `${r.last.length} rows, want ${mounted.all.length}`);
    await search.fill('  react  ');
    r = await listsExactly(mounted.react);
    check('"  react  " lists the same rows as "react"', r.okList, `${r.last.length} rows, want ${mounted.react.length}`);

    // 2. "   " lists the same rows as an empty search
    await search.fill('   ');
    r = await listsExactly(mounted.all);
    check('"   " lists the same rows as an empty search', r.okList, `${r.last.length} rows, want ${mounted.all.length}`);
    check('"No matching jobs" does not show for "   "', (await noMatch.count()) === 0);
    check('the search box keeps what was typed', (await search.inputValue()) === '   ');
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
