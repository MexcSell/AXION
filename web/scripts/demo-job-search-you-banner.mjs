// Job Search (web/src/pages/plugins/JobSearch.tsx): the preview's .js-now banner credits the user's own steps (Reload,
// Pause, Start, Skip, Bid now — jobs.ts marks them by: 'you') to "You", without the agent's avatar, and keeps the site's
// agent for the agent's own steps. The Reload toast reads "You reloaded {domain}".
// The Job Search page has no route in the app, so this script mounts the real SitesPane + Preview (the Investigate view)
// inside the signed-in page, the way demo-job-search-reload-step.mjs does.
// 1. Select upwork.com and click Reload: the new step has by='you'; the banner shows "You" + the step text, no agent name.
// 2. Click Pause on the row: the new step has by='you'; the banner shows "You" + "Paused by you".
// 3. Start the site again and let the agent take one tick step: the banner shows the agent's name again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-you-banner.mjs  (the base URL comes from _base.mjs)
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
    const { AGENT_BY_ID } = await import('/src/data/agents.ts');
    const s = useJobs.getState();
    return {
      sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, state: x.state, page: x.page, agent: AGENT_BY_ID[x.agentId]?.name ?? null })),
      steps: s.steps.map((x) => ({ at: x.at, siteId: x.siteId, kind: x.kind, text: x.text, by: x.by ?? null })),
    };
  });
  const before = await state();
  const site = before.sites.find((x) => x.domain === DOMAIN);
  check(`${DOMAIN} is seeded as scanning with an agent`, site?.state === 'scanning' && !!site?.agent && site.agent !== 'You', JSON.stringify(site));
  const siteId = site?.id ?? '';
  const AGENT = site?.agent ?? '';
  const RELOADED = `You reloaded results page ${site?.page}`;
  const mine = (st) => st.steps.filter((x) => x.siteId === siteId);

  const sitesRoot = p.locator('#jps-sites');
  const siteRow = sitesRoot.locator('.js-site').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(DOMAIN)}$`) }) });
  check(`the Investigate view lists ${DOMAIN}`, await until(async () => (await siteRow.count()) === 1, 8000));
  await siteRow.click();
  check(`${DOMAIN} is selected`, await until(async () => (await siteRow.getAttribute('aria-selected')) === 'true', 4000));

  const banner = p.locator('#jps-preview .js-now').last();
  const bannerText = async () => ((await banner.locator('.ellipsis').textContent().catch(() => '')) ?? '').trim();
  const bannerWho = async () => ((await banner.locator('b').first().textContent().catch(() => '')) ?? '').trim();
  const youBanner = async (text) => (await bannerText()) === text && (await bannerWho()) === 'You'
    && (await banner.getAttribute('data-by')) === 'you' && !((await banner.textContent()) ?? '').includes(AGENT);
  const describe = async () => JSON.stringify({ who: await bannerWho(), text: await bannerText(), by: await banner.getAttribute('data-by').catch(() => null) });

  // 1. Reload
  const reloadBtn = p.locator('#jps-preview').getByRole('button', { name: 'Reload', exact: true });
  check('the preview offers Reload', await until(async () => (await reloadBtn.count()) === 1, 4000));
  await reloadBtn.click();
  check('the store holds one new step for the site', await until(async () => mine(await state()).length === mine(before).length + 1, 4000));
  const afterReload = await state();
  const reloadStep = mine(afterReload).at(-1);
  check(`the Reload step "${RELOADED}" has by='you'`, reloadStep?.text === RELOADED && reloadStep?.by === 'you', JSON.stringify(reloadStep));
  check(`the banner shows "You" with "${RELOADED}", not ${AGENT}`, await until(() => youBanner(RELOADED), 8000), await describe());
  check(`the Reload toast reads "You reloaded ${DOMAIN}"`, await until(async () => (await p.getByText(`You reloaded ${DOMAIN}`, { exact: true }).count()) > 0, 4000));

  // 2. Pause from the site row
  const pauseBtn = siteRow.getByRole('button', { name: `Pause ${DOMAIN}`, exact: true });
  await siteRow.hover();
  check(`the row offers "Pause ${DOMAIN}"`, await until(async () => (await pauseBtn.count()) === 1, 4000));
  await pauseBtn.click();
  check(`${DOMAIN} is paused in the store`, await until(async () => (await state()).sites.find((x) => x.id === siteId)?.state === 'paused', 4000));
  const pauseStep = mine(await state()).at(-1);
  check(`the Pause step "${PAUSED}" has by='you'`, pauseStep?.text === PAUSED && pauseStep?.by === 'you', JSON.stringify(pauseStep));
  check(`the banner shows "You" with "${PAUSED}", not ${AGENT}`, await until(() => youBanner(PAUSED), 8000), await describe());

  // 3. Start again, then one step by the agent
  await p.evaluate(async (id) => { const { useJobs } = await import('/src/store/jobs.ts'); useJobs.getState().setSiteState(id, 'scanning'); }, siteId);
  check(`${DOMAIN} is scanning again`, await until(async () => (await state()).sites.find((x) => x.id === siteId)?.state === 'scanning', 4000));
  const beforeTick = mine(await state()).length;
  await p.evaluate(async (id) => { const { useJobs } = await import('/src/store/jobs.ts'); useJobs.getState().tick(id); }, siteId);
  const afterTick = await state();
  const agentStep = mine(afterTick).at(-1);
  check('the tick added an agent step without by', mine(afterTick).length > beforeTick && agentStep?.by === null, JSON.stringify(agentStep));
  check(`the banner shows ${AGENT} with the agent's step again`, await until(async () => (await bannerText()) === agentStep?.text && (await bannerWho()) === AGENT && (await banner.getAttribute('data-by')) === 'agent', 8000), await describe());

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
