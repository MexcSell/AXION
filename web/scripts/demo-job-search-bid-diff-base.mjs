// Job Search (web/src/pages/plugins/JobSearch.tsx): a bid's profile diff ('−' line) shows the headline the bid was
// tailored from (jobs.ts tailor() records it as tailored.from), not the profile saved after it.
// The Job Search page has no route in the app, so this script mounts the real JobsTab (the Jobs view) and then the real
// ProfileTab inside the signed-in page, the way demo-job-search-bid-now-step.mjs and demo-job-search-profile-save-trim.mjs do.
// 1. Jobs: select a Found job and click Bid now; in Bid sent it is the first row, and its '−' line shows the old headline.
// 2. Profile: save a new headline.
// 3. Jobs (Bid sent): reopen that job: the '−' line still shows the old headline.
// 4. Jobs: Bid now on another Found job: its '−' line shows the new headline; the first job still shows the old one.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-bid-diff-base.mjs  (the base URL comes from _base.mjs)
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
    const { JobsTab, ProfileTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!JobsTab || !ProfileTab) return 'JobsTab or ProfileTab is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    if (useJobs.getState().jobs.filter((j) => j.status === 'found').length < 2) return 'the jobs store has fewer than two Found seed jobs';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsd-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jsdShow = (view) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      view === 'jobs' ? h('div', { id: 'jsd-jobs', key: 'jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab))
        : h('div', { id: 'jsd-profile', key: 'profile', style: { flex: 1 } }, h(ProfileTab)),
      h('div', { id: 'jsd-toasts' }, h(ToastStack)))));
    window.__jsdShow('jobs');
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab and ProfileTab are mounted', mounted === 'ok', mounted);

  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { headline: s.profile.headline, jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId, title: j.title, status: j.status, tailored: j.tailored ?? null })) };
  });

  const jobsRoot = p.locator('#jsd-jobs');
  const group = jobsRoot.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const sentOpt = group.getByRole('radio', { name: /^Bid sent \d+$/ });
  const rows = jobsRoot.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detail = jobsRoot.locator('aside[aria-label="Job details"]');
  const detailTitle = async () => ((await detail.locator('.js-d-title').textContent().catch(() => '')) ?? '').trim();
  const delLine = async () => ((await detail.locator('.js-diff .del').textContent().catch(() => '')) ?? '').trim();
  const addLine = async () => ((await detail.locator('.js-diff .add').textContent().catch(() => '')) ?? '').trim();

  // Bid now on the first Found row; returns the store's job that became bid (or null)
  const bidOnFirstFound = async (label) => {
    const before = await state();
    const foundIds = new Set(before.jobs.filter((j) => j.status === 'found').map((j) => j.id));
    await foundOpt.click();
    check(`${label}: the Found option is selected`, await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
    check(`${label}: Found rows show`, await until(async () => (await rows.count()) === foundIds.size, 8000), `${await rows.count()} rows, want ${foundIds.size}`);
    await rows.nth(0).click();
    check(`${label}: the first Found row is selected`, await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000));
    const rowTitle = ((await rows.nth(0).locator('b').first().textContent()) ?? '').trim();
    check(`${label}: the detail shows the selected Found job`, await until(async () => (await detailTitle()) === rowTitle, 6000), `${await detailTitle()} vs ${rowTitle}`);
    const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
    check(`${label}: the Found job offers Bid now`, await until(async () => (await bidBtn.count()) === 1, 4000));
    await bidBtn.click();
    let job = null;
    check(`${label}: the store has the job as bid`, await until(async () => {
      job = (await state()).jobs.find((j) => foundIds.has(j.id) && j.status === 'bid') ?? null;
      return !!job;
    }, 4000));
    if (job) check(`${label}: the bid job is the selected one`, job.title === rowTitle, `${job.title} vs ${rowTitle}`);
    return job;
  };
  // open the Bid sent list and select the row at index i (newest bid first)
  const openSent = async (label, i, job) => {
    await sentOpt.click();
    check(`${label}: the Bid sent option is selected`, await until(async () => (await sentOpt.getAttribute('aria-checked')) === 'true', 8000));
    check(`${label}: row ${i + 1} of Bid sent is the job`, await until(async () => ((await rows.nth(i).locator('b').first().textContent()) ?? '').trim() === job.title, 8000));
    await rows.nth(i).click();
    check(`${label}: the detail shows the job`, await until(async () => (await rows.nth(i).getAttribute('aria-selected')) === 'true' && (await detailTitle()) === job.title, 6000), await detailTitle());
  };

  const oldHeadline = (await state()).headline;
  check('the profile has a headline', !!oldHeadline);

  // 1. bid on a Found job with the current (old) headline
  const first = await bidOnFirstFound('first bid');
  if (first) {
    check('the first bid recorded the headline it was tailored from', first.tailored?.from === oldHeadline, JSON.stringify(first.tailored?.from));
    await openSent('first bid', 0, first);
    check('the first bid\'s − line shows the old headline', await until(async () => (await delLine()) === `− ${oldHeadline}`, 4000), await delLine());
  }

  // 2. Profile: save a new headline
  await p.evaluate(() => window.__jsdShow('profile'));
  const profRoot = p.locator('#jsd-profile');
  const input = profRoot.getByRole('textbox', { name: 'Headline', exact: true });
  const save = profRoot.getByRole('button', { name: 'Save profile', exact: true });
  check('the Headline input shows', await until(async () => (await input.count()) === 1 && await input.isVisible(), 8000));
  const newHeadline = `Staff TypeScript engineer ${Date.now().toString(36)}`;
  await input.fill(newHeadline);
  check('Save profile is enabled after typing', await until(async () => await save.isEnabled(), 4000));
  await save.click();
  check('the store holds the new headline', await until(async () => (await state()).headline === newHeadline, 4000), (await state()).headline);

  // 3. Jobs: reopen the first bid: the − line still shows the old headline
  await p.evaluate(() => window.__jsdShow('jobs'));
  check('the Jobs view shows again', await until(async () => (await group.count()) === 1, 8000));
  if (first) {
    await openSent('after the save', 0, first);
    check('after the save, the first bid\'s − line still shows the old headline', await until(async () => (await delLine()) === `− ${oldHeadline}`, 4000), await delLine());
    check('after the save, the first bid\'s + line is unchanged', (await addLine()) === `+ ${first.tailored?.headline}`, await addLine());
  }

  // 4. a bid sent after the save is tailored from the new headline
  const second = await bidOnFirstFound('second bid');
  if (second) {
    check('the second bid is a different job', second.id !== first?.id);
    check('the second bid recorded the new headline', second.tailored?.from === newHeadline, JSON.stringify(second.tailored?.from));
    await openSent('second bid', 0, second);
    check('the second bid\'s − line shows the new headline', await until(async () => (await delLine()) === `− ${newHeadline}`, 4000), await delLine());
    check('the second bid\'s + line starts from the new headline', (await addLine()).startsWith(`+ ${newHeadline} · `), await addLine());
    if (first) {
      await openSent('first bid again', 1, first);
      check('the first bid\'s − line still shows the old headline', await until(async () => (await delLine()) === `− ${oldHeadline}`, 4000), await delLine());
    }
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
