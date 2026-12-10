// Job Search (web/src/pages/plugins/JobSearch.tsx): a drafting job of a site that is not scanning (idle or paused) offers
// Bid now. Only a scanning site's tick submits a drafted bid, so without the button such a job would stay in Drafting.
// The Job Search page has no route in the app, so this script mounts the real JobsTab (inside a MemoryRouter opened at
// ?status=drafting) and then the real SitesPane + Preview (the Investigate view) inside the signed-in page, the way
// demo-job-search-bid-now-step.mjs does.
// 1. Jobs (?status=drafting): pick a drafting job of a non-scanning site (the seed has one on the idle freelancer.com).
//    Bid now is visible; clicking it makes the job 'bid' in the store with a tailored profile and one new 'bid' step.
// 2. Jobs (Bid sent): the job shows as "Bid sent" with the tailored profile section filled.
// 3. Investigate: the site's Investigation process starts with "You sent a bid for “<title>” with the profile tailored to it".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-drafting-bid-now.mjs  (the base URL comes from _base.mjs)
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
    const h = pick(R, 'createElement');
    const useState = pick(R, 'useState');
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
    window.__jsnShow = (view) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: ['/?status=drafting'] },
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
      jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId, title: j.title, status: j.status, tailored: j.tailored ?? null })),
      sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, state: x.state })),
      steps: s.steps.map((x) => ({ at: x.at, siteId: x.siteId, kind: x.kind, text: x.text })),
    };
  });

  // 1. Jobs opened with ?status=drafting
  const jobsRoot = p.locator('#jsn-jobs');
  const group = jobsRoot.getByRole('radiogroup', { name: 'Bid status' });
  const draftOpt = group.getByRole('radio', { name: /^Drafting bid \d+$/ });
  const sentOpt = group.getByRole('radio', { name: /^Bid sent \d+$/ });
  const listbox = jobsRoot.locator('[role=listbox][aria-label="Researched jobs"]');
  const rows = listbox.locator('.js-job-row');
  const detail = jobsRoot.locator('aside[aria-label="Job details"]');
  const detailTitle = async () => ((await detail.locator('.js-d-title').textContent().catch(() => '')) ?? '').trim();
  const detailDomain = async () => ((await detail.locator('.row').first().locator('span.dim').first().textContent().catch(() => '')) ?? '').trim();

  const before = await state();
  const idleSites = before.sites.filter((x) => x.state !== 'scanning');
  const targets = before.jobs.filter((j) => j.status === 'drafting' && idleSites.some((x) => x.id === j.siteId));
  check('the seed has a drafting job on a non-scanning site', targets.length > 0, JSON.stringify(before.sites));
  const draftCount = before.jobs.filter((j) => j.status === 'drafting').length;
  check('the Drafting option is selected from ?status=drafting', await until(async () => (await draftOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('the drafting rows show', await until(async () => (await rows.count()) === draftCount, 8000), `${await rows.count()} rows, want ${draftCount}`);

  // pick the row of a drafting job of a non-scanning site
  // (a row reads "<title> · <company> · <domain> · <rate>"; the detail panel animates out, so wait for it to show the picked job)
  const job = targets[0] ?? null;
  if (job) {
    const dom = before.sites.find((x) => x.id === job.siteId)?.domain ?? '';
    const row = rows.filter({ hasText: job.title }).filter({ hasText: dom }).first();
    check('the drafting job of the non-scanning site is listed', await until(async () => (await row.count()) === 1, 4000), `${job.title} · ${dom}`);
    await row.click();
    check('a drafting job of a non-scanning site is selected', await until(async () => (await row.getAttribute('aria-selected')) === 'true' && (await detailTitle()) === job.title && (await detailDomain()) === dom, 6000), `${await detailTitle()} · ${await detailDomain()}`);
    check('the detail shows Drafting bid', /^\s*Drafting bid/.test((await detail.locator('.row').first().textContent()) ?? ''));
  }

  if (job) {
    const domain = before.sites.find((x) => x.id === job.siteId)?.domain ?? '';
    const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
    check('the drafting job offers Bid now', await until(async () => (await bidBtn.count()) === 1, 4000));
    await bidBtn.click();
    let now = null;
    check('the store has the job as bid', await until(async () => {
      now = (await state()).jobs.find((j) => j.id === job.id) ?? null;
      return now?.status === 'bid';
    }, 4000), JSON.stringify(now));
    check('the job has a tailored profile', !!now?.tailored?.headline && !!now?.tailored?.letter);
    const after = await state();
    const want = `You sent a bid for “${job.title}” with the profile tailored to it`;
    const mine = (st) => st.steps.filter((x) => x.siteId === job.siteId);
    check('the store holds exactly one new step for the job\'s site', mine(after).length === mine(before).length + 1, `${mine(before).length} -> ${mine(after).length}`);
    const last = mine(after).at(-1);
    check('that step is the bid step naming the job\'s title', last?.kind === 'bid' && last?.text === want, JSON.stringify(last));

    // 2. the Bid sent list shows the job as Bid sent with the tailored profile filled
    await sentOpt.click();
    check('the Bid sent option is selected', await until(async () => (await sentOpt.getAttribute('aria-checked')) === 'true', 8000));
    check('the just-bid job is the first Bid sent row', await until(async () => {
      const r = rows.nth(0);
      const txt = (await r.textContent()) ?? '';
      return txt.includes(job.title) && txt.includes(domain);
    }, 8000));
    await rows.nth(0).click();
    check('the detail shows the job', await until(async () => (await detailTitle()) === job.title && (await detailDomain()) === domain, 4000), `${await detailTitle()} · ${await detailDomain()}`);
    check('the detail status is Bid sent', await until(async () => /^\s*Bid sent/.test((await detail.locator('.row').first().textContent()) ?? ''), 4000));
    const tailorBox = detail.locator('.js-tailor');
    check('the tailored profile section shows the tailored headline', await until(async () => ((await tailorBox.locator('.js-diff .add').textContent()) ?? '').includes(now?.tailored?.headline ?? '\u0000'), 4000));
    check('the tailored profile section shows the letter', await until(async () => ((await tailorBox.locator('.js-letter').textContent()) ?? '').trim() === (now?.tailored?.letter ?? '').trim(), 4000));
    check('the detail no longer offers Bid now', (await bidBtn.count()) === 0);

    // 3. Investigate: the site's process starts with the bid step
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
    check('the top entry is "You sent a bid" for the job', await until(async () => (await topText()) === want, 8000), await topText());
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
