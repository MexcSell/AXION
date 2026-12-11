// Job Search (web/src/pages/plugins/JobSearch.tsx): Skip (jobs.ts setJobStatus(id, 'skipped')) appends a 'control' step
// "You skipped “<title>”" to the job's site's investigation process, and Skip's Undo (skipped back to found) appends
// "You restored “<title>”". A setJobStatus to the status the job already has adds no step.
// The Job Search page has no route in the app, so this script mounts the real JobsTab (the Jobs view, with the real
// ToastStack) and then the real SitesPane + Preview (the Investigate view, which shows the "Investigation process" list)
// inside the signed-in page, the way demo-job-search-bid-now-step.mjs does.
// 1. Jobs: Found filter, select the first Found job, click Skip: the store holds one new control step for its site,
//    "You skipped “<title>”".
// 2. Click the toast's Undo: the job is found again and one more control step follows, "You restored “<title>”".
// 3. setJobStatus(id, 'found') again (already found), and setJobStatus on a skipped seed job to 'skipped': no new step.
// 4. Investigate: select the job's site: the top entry of its Investigation process is "You restored “<title>”" and the
//    next one is "You skipped “<title>”".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-skip-step.mjs  (the base URL comes from _base.mjs)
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
    const { JobsTab, SitesPane, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!JobsTab || !SitesPane || !Preview) return 'JobsTab, SitesPane or Preview is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    if (!useJobs.getState().jobs.some((j) => j.status === 'found')) return 'the jobs store has no Found seed job';
    const h = pick(R, 'createElement');
    const useState = pick(R, 'useState');
    const Investigate = () => {
      const [id, setId] = useState(null);
      const site = useJobs((s) => s.sites.find((x) => x.id === id));
      return h('div', { style: { display: 'flex', flex: 1 } },
        h('div', { id: 'jss-sites', style: { width: 320 } }, h(SitesPane, { sel: site, onSel: setId })),
        h('div', { id: 'jss-preview', style: { width: 700 } }, site ? h(Preview, { key: site.id, site }) : h('div', null, 'no site selected')));
    };
    const host = document.createElement('div');
    host.id = 'jss-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jssShow = (view) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      view === 'jobs' ? h('div', { id: 'jss-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)) : h(Investigate),
      h('div', { id: 'jss-toasts' }, h(ToastStack)))));
    window.__jssShow('jobs');
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab, SitesPane and Preview are mounted', mounted === 'ok', mounted);

  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return {
      jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId, title: j.title, status: j.status })),
      sites: s.sites.map((x) => ({ id: x.id, domain: x.domain })),
      steps: s.steps.map((x) => ({ at: x.at, siteId: x.siteId, kind: x.kind, text: x.text })),
    };
  });
  const setStatus = (id, status) => p.evaluate(async ({ id, status }) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    useJobs.getState().setJobStatus(id, status);
  }, { id, status });

  // 1. Jobs: Found filter, first Found job, Skip
  const jobsRoot = p.locator('#jss-jobs');
  const group = jobsRoot.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const rows = jobsRoot.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detail = jobsRoot.locator('aside[aria-label="Job details"]');
  const before = await state();
  const foundIds = new Set(before.jobs.filter((j) => j.status === 'found').map((j) => j.id));
  await foundOpt.click();
  check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('Found rows show', await until(async () => (await rows.count()) === foundIds.size, 8000), `${await rows.count()} rows, want ${foundIds.size}`);
  await rows.nth(0).click();
  const title = (await detail.locator('.js-d-title').textContent())?.trim() ?? '';
  check('the detail shows a Found job', !!title && before.jobs.some((j) => foundIds.has(j.id) && j.title === title), title);
  const skipBtn = detail.getByRole('button', { name: 'Skip', exact: true });
  check('the Found job offers Skip', await until(async () => (await skipBtn.count()) === 1, 4000));
  await skipBtn.click();
  let job = null;
  check('the store has the job as skipped', await until(async () => {
    job = (await state()).jobs.find((j) => foundIds.has(j.id) && j.status === 'skipped') ?? null;
    return !!job;
  }, 4000));
  if (job) {
    check('the skipped job is the selected one', job.title === title, `${job.title} vs ${title}`);
    const mine = (st) => st.steps.filter((x) => x.siteId === job.siteId);
    const others = (st) => st.steps.filter((x) => x.siteId !== job.siteId).length;
    const wantSkip = `You skipped “${job.title}”`;
    const wantRestore = `You restored “${job.title}”`;
    const afterSkip = await state();
    check('Skip: exactly one new step for the job\'s site', mine(afterSkip).length === mine(before).length + 1, `${mine(before).length} -> ${mine(afterSkip).length}`);
    const s1 = mine(afterSkip).at(-1);
    check('Skip: that step is a control step "You skipped “title”"', s1?.kind === 'control' && s1?.text === wantSkip, JSON.stringify(s1));
    check('Skip: no other site got a step', others(afterSkip) === others(before));

    // 2. Undo
    const t = p.locator('#jss-toasts .toast', { hasText: `Skipped ${title}` });
    const undo = t.getByRole('button', { name: 'Undo', exact: true });
    check('the Skipped toast has an Undo button', await until(async () => (await undo.count()) === 1 && await undo.isVisible(), 4000));
    await undo.click();
    check('Undo: the store has the job as found again', await until(async () => (await state()).jobs.find((j) => j.id === job.id)?.status === 'found', 4000));
    const afterUndo = await state();
    check('Undo: exactly one more step for the job\'s site', mine(afterUndo).length === mine(afterSkip).length + 1, `${mine(afterSkip).length} -> ${mine(afterUndo).length}`);
    const s2 = mine(afterUndo).at(-1);
    check('Undo: that step is a control step "You restored “title”"', s2?.kind === 'control' && s2?.text === wantRestore, JSON.stringify(s2));
    check('Undo: it follows the skip step', mine(afterUndo).at(-2)?.text === wantSkip, JSON.stringify(mine(afterUndo).at(-2)));
    check('Undo: no other site got a step', others(afterUndo) === others(before));

    // 3. repeated setJobStatus to the same status adds no step
    await setStatus(job.id, 'found');
    const afterSame = await state();
    check('setJobStatus to found on a found job adds no step', afterSame.steps.length === afterUndo.steps.length, `${afterUndo.steps.length} -> ${afterSame.steps.length}`);
    const seedSkipped = afterSame.jobs.find((j) => j.status === 'skipped');
    check('the seed has a skipped job', !!seedSkipped);
    if (seedSkipped) {
      await setStatus(seedSkipped.id, 'skipped');
      const afterSkipAgain = await state();
      check('setJobStatus to skipped on a skipped job adds no step', afterSkipAgain.steps.length === afterSame.steps.length, `${afterSame.steps.length} -> ${afterSkipAgain.steps.length}`);
    }

    // 4. Investigate: the site's Investigation process shows the restore on top, the skip next
    const domain = afterUndo.sites.find((x) => x.id === job.siteId)?.domain ?? '';
    check('the job\'s site is listed', !!domain, job.siteId);
    await p.evaluate(() => window.__jssShow('investigate'));
    const siteRow = p.locator('#jss-sites .js-site').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
    check(`the Investigate view lists ${domain}`, await until(async () => (await siteRow.count()) === 1, 8000));
    await siteRow.click();
    check(`${domain} is selected`, await until(async () => (await siteRow.getAttribute('aria-selected')) === 'true', 4000));
    const steps = p.locator('#jss-preview .js-steps');
    check('the Investigation process list shows', await until(async () => (await steps.locator('b', { hasText: 'Investigation process' }).count()) === 1, 8000));
    const entry = (i) => steps.locator('.js-step').nth(i);
    const textOf = async (i) => ((await entry(i).locator('.grow').textContent().catch(() => '')) ?? '').trim();
    check('the top entry is "You restored “title”"', await until(async () => (await textOf(0)) === wantRestore, 8000), await textOf(0));
    check('the next entry is "You skipped “title”"', await until(async () => (await textOf(1)) === wantSkip, 8000), await textOf(1));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
