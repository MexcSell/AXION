// Job Search › Jobs (web/src/pages/plugins/JobSearch.tsx): the Undo on a "Skipped <title>" toast restores Found only while
// the job is still skipped. If the job's site was removed in the meantime (its jobs go with it), Undo says
// "<title> was removed with its site", does not say "no longer skipped", and does not bring the job back.
// The Job Search page has no route in the app, so this script mounts the real JobsTab, the real SitesPane (Investigate's
// site list) and the real ToastStack inside the signed-in page, the way demo-job-search-skip-undo-after-bid.mjs and
// demo-job-search-site-undo.mjs do. The jobs store starts with its demo seed jobs.
// 1. Under the All filter, select a Found job and click Skip: a "Skipped <title>" toast with Undo shows.
// 2. In the site list, hover the job's site and click "Remove <domain>": the site and the job are gone.
// 3. Click the Skipped toast's Undo: a toast "<title> was removed with its site" shows, no toast says "no longer skipped",
//    and the job is not back (store and list).
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-skip-undo-site-removed.mjs  (the base URL comes from _base.mjs)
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
    const { JobsTab, SitesPane } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!JobsTab) return 'JobsTab is not exported';
    if (!SitesPane) return 'SitesPane is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    if (useJobs.getState().jobs.filter((j) => j.status === 'found').length < 1) return 'the jobs store has no Found seed job';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-sites', style: { width: 320, flex: 'none' } }, h(SitesPane, { onSel: () => {} })),
      h('div', { id: 'jsr-jobs', style: { flex: 1, display: 'flex', minWidth: 0 } }, h(JobsTab)),
      h('div', { id: 'jsr-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab, SitesPane and ToastStack are mounted', mounted === 'ok', mounted);

  const jobOf = (id) => p.evaluate(async (id) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    const j = s.jobs.find((x) => x.id === id);
    return j ? { status: j.status, siteId: j.siteId } : null;
  }, id);
  const foundJobs = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return s.jobs.filter((j) => j.status === 'found').map((j) => ({ id: j.id, title: j.title, siteId: j.siteId, domain: s.sites.find((x) => x.id === j.siteId)?.domain ?? null }));
  });

  const root = p.locator('#jsr-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const allOpt = group.getByRole('radio', { name: /^All \d+$/ });
  const listbox = root.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const detail = root.locator('aside[aria-label="Job details"]');
  const siteRows = p.locator('#jsr-sites .js-site');
  const siteRow = (domain) => siteRows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const toasts = p.locator('#jsr-toasts .toast');

  // 1. select the first Found job (via the Found filter), return to All, then Skip it
  await foundOpt.click();
  check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
  const found = await foundJobs();
  check('Found rows show', await until(async () => (await rows.count()) === found.length, 8000), `${await rows.count()} rows, want ${found.length}`);
  await rows.nth(0).click();
  await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000);
  const title = (await detail.locator('.js-d-title').textContent())?.trim() ?? '';
  const job = found.find((j) => j.title === title);
  check(`the selected job "${title}" is a Found job with a listed site`, !!job && !!job.domain, JSON.stringify(job ?? null));
  await allOpt.click();
  check('the All option is selected', await until(async () => (await allOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('the same job stays selected under All', await until(async () => ((await detail.locator('.js-d-title').textContent())?.trim() ?? '') === title, 4000));
  check('the job\'s site is listed', !!job?.domain && await until(async () => (await siteRow(job.domain).count()) === 1, 8000));

  const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
  check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 8000));
  await skipBtn.click();
  const skipped = toasts.filter({ hasText: `Skipped ${title}` });
  check(`a toast "Skipped ${title}" shows`, await until(async () => (await skipped.count()) >= 1 && await skipped.first().isVisible(), 3000));
  const undo = skipped.first().getByRole('button', { name: 'Undo', exact: true });
  check('the toast has an Undo button', (await undo.count()) === 1);

  // 2. remove the job's site from the site list (the toast lives about 5 s: no slow checks before Undo)
  if (job?.domain) {
    await siteRow(job.domain).hover();
    await siteRow(job.domain).getByRole('button', { name: `Remove ${job.domain}`, exact: true }).click();
    check(`${job.domain} is no longer listed`, await until(async () => (await siteRow(job.domain).count()) === 0, 2000));
  }
  check('the store no longer holds the job', !!job && (await jobOf(job.id)) === null);

  // 3. the stale Undo
  check('the Skipped toast\'s Undo is still there', await until(async () => (await undo.count()) === 1, 1000));
  await undo.click();
  const gone = toasts.filter({ hasText: `${title} was removed with its site` });
  check(`a toast says "${title} was removed with its site"`, await until(async () => (await gone.count()) >= 1, 4000));
  const all = await toasts.allTextContents();
  check('no toast says "no longer skipped"', !all.some((t) => /no longer skipped/i.test(t)), JSON.stringify(all));
  check('no toast says the job has changed', !all.some((t) => t.includes(`${title} has changed`)), JSON.stringify(all));
  await p.waitForTimeout(600);
  if (job) check('after Undo the store still does not hold the job', (await jobOf(job.id)) === null, JSON.stringify(await jobOf(job.id)));
  if (job) check('after Undo the site is still removed', (await siteRow(job.domain).count()) === 0);
  const titles = (await rows.allTextContents()).join(' | ');
  const sameTitle = (await p.evaluate(async (t) => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().jobs.filter((j) => j.title === t).length; }, title));
  if (sameTitle === 0) check('after Undo the job is not listed', !titles.includes(title), titles.slice(0, 200));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
