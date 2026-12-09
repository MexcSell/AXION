// Job Search (web/src/pages/plugins/JobSearch.tsx): a manual Bid now (jobs.ts setJobStatus(id, 'bid')) appends a 'bid'
// step to the job's site's investigation process, like the agent's own bid in tick().
// The Job Search page has no route in the app, so this script mounts the real JobsTab (the Jobs view) and then the real
// SitesPane + Preview (the Investigate view, which shows the "Investigation process" list) inside the signed-in page,
// the way demo-job-search-skip-undo-after-bid.mjs and demo-job-search-site-readd-steps.mjs do.
// 1. Jobs: select a Found job and click Bid now: the store has it as bid and holds one new 'bid' step for its site.
// 2. Investigate: select that job's site: the top entry of the Investigation process list is
//    "You sent a bid for “<title>” with the profile tailored to it".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-bid-now-step.mjs  (the base URL comes from _base.mjs)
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
    // the Investigate view: the site list and the preview (with the Investigation process) of the selected site
    const Investigate = () => {
      const [id, setId] = useState(null);
      const site = useJobs((s) => s.sites.find((x) => x.id === id));
      return h('div', { style: { display: 'flex', flex: 1 } },
        h('div', { id: 'jsn-sites', style: { width: 320 } }, h(SitesPane, { sel: site, onSel: setId })),
        h('div', { id: 'jsn-preview', style: { width: 700 } }, site ? h(Preview, { key: site.id, site }) : h('div', { 'data-jsn-none': '' }, 'no site selected')));
    };
    const host = document.createElement('div');
    host.id = 'jsn-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jsnShow = (view) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      view === 'jobs' ? h('div', { id: 'jsn-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)) : h(Investigate),
      h('div', { id: 'jsn-toasts' }, h(ToastStack)))));
    window.__jsnShow('jobs');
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

  // 1. Jobs: select a Found job and click Bid now
  const jobsRoot = p.locator('#jsn-jobs');
  const group = jobsRoot.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const listbox = jobsRoot.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const detail = jobsRoot.locator('aside[aria-label="Job details"]');
  const before = await state();
  const foundIds = new Set(before.jobs.filter((j) => j.status === 'found').map((j) => j.id));
  await foundOpt.click();
  check('the Found option is selected', await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('Found rows show', await until(async () => (await rows.count()) === foundIds.size, 8000), `${await rows.count()} rows, want ${foundIds.size}`);
  await rows.nth(0).click();
  check('the first Found row is selected', await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000));
  const title = (await detail.locator('.js-d-title').textContent())?.trim() ?? '';
  check('the detail shows a Found job', !!title && before.jobs.some((j) => foundIds.has(j.id) && j.title === title), title);
  const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
  check('the Found job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
  await bidBtn.click();
  let job = null;
  check('the store has the job as bid', await until(async () => {
    job = (await state()).jobs.find((j) => foundIds.has(j.id) && j.status === 'bid') ?? null;
    return !!job;
  }, 4000));
  if (job) {
    check('the bid job is the selected one', job.title === title, `${job.title} vs ${title}`);
    const want = `You sent a bid for “${job.title}” with the profile tailored to it`;
    const after = await state();
    const mine = (st) => st.steps.filter((x) => x.siteId === job.siteId);
    check('the store holds exactly one new step for the job\'s site', mine(after).length === mine(before).length + 1, `${mine(before).length} -> ${mine(after).length}`);
    const last = mine(after).at(-1);
    check('that step is the bid step naming the job\'s title', last?.kind === 'bid' && last?.text === want, JSON.stringify(last));
    check('no other site got a step', after.steps.filter((x) => x.siteId !== job.siteId).length === before.steps.filter((x) => x.siteId !== job.siteId).length);

    // 2. Investigate: select the job's site and read the top of its Investigation process list
    const domain = after.sites.find((x) => x.id === job.siteId)?.domain ?? '';
    check('the job\'s site is listed', !!domain, job.siteId);
    await p.evaluate(() => window.__jsnShow('investigate'));
    const sitesRoot = p.locator('#jsn-sites');
    const siteRow = sitesRoot.locator('.js-site').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
    check(`the Investigate view lists ${domain}`, await until(async () => (await siteRow.count()) === 1, 8000));
    await siteRow.click();
    check(`${domain} is selected`, await until(async () => (await siteRow.getAttribute('aria-selected')) === 'true', 4000));
    const steps = p.locator('#jsn-preview .js-steps');
    check('the Investigation process list shows', await until(async () => (await steps.locator('b', { hasText: 'Investigation process' }).count()) === 1, 8000));
    const top = steps.locator('.js-step').first();
    const topText = async () => ((await top.locator('.grow').textContent().catch(() => '')) ?? '').trim();
    check('the top entry is the bid step naming the job\'s title', await until(async () => (await topText()) === want, 8000), await topText());
    check('the top entry is a bid step', await until(async () => /\bbid\b/.test((await top.getAttribute('class')) ?? ''), 4000), String(await top.getAttribute('class')));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
