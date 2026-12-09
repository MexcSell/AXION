// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the Undo on a "Skipped <title>" toast restores Found only while
// the job is still skipped. Bid now is offered on skipped jobs, so a stale Undo must not turn a later bid back into Found.
// The Job Search page has no route in the app, so this script mounts the real JobsTab (and the real ToastStack) inside the
// signed-in page, the way demo-job-search-skip-undo.mjs does. The jobs store starts with its demo seed jobs.
// 1. Under the All filter, select a Found job, click Skip, then click Bid now on it, then click the Skipped toast's Undo:
//    the store still has the job as bid and its chips (detail and row) still read "Bid sent".
// 2. Control: select another Found job, click Skip, then the toast's Undo: the job is Found again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-skip-undo-after-bid.mjs  (the base URL comes from _base.mjs)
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
    if (useJobs.getState().jobs.filter((j) => j.status === 'found').length < 2) return 'the jobs store has fewer than two Found seed jobs';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsb-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsb-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)), h('div', { id: 'jsb-toasts' }, h(ToastStack)))));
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

  const root = p.locator('#jsb-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const allOpt = group.getByRole('radio', { name: /^All \d+$/ });
  const listbox = root.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const selRow = listbox.locator('.js-job-row[aria-selected="true"]');
  const detail = root.locator('aside[aria-label="Job details"]');
  const detailChip = async () => (await detail.locator('.chip').first().textContent().catch(() => ''))?.trim() ?? '';
  const rowChip = async () => selRow.first().evaluate((e) => e.querySelector(':scope > .chip')?.textContent?.trim() ?? '').catch(() => '');

  /** select the n-th Found job (via the Found filter), then return to All so the job stays listed after Skip */
  const pickFound = async (n) => {
    await foundOpt.click();
    check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
    const found = await foundJobs();
    check('Found rows show', await until(async () => (await rows.count()) === found.length, 8000), `${await rows.count()} rows, want ${found.length}`);
    await rows.nth(n).click();
    await until(async () => (await rows.nth(n).getAttribute('aria-selected')) === 'true', 4000);
    const title = (await detail.locator('.js-d-title').textContent())?.trim() ?? '';
    const job = found.find((j) => j.title === title);
    check(`the selected job "${title}" is a Found job`, !!job);
    await allOpt.click();
    check('the All option is selected', await until(async () => (await allOpt.getAttribute('aria-checked')) === 'true', 8000));
    check('the same job stays selected under All', await until(async () => ((await detail.locator('.js-d-title').textContent())?.trim() ?? '') === title, 4000));
    return { job, title };
  };
  const skipAndToast = async (title) => {
    const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
    check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 8000));
    await skipBtn.click();
    const t = p.locator('#jsb-toasts .toast', { hasText: `Skipped ${title}` });
    check(`a toast "Skipped ${title}" shows`, await until(async () => (await t.count()) >= 1 && await t.first().isVisible(), 4000));
    const undo = t.first().getByRole('button', { name: 'Undo', exact: true });
    check('the toast has an Undo button', (await undo.count()) === 1);
    return undo;
  };

  // 1. Skip, Bid now, then the stale Undo
  const a = await pickFound(0);
  const undoA = await skipAndToast(a.title);
  if (a.job) check('the store has the job as skipped', await until(async () => (await statusOf(a.job.id)) === 'skipped', 4000));
  check('the detail chip reads Skipped', await until(async () => (await detailChip()) === 'Skipped', 4000), await detailChip());
  const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
  check('the skipped job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
  await bidBtn.click();
  if (a.job) check('the store has the job as bid', await until(async () => (await statusOf(a.job.id)) === 'bid', 4000), String(a.job && await statusOf(a.job.id)));
  check('the detail chip reads Bid sent', await until(async () => (await detailChip()) === 'Bid sent', 4000), await detailChip());
  check('the Skipped toast\'s Undo is still there', await until(async () => (await undoA.count()) === 1 && await undoA.isVisible(), 4000));
  await undoA.click();
  await p.waitForTimeout(600);
  if (a.job) check('after Undo the store still has the job as bid', (await statusOf(a.job.id)) === 'bid', String(a.job && await statusOf(a.job.id)));
  check('after Undo the detail chip still reads Bid sent', (await detailChip()) === 'Bid sent', await detailChip());
  check('after Undo the row chip still reads Bid sent', (await rowChip()) === 'Bid sent', await rowChip());
  const changed = p.locator('#jsb-toasts .toast', { hasText: `${a.title} has changed` });
  check('a toast says the job has changed', await until(async () => (await changed.count()) >= 1, 4000));

  // 2. Control: Skip then Undo restores Found
  const c = await pickFound(0);
  check('the control job is a different job', !!c.job && !!a.job && c.job.id !== a.job.id);
  const undoC = await skipAndToast(c.title);
  if (c.job) check('the store has the control job as skipped', await until(async () => (await statusOf(c.job.id)) === 'skipped', 4000));
  await undoC.click();
  if (c.job) check('the store has the control job as found again', await until(async () => (await statusOf(c.job.id)) === 'found', 8000), String(c.job && await statusOf(c.job.id)));
  check('the control detail chip reads Found', await until(async () => (await detailChip()) === 'Found', 4000), await detailChip());
  check('the control row chip reads Found', await until(async () => (await rowChip()) === 'Found', 4000), await rowChip());

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
