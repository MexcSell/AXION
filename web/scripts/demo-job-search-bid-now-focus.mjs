// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): Bid now handles selection and focus like Skip does.
// The Bid now button unmounts once the job is bid; under a filter that hides sent bids (Found, Skipped, Drafting) the row
// leaves the list too. The Job Search page has no route in the app, so this script mounts the real JobsTab inside a
// MemoryRouter (with a probe that reads the router location) in the signed-in page, the way demo-job-search-job-url.mjs does.
// 1. Mount at ?status=found, click a middle row (one with a next row): ?job= is its id.
// 2. Click Bid now: ?job= is the next row's id, that row has aria-selected=true and document.activeElement is that row.
// 3. Mount at / (All), click a Found job's row, click Bid now: ?job= is still that job, and focus is on that job's row.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-bid-now-focus.mjs  (the base URL comes from _base.mjs)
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
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!JobsTab) return 'JobsTab is not exported';
    const h = pick(R, 'createElement');
    const useLocation = pick(RR, 'useLocation');
    const Probe = () => { const l = useLocation(); window.__jsbfLoc = l.pathname + l.search; return null; };
    const host = document.createElement('div');
    host.id = 'jsbf-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jsbfShow = (entry) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { key: entry, initialEntries: [entry] },
      h(Probe), h('div', { id: 'jsbf-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    window.__jsbfShow('/?status=found');
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab is mounted', mounted === 'ok', mounted);

  const jobParam = () => p.evaluate(() => new URLSearchParams((window.__jsbfLoc ?? '').split('?')[1] ?? '').get('job'));
  // the list order JobsTab uses: newest bid (else found) first, in store order on ties
  const ordered = (filter) => p.evaluate(async (filter) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.filter((j) => filter === 'all' || j.status === filter)
      .sort((a, b) => (b.bidAt ?? b.foundAt) - (a.bidAt ?? a.foundAt)).map((j) => ({ id: j.id, title: j.title, status: j.status }));
  }, filter);
  const statusOf = (id) => p.evaluate(async (id) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.find((j) => j.id === id)?.status ?? null;
  }, id);
  const isActive = (loc) => loc.evaluate((e) => e === document.activeElement).catch(() => false);
  const activeDesc = () => p.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}.${a.className} "${(a.textContent ?? '').slice(0, 60)}"` : 'none'; });

  const root = p.locator('#jsbf-jobs');
  const listbox = root.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const rowTitle = async (i) => ((await rows.nth(i).locator('b').first().textContent().catch(() => '')) ?? '').trim();
  const detail = root.locator('aside[aria-label="Job details"]');
  const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });

  // 1. ?status=found: click a middle row
  const found = await ordered('found');
  check('the seed has at least three Found jobs', found.length >= 3, String(found.length));
  check('the Found rows show', await until(async () => (await rows.count()) === found.length, 8000), `${await rows.count()} rows, want ${found.length}`);
  const titles = [];
  for (let k = 0; k < found.length; k++) titles.push(await rowTitle(k));
  check('the rows are in the expected order', titles.join('|') === found.map((j) => j.title).join('|'), titles.join('|'));
  const i = Math.floor((found.length - 1) / 2);
  const mid = found[i], next = found[i + 1];
  if (mid && next) {
    await rows.nth(i).click();
    check('?job= is the clicked middle job', await until(async () => (await jobParam()) === mid.id, 4000), String(await jobParam()));
    check('the detail shows the middle job', await until(async () => ((await detail.locator('.js-d-title').textContent()) ?? '').trim() === mid.title, 4000));
    check('the middle Found job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
    await bidBtn.click();

    // 2. the next row is selected and focused
    check('the store has the job as bid', await until(async () => (await statusOf(mid.id)) === 'bid', 4000), String(await statusOf(mid.id)));
    check('?job= is the next row\'s id', await until(async () => (await jobParam()) === next.id, 4000), `${await jobParam()}, want ${next.id}`);
    check('the bid job leaves the Found list', await until(async () => (await rows.count()) === found.length - 1, 8000), `${await rows.count()} rows`);
    const nextRow = rows.nth(i);
    check('the row in its place is the next job', (await rowTitle(i)) === next.title, await rowTitle(i));
    check('the next row has aria-selected=true', await until(async () => (await nextRow.getAttribute('aria-selected')) === 'true', 4000));
    check('document.activeElement is the next row', await until(() => isActive(nextRow), 4000), await activeDesc());
    check('the detail shows the next job', await until(async () => ((await detail.locator('.js-d-title').textContent()) ?? '').trim() === next.title, 4000));
  }

  // 3. All: Bid now keeps focus on the same job's row
  await p.evaluate(() => window.__jsbfShow('/'));
  const all = await ordered('all');
  check('All rows show', await until(async () => (await rows.count()) === all.length, 8000), `${await rows.count()} rows, want ${all.length}`);
  const fi = all.findIndex((j) => j.status === 'found');
  const job = all[fi];
  check('All lists a Found job', !!job);
  if (job) {
    await rows.nth(fi).click();
    check('?job= is the clicked Found job', await until(async () => (await jobParam()) === job.id, 4000), String(await jobParam()));
    check('the Found job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
    await bidBtn.click();
    check('the store has the job as bid', await until(async () => (await statusOf(job.id)) === 'bid', 4000), String(await statusOf(job.id)));
    // a fresh bid sorts first, so find the row by position in the new order
    const after = await ordered('all');
    const ai = after.findIndex((j) => j.id === job.id);
    const row = rows.nth(ai);
    check('the job\'s row is at its new place', await until(async () => (await rowTitle(ai)) === job.title, 4000), await rowTitle(ai));
    check('?job= stays the same job', (await jobParam()) === job.id, String(await jobParam()));
    check('the job\'s row has aria-selected=true', await until(async () => (await row.getAttribute('aria-selected')) === 'true', 4000));
    check('document.activeElement is the same job\'s row', await until(() => isActive(row), 4000), await activeDesc());
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
