// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the Bid status filter has a "Skipped N" option, so skipped
// jobs can be listed on their own and un-skipped.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real JobsTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-no-match.mjs does. The jobs store starts with its demo seed jobs.
// 1. A "Skipped N" option exists and N is the number of skipped jobs in the store.
// 2. Select it: every listed row has the Skipped chip, and the row count is N.
// 3. Select Found, pick a Found job and click Skip: the Skipped count goes up by one.
// 4. Select Skipped again and "Bid now" every skipped job: the list empties and "No matching jobs" with Clear filters shows.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-skipped-filter.mjs  (the base URL comes from _base.mjs)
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
    const js = useJobs.getState().jobs;
    if (!js.some((j) => j.status === 'found')) return 'the jobs store has no Found seed job';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jss-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jss-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab is mounted with seeded jobs', mounted === 'ok', mounted);

  const storeCount = (status) => p.evaluate(async (status) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.filter((j) => j.status === status).length;
  }, status);

  const root = p.locator('#jss-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const skippedOpt = group.getByRole('radio', { name: /^Skipped \d+$/ });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detail = root.locator('aside[aria-label="Job details"]');
  const noMatch = root.getByText('No matching jobs', { exact: true });
  const optCount = async () => Number(/(\d+)$/.exec((await skippedOpt.innerText()).trim())?.[1] ?? NaN);

  // 1. the Skipped option and its count
  check('a "Skipped N" option exists', await until(async () => (await skippedOpt.count()) === 1, 8000));
  const n0 = await storeCount('skipped');
  check('the Skipped count matches the skipped jobs', (await optCount()) === n0, `option ${await optCount()}, store ${n0}`);

  // 2. select it: every row is Skipped
  await skippedOpt.click();
  check('the Skipped option is selected', await until(async () => (await skippedOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('the list shows exactly the skipped jobs', await until(async () => (await rows.count()) === n0, 8000), `${await rows.count()} rows, want ${n0}`);
  const chips = await rows.evaluateAll((els) => els.map((e) => e.querySelector(':scope > .chip')?.textContent?.trim() ?? ''));
  check('every listed row has the Skipped chip', chips.every((c) => c === 'Skipped'), JSON.stringify(chips));

  // 3. skip a Found job
  await foundOpt.click();
  check('Found jobs show', await until(async () => (await rows.count()) > 0, 8000), `${await rows.count()} rows`);
  await rows.first().click();
  const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
  check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 8000));
  await skipBtn.click();
  check('the Skipped count goes up by one', await until(async () => (await optCount()) === n0 + 1, 8000), `option ${await optCount()}, want ${n0 + 1}`);
  check('the store agrees', (await storeCount('skipped')) === n0 + 1);

  // 4. un-skip every skipped job from the Skipped filter: "No matching jobs" shows
  await skippedOpt.click();
  check('the newly skipped job is listed under Skipped', await until(async () => (await rows.count()) === n0 + 1, 8000), `${await rows.count()} rows`);
  for (let i = 0; i < n0 + 1; i++) {
    const bidNow = detail.getByRole('button', { name: 'Bid now', exact: true });
    if (!(await until(async () => (await bidNow.count()) === 1, 8000))) { check('a skipped job offers Bid now', false); break; }
    await bidNow.click();
    await until(async () => (await rows.count()) === n0 - i, 8000);
  }
  check('Skipped count is 0 after un-skipping', await until(async () => (await optCount()) === 0, 8000), `option ${await optCount()}`);
  check('no rows under Skipped', await until(async () => (await rows.count()) === 0, 8000), `${await rows.count()} rows`);
  check('"No matching jobs" shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));
  const clear = root.getByRole('button', { name: 'Clear filters', exact: true });
  check('a Clear filters button shows', (await clear.count()) === 1 && await clear.isVisible());
  await clear.click();
  check('Clear filters selects All again', await until(async () => (await group.getByRole('radio', { name: /^All \d+$/ }).getAttribute('aria-checked')) === 'true', 8000));
  check('rows return after Clear filters', await until(async () => (await rows.count()) > 0, 8000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
