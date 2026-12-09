// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): skipping a job shows a "Skipped <title>" toast with an Undo
// action, and focus stays in the "Researched jobs" list (the Skip button unmounts when the Found filter hides the job).
// The Job Search page has no route in the app, so this script mounts the real JobsTab (and the real ToastStack) inside the
// signed-in page, the way demo-job-search-site-undo.mjs does. The jobs store starts with its demo seed jobs.
// 1. Select the Found filter, pick the first Found job and click Skip.
// 2. A toast "Skipped <title>" with an Undo button shows; the job leaves the list; the store has it as skipped;
//    document.activeElement is inside the "Researched jobs" listbox.
// 3. Click Undo: the job is back in the Found list and its status in the store is found.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-skip-undo.mjs  (the base URL comes from _base.mjs)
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
    if (!useJobs.getState().jobs.some((j) => j.status === 'found')) return 'the jobs store has no Found seed job';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsk-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsk-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)), h('div', { id: 'jsk-toasts' }, h(ToastStack)))));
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

  const root = p.locator('#jsk-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const listbox = root.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const rowsTitled = (title) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(title)}$`) }) });
  const detail = root.locator('aside[aria-label="Job details"]');

  // 1. Found filter, first job, Skip
  await foundOpt.click();
  check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
  const found0 = await foundJobs();
  check('Found rows show', await until(async () => (await rows.count()) === found0.length, 8000), `${await rows.count()} rows, want ${found0.length}`);
  await rows.first().click();
  const title = (await detail.locator('.js-d-title').textContent())?.trim() ?? '';
  const job = found0.find((j) => j.title === title);
  check('the selected job is a Found job', !!job, title);
  const sameTitle = found0.filter((j) => j.title === title).length;
  const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
  check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 8000));
  await skipBtn.click();

  // 2. toast with Undo, job gone, focus in the list
  const t = p.locator('#jsk-toasts .toast', { hasText: `Skipped ${title}` });
  check(`a toast "Skipped ${title}" shows`, await until(async () => (await t.count()) === 1 && await t.isVisible(), 4000));
  const undo = t.getByRole('button', { name: 'Undo', exact: true });
  check('the toast has an Undo button', (await undo.count()) === 1);
  if (job) check('the store has the job as skipped', (await statusOf(job.id)) === 'skipped');
  check('the job leaves the Found list', await until(async () => (await rows.count()) === found0.length - 1 && (await rowsTitled(title).count()) === sameTitle - 1, 8000),
    `${await rows.count()} rows, want ${found0.length - 1}`);
  const focusIn = await p.evaluate(() => !!document.activeElement?.closest('[role=listbox][aria-label="Researched jobs"]'));
  const focusDesc = await p.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}.${a.className}` : 'none'; });
  check('focus is inside the "Researched jobs" listbox', focusIn, focusDesc);

  // 3. Undo
  await undo.click();
  if (job) check('the store has the job as found again', await until(async () => (await statusOf(job.id)) === 'found', 8000), String(await statusOf(job.id)));
  check('the job is back in the Found list', await until(async () => (await rows.count()) === found0.length && (await rowsTitled(title).count()) === sameTitle, 8000),
    `${await rows.count()} rows, want ${found0.length}`);
  const chip = await rowsTitled(title).first().evaluate((e) => e.querySelector(':scope > .chip')?.textContent?.trim() ?? '').catch(() => '');
  check('its row shows the Found chip', chip === 'Found', chip);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
