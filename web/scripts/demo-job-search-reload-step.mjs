// Job Search (web/src/pages/plugins/JobSearch.tsx): the preview's Reload button calls jobs.ts reloadSite, which appends a
// 'control' step "You reloaded results page N" to that site's investigation process, so the panel matches the toast.
// The Job Search page has no route in the app, so this script mounts the real SitesPane + Preview (the Investigate view)
// inside the signed-in page, the way demo-job-search-pause-step.mjs does.
// 1. Select upwork.com and click Reload: the store holds one new 'control' step "You reloaded results page N" (N = the
//    site's page); it is the top entry of the Investigation process list and the .js-now line shows it.
// 2. Another site's steps stay unchanged.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-reload-step.mjs  (the base URL comes from _base.mjs)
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
const OTHER = 'freelancer.com';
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
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, state: x.state, page: x.page })), steps: s.steps.map((x) => ({ at: x.at, siteId: x.siteId, kind: x.kind, text: x.text })) };
  });
  const before = await state();
  const site = before.sites.find((x) => x.domain === DOMAIN);
  const other = before.sites.find((x) => x.domain === OTHER);
  check(`${DOMAIN} and ${OTHER} are seeded`, !!site && !!other, JSON.stringify(before.sites));
  const siteId = site?.id ?? '';
  const otherId = other?.id ?? '';
  const RELOADED = `You reloaded results page ${site?.page}`;
  const mine = (st) => st.steps.filter((x) => x.siteId === siteId);
  const theirs = (st) => JSON.stringify(st.steps.filter((x) => x.siteId === otherId));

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
  check(`before Reload the top entry is not "${RELOADED}"`, (await topText()) !== RELOADED, await topText());

  // 1. click Reload in the preview's browser chrome
  const reloadBtn = p.locator('#jps-preview').getByRole('button', { name: 'Reload', exact: true });
  check('the preview offers Reload', await until(async () => (await reloadBtn.count()) === 1, 4000));
  await reloadBtn.click();
  check('the store holds one new step for the site', await until(async () => mine(await state()).length === mine(before).length + 1, 4000));
  const after = await state();
  const step = mine(after).at(-1);
  check(`that step is a control step "${RELOADED}"`, step?.kind === 'control' && step?.text === RELOADED, JSON.stringify(step));
  check(`the top entry of the Investigation process is "${RELOADED}"`, await until(async () => (await topText()) === RELOADED, 8000), await topText());
  check('the top entry is a control step', await until(async () => /\bcontrol\b/.test((await top.getAttribute('class')) ?? ''), 4000), String(await top.getAttribute('class')));
  check(`the .js-now line shows "${RELOADED}"`, await until(async () => (await bannerText()) === RELOADED, 8000), await bannerText());

  // 2. another site's steps stay unchanged
  check(`${OTHER}'s steps are unchanged`, theirs(after) === theirs(before));
  check('no other site got a step', after.steps.filter((x) => x.siteId !== siteId).length === before.steps.filter((x) => x.siteId !== siteId).length);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
