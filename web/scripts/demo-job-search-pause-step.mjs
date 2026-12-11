// Job Search (web/src/pages/plugins/JobSearch.tsx): pausing or starting a site (jobs.ts setSiteState) appends a 'control'
// step to the site's investigation process when the state really changes, so the preview banner no longer shows the
// agent's last action as current.
// The Job Search page has no route in the app, so this script mounts the real SitesPane + Preview (the Investigate view)
// inside the signed-in page, the way demo-job-search-bid-now-step.mjs does.
// 1. Select upwork.com (scanning) and click "Pause upwork.com" on its row: the store holds one new 'control' step
//    "Paused by you"; it is the top entry of the Investigation process list and the banner shows it.
// 2. Click "Start upwork.com" on its row: "Started by you, investigating again" is added, listed on top and in the banner.
// 3. Start on a site that is already scanning (setSiteState(id, 'scanning'), what both Start buttons call) adds no step.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-pause-step.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const DOMAIN = 'upwork.com';
const PAUSED = 'Paused by you';
const STARTED = 'Started by you, investigating again';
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
    const { SitesPane, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane || !Preview) return 'SitesPane or Preview is not exported';
    const h = pick(R, 'createElement');
    const useState = pick(R, 'useState');
    const Investigate = () => {
      const [id, setId] = useState(null);
      const site = useJobs((s) => s.sites.find((x) => x.id === id));
      return h('div', { style: { display: 'flex', flex: 1 } },
        h('div', { id: 'jps-sites', style: { width: 320 } }, h(SitesPane, { sel: site, onSel: setId })),
        h('div', { id: 'jps-preview', style: { width: 700 } }, site ? h(Preview, { key: site.id, site }) : h('div', { 'data-jps-none': '' }, 'no site selected')));
    };
    const host = document.createElement('div');
    host.id = 'jps-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h(Investigate))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane and Preview are mounted', mounted === 'ok', mounted);

  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, state: x.state })), steps: s.steps.map((x) => ({ at: x.at, siteId: x.siteId, kind: x.kind, text: x.text })) };
  });
  const before = await state();
  const site = before.sites.find((x) => x.domain === DOMAIN);
  check(`${DOMAIN} is seeded as scanning`, site?.state === 'scanning', JSON.stringify(site));
  const siteId = site?.id ?? '';
  const mine = (st) => st.steps.filter((x) => x.siteId === siteId);
  const others = (st) => st.steps.filter((x) => x.siteId !== siteId).length;

  const sitesRoot = p.locator('#jps-sites');
  const siteRow = sitesRoot.locator('.js-site').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(DOMAIN)}$`) }) });
  check(`the Investigate view lists ${DOMAIN}`, await until(async () => (await siteRow.count()) === 1, 8000));
  await siteRow.click();
  check(`${DOMAIN} is selected`, await until(async () => (await siteRow.getAttribute('aria-selected')) === 'true', 4000));
  const steps = p.locator('#jps-preview .js-steps');
  check('the Investigation process list shows', await until(async () => (await steps.locator('b', { hasText: 'Investigation process' }).count()) === 1, 8000));
  const top = steps.locator('.js-step').first();
  const topText = async () => ((await top.locator('.grow').textContent().catch(() => '')) ?? '').trim();
  const banner = p.locator('#jps-preview .js-now');
  const bannerText = async () => ((await banner.last().locator('.ellipsis').textContent().catch(() => '')) ?? '').trim();

  // 1. Pause from the site row
  const pauseBtn = siteRow.getByRole('button', { name: `Pause ${DOMAIN}`, exact: true });
  await siteRow.hover();
  check(`the row offers "Pause ${DOMAIN}"`, await until(async () => (await pauseBtn.count()) === 1, 4000));
  await pauseBtn.click();
  check(`${DOMAIN} is paused in the store`, await until(async () => (await state()).sites.find((x) => x.id === siteId)?.state === 'paused', 4000));
  const afterPause = await state();
  check('the store holds exactly one new step for the site', mine(afterPause).length === mine(before).length + 1, `${mine(before).length} -> ${mine(afterPause).length}`);
  const pauseStep = mine(afterPause).at(-1);
  check(`that step is a control step "${PAUSED}"`, pauseStep?.kind === 'control' && pauseStep?.text === PAUSED, JSON.stringify(pauseStep));
  check('no other site got a step', others(afterPause) === others(before));
  check(`the top entry of the Investigation process is "${PAUSED}"`, await until(async () => (await topText()) === PAUSED, 8000), await topText());
  check('the top entry is a control step', await until(async () => /\bcontrol\b/.test((await top.getAttribute('class')) ?? ''), 4000), String(await top.getAttribute('class')));
  check(`the banner shows "${PAUSED}"`, await until(async () => (await bannerText()) === PAUSED, 8000), await bannerText());

  // 2. Start again from the site row
  const startBtn = siteRow.getByRole('button', { name: `Start ${DOMAIN}`, exact: true });
  await siteRow.hover();
  check(`the row offers "Start ${DOMAIN}"`, await until(async () => (await startBtn.count()) === 1, 4000));
  await startBtn.click();
  check(`${DOMAIN} is scanning again in the store`, await until(async () => (await state()).sites.find((x) => x.id === siteId)?.state === 'scanning', 4000));
  const afterStart = await state();
  const startSteps = mine(afterStart).filter((x) => x.kind === 'control' && x.text === STARTED);
  check(`the store holds one "${STARTED}" step`, startSteps.length === 1, JSON.stringify(mine(afterStart).slice(-3)));
  check('the start step comes after the pause step', mine(afterStart).findIndex((x) => x.text === STARTED) > mine(afterStart).findIndex((x) => x.text === PAUSED && x.at === pauseStep?.at));
  check(`"${STARTED}" shows in the Investigation process`, await until(async () => (await steps.locator('.js-step .grow', { hasText: STARTED }).count()) === 1, 8000));
  check(`the banner shows "${STARTED}"`, await until(async () => (await bannerText()) === STARTED, 8000), await bannerText());

  // 3. Start on a site that is already scanning adds no step
  const count = mine(await state()).length;
  const res = await p.evaluate(async (siteId) => { const { useJobs } = await import('/src/store/jobs.ts'); useJobs.getState().setSiteState(siteId, 'scanning'); return useJobs.getState().sites.find((x) => x.id === siteId)?.state; }, siteId);
  check('the site is still scanning', res === 'scanning', String(res));
  const afterNoop = await state();
  check('Start on a scanning site adds no step', mine(afterNoop).length === count && mine(afterNoop).filter((x) => x.text === STARTED).length === 1, `${count} -> ${mine(afterNoop).length}`);
  check('the scanning site offers no Start button in the row or the preview', (await startBtn.count()) === 0 && (await steps.getByRole('button', { name: 'Start', exact: true }).count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
