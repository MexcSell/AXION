// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the job detail's timeline ends with a step that follows the
// job's status. A job with no bid out (Found, Drafting, Skipped) must not read "Waiting for the client"; only a sent bid
// with no answer does. The Job Search page has no route in the app, so this script mounts the real JobsTab (and the real
// ToastStack) inside the signed-in page, the way demo-job-search-skip-undo-after-bid.mjs does.
// 1. Select a Found job: the detail does not contain "Waiting for the client" and the timeline reads "No bid sent yet".
// 2. Click Skip: the timeline shows "Skipped" and still no "Waiting for the client".
// 3. Click Bid now: the timeline shows "Waiting for the client".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-timeline-no-bid.mjs  (the base URL comes from _base.mjs)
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
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!JobsTab) return 'JobsTab is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    if (useJobs.getState().jobs.filter((j) => j.status === 'found').length < 1) return 'the jobs store has no Found seed job';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jtl-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jtl-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)), h('div', { id: 'jtl-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab and ToastStack are mounted', mounted === 'ok', mounted);

  const statusOf = (id) => p.evaluate(async (id) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.find((j) => j.id === id)?.status ?? null;
  }, id);
  const foundJobs = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.filter((j) => j.status === 'found').map((j) => ({ id: j.id, title: j.title }));
  });

  const root = p.locator('#jtl-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const allOpt = group.getByRole('radio', { name: /^All \d+$/ });
  const listbox = root.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const detail = root.locator('aside[aria-label="Job details"]');
  const timeline = detail.locator('ol.js-tl');
  const detailText = async () => (await detail.textContent().catch(() => '')) ?? '';
  const tlText = async () => (await timeline.textContent().catch(() => '')) ?? '';

  // 1. a Found job: no "Waiting for the client"
  await foundOpt.click();
  check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
  const found = await foundJobs();
  check('Found rows show', await until(async () => (await rows.count()) === found.length, 8000), `${await rows.count()} rows, want ${found.length}`);
  await rows.nth(0).click();
  await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000);
  const title = (await detail.locator('.js-d-title').textContent())?.trim() ?? '';
  const job = found.find((j) => j.title === title);
  check(`the selected job "${title}" is a Found job`, !!job);
  // under All the job stays listed (and selected) after Skip
  await allOpt.click();
  check('the All option is selected', await until(async () => (await allOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('the same job stays selected under All', await until(async () => ((await detail.locator('.js-d-title').textContent())?.trim() ?? '') === title, 4000));
  check('the timeline shows', await until(async () => (await timeline.count()) === 1, 4000));
  check('the Found job detail does not contain "Waiting for the client"', !(await detailText()).includes('Waiting for the client'), await tlText());
  check('the Found job timeline reads "No bid sent yet"', (await tlText()).includes('No bid sent yet'), await tlText());

  // 2. Skip: the timeline shows Skipped
  const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
  check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 8000));
  await skipBtn.click();
  if (job) check('the store has the job as skipped', await until(async () => (await statusOf(job.id)) === 'skipped', 4000), String(job && await statusOf(job.id)));
  check('the timeline shows "Skipped"', await until(async () => (await tlText()).includes('Skipped'), 4000), await tlText());
  check('the skipped job detail does not contain "Waiting for the client"', !(await detailText()).includes('Waiting for the client'), await tlText());

  // 3. Bid now: the timeline shows "Waiting for the client"
  const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
  check('the skipped job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
  await bidBtn.click();
  if (job) check('the store has the job as bid', await until(async () => (await statusOf(job.id)) === 'bid', 4000), String(job && await statusOf(job.id)));
  check('the timeline shows "Waiting for the client"', await until(async () => (await tlText()).includes('Waiting for the client'), 4000), await tlText());
  check('the timeline no longer shows "Skipped"', !(await tlText()).includes('Skipped'), await tlText());

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
