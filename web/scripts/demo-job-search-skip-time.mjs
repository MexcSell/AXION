// Job Search › Jobs (web/src/store/jobs.ts, web/src/pages/plugins/JobSearch.tsx): skipping a job records when it was
// skipped (decidedAt), so the detail timeline's "Skipped — no bid will be sent" step is marked done (li.on) with a relative
// time instead of "—". Going back to Found (Undo) or to Bid sent (Bid now) clears it, so a stale skip time never marks
// "No bid sent yet" or "Waiting for the client" done. The Job Search page has no route in the app, so this script mounts
// the real JobsTab (and the real ToastStack) inside the signed-in page, the way demo-job-search-timeline-no-bid.mjs does.
// 0. A seeded skipped job: its Skipped step is done with a time.
// 1. Select a Found job, click Skip: the Skipped step is li.on with a relative time, not "—".
// 2. Click the toast's Undo: back to Found, the last step ("No bid sent yet") is not done and reads "—".
// 3. Skip the same job again, then Bid now: the last step "Waiting for the client" is not done.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-skip-time.mjs  (the base URL comes from _base.mjs)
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
    host.id = 'jst-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jst-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)), h('div', { id: 'jst-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab and ToastStack are mounted', mounted === 'ok', mounted);

  const statusOf = (id) => p.evaluate(async (id) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.find((j) => j.id === id)?.status ?? null;
  }, id);
  const jobsWith = (status) => p.evaluate(async (status) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().jobs.filter((j) => j.status === status).map((j) => ({ id: j.id, title: j.title }));
  }, status);

  const root = p.locator('#jst-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const skippedOpt = group.getByRole('radio', { name: /^Skipped \d+$/ });
  const allOpt = group.getByRole('radio', { name: /^All \d+$/ });
  const listbox = root.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const detail = root.locator('aside[aria-label="Job details"]');
  const steps = detail.locator('ol.js-tl > li');
  /** the timeline's last step: its label, whether it is done (li.on) and its time text */
  const last = async () => steps.last().evaluate((li) => ({
    label: li.querySelector('.grow')?.textContent?.trim() ?? '',
    on: li.classList.contains('on'),
    time: li.querySelector('.tnum')?.textContent?.trim() ?? '',
  })).catch(() => ({ label: '', on: false, time: '' }));
  const isAgo = (t) => t === 'just now' || /\bago$/.test(t);
  const title = async () => (await detail.locator('.js-d-title').textContent().catch(() => ''))?.trim() ?? '';

  // 0. a seeded skipped job already has its skip time
  const seededSkipped = await jobsWith('skipped');
  check('the seed has a skipped job', seededSkipped.length >= 1, String(seededSkipped.length));
  await skippedOpt.click();
  check('the Skipped option is selected', await until(async () => (await skippedOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('Skipped rows show', await until(async () => (await rows.count()) === seededSkipped.length && seededSkipped.length > 0, 8000), `${await rows.count()} rows`);
  await rows.nth(0).click();
  check('the seeded skipped job\'s last step is Skipped, done, with a relative time',
    await until(async () => { const l = await last(); return l.label.startsWith('Skipped') && l.on && isAgo(l.time); }, 4000), JSON.stringify(await last()));

  // 1. Skip a Found job: the Skipped step is done with a relative time
  await foundOpt.click();
  check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
  const found = await jobsWith('found');
  check('Found rows show', await until(async () => (await rows.count()) === found.length, 8000), `${await rows.count()} rows, want ${found.length}`);
  await rows.nth(0).click();
  await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000);
  const t = await title();
  const job = found.find((j) => j.title === t);
  check(`the selected job "${t}" is a Found job`, !!job);
  // under All the job stays listed (and selected) after Skip
  await allOpt.click();
  check('the All option is selected', await until(async () => (await allOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('the same job stays selected under All', await until(async () => (await title()) === t, 4000));
  check('before Skip the last step is not done', await until(async () => { const l = await last(); return l.label === 'No bid sent yet' && !l.on && l.time === '—'; }, 4000), JSON.stringify(await last()));

  const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
  check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 8000));
  await skipBtn.click();
  if (job) check('the store has the job as skipped', await until(async () => (await statusOf(job.id)) === 'skipped', 4000), String(job && await statusOf(job.id)));
  check('after Skip the Skipped step is done (li.on) with a relative time, not "—"',
    await until(async () => { const l = await last(); return l.label === 'Skipped — no bid will be sent' && l.on && isAgo(l.time); }, 4000), JSON.stringify(await last()));

  // 2. Undo: back to Found, the step is not done
  const toast = p.locator('#jst-toasts .toast', { hasText: `Skipped ${t}` });
  check(`a toast "Skipped ${t}" shows`, await until(async () => (await toast.count()) >= 1 && await toast.first().isVisible(), 4000));
  const undo = toast.first().getByRole('button', { name: 'Undo', exact: true });
  check('the toast has an Undo button', (await undo.count()) === 1);
  await undo.click();
  if (job) check('after Undo the store has the job as found', await until(async () => (await statusOf(job.id)) === 'found', 8000), String(job && await statusOf(job.id)));
  check('after Undo the last step is "No bid sent yet", not done, with "—"',
    await until(async () => { const l = await last(); return l.label === 'No bid sent yet' && !l.on && l.time === '—'; }, 4000), JSON.stringify(await last()));
  check('after Undo no timeline step reads Skipped', !((await detail.locator('ol.js-tl').textContent()) ?? '').includes('Skipped'));

  // 3. Skip again, then Bid now: "Waiting for the client" is not done
  check('the job offers Skip again', await until(async () => (await skipBtn.count()) === 1, 8000));
  await skipBtn.click();
  check('after the second Skip the Skipped step is done', await until(async () => { const l = await last(); return l.label.startsWith('Skipped') && l.on; }, 4000), JSON.stringify(await last()));
  const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
  check('the skipped job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
  await bidBtn.click();
  if (job) check('the store has the job as bid', await until(async () => (await statusOf(job.id)) === 'bid', 4000), String(job && await statusOf(job.id)));
  check('after Bid now the last step is "Waiting for the client" and not done, with "—"',
    await until(async () => { const l = await last(); return l.label === 'Waiting for the client' && !l.on && l.time === '—'; }, 4000), JSON.stringify(await last()));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
