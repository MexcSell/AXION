// Job Search (web/src/store/jobs.ts): all sites share one investigation-step list. It was capped globally (120 in memory,
// 60 when saved), so a scanning site that adds 1–3 steps every tick pushed the steps of idle or paused sites out, and their
// Preview said "Steps appear here as the agent works." Now newestSteps() keeps each site's newest steps (at least 14,
// what Preview shows), in time order.
// 1. Store axion.jobs.v1 with 200 steps of the scanning site upwork.com plus 1 step of the idle site wanted.co.kr; reload.
// 2. Run a few ticks of upwork.com: the store still holds the wanted.co.kr step and at least 14 upwork.com steps.
// 3. The real Preview of wanted.co.kr (mounted in the signed-in page, the way demo-job-search-restore-persist.mjs mounts
//    Job Search parts) lists the step; the saved state holds it too.
// 4. Reload: the step is still in the store and in the Preview, and upwork.com keeps at least 14 steps.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-steps-per-site.mjs  (the base URL comes from _base.mjs)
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

const KEY = 'axion.jobs.v1';
const BUSY = 's-upwork';
const IDLE = 's-wanted';
const IDLE_TEXT = 'Learned the Korean resume fields for wanted.co.kr (steps-per-site check)';
let urls = null;
const open = async () => {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
};
/** mount the real Preview of site `siteId` (no simulation driver, so only this script ticks) */
const mountPreview = (siteId) => p.evaluate(async ({ urls, siteId }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const { useJobs } = await import('/src/store/jobs.ts');
  if (!mod.Preview) return 'Preview is not exported';
  const h = pick(R, 'createElement');
  if (window.__jspRoot) { window.__jspRoot.unmount(); document.getElementById('jsp-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jsp-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jspRoot = root;
  const Live = () => { const site = useJobs((s) => s.sites.find((x) => x.id === siteId)); return site ? h(mod.Preview, { site }) : h('p', null, 'no site'); };
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: ['/job-search'] }, h('div', { id: 'jsp-preview', style: { flex: 1 } }, h(Live)))));
  return 'ok';
}, { urls, siteId }).catch((e) => String(e));

const counts = () => p.evaluate(async ({ busy, idle, text }) => {
  const { useJobs } = await import('/src/store/jobs.ts');
  const s = useJobs.getState().steps;
  return { busy: s.filter((x) => x.siteId === busy).length, idle: s.some((x) => x.siteId === idle && x.text === text), total: s.length };
}, { busy: BUSY, idle: IDLE, text: IDLE_TEXT });
const saved = () => p.evaluate(({ key, busy, idle, text }) => {
  try {
    const s = JSON.parse(localStorage.getItem(key) ?? 'null')?.state?.steps ?? [];
    return { busy: s.filter((x) => x.siteId === busy).length, idle: s.some((x) => x.siteId === idle && x.text === text), total: s.length };
  } catch { return { busy: 0, idle: false, total: 0 }; }
}, { key: KEY, busy: BUSY, idle: IDLE, text: IDLE_TEXT });
const previewLists = async () => (await p.locator('#jsp-preview .js-step', { hasText: IDLE_TEXT }).count()) === 1
  && (await p.locator('#jsp-preview', { hasText: 'Steps appear here as the agent works.' }).count()) === 0;

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  // 1. 200 steps of the scanning site, plus 1 (older) step of the idle site
  const seededOk = await p.evaluate(async ({ key, busy, idle, text }) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    if (!s.sites.some((x) => x.id === busy) || !s.sites.some((x) => x.id === idle)) return false;
    const now = Date.now();
    const sites = s.sites.map((x) => ({ ...x, state: x.id === busy ? 'scanning' : x.id === idle ? 'idle' : 'paused' }));
    const steps = [{ at: now - 5 * 3_600_000, siteId: idle, kind: 'learn', text }];
    for (let i = 0; i < 200; i++) steps.push({ at: now - 3_600_000 + i * 1000, siteId: busy, kind: 'read', text: `Read listing ${i}` });
    localStorage.setItem(key, JSON.stringify({ state: { sites, jobs: s.jobs, profile: s.profile, steps }, version: 1 }));
    return true;
  }, { key: KEY, busy: BUSY, idle: IDLE, text: IDLE_TEXT });
  check('the seeded sites exist and the steps are stored', seededOk);
  await open();
  const start = await counts();
  check('after a reload the store holds the idle site\'s step', start.idle, JSON.stringify(start));

  // 2. a few ticks of the scanning site
  const ticked = await p.evaluate(async (busy) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    for (let i = 0; i < 8; i++) { useJobs.getState().tick(busy); await new Promise((r) => setTimeout(r, 60)); }
    return useJobs.getState().sites.find((x) => x.id === busy)?.state;
  }, BUSY);
  check('the busy site is still scanning after the ticks', ticked === 'scanning', String(ticked));
  const after = await counts();
  check('after the ticks the store still holds the idle site\'s step', after.idle, JSON.stringify(after));
  check('after the ticks the scanning site keeps at least 14 steps', after.busy >= 14, JSON.stringify(after));

  // 3. the idle site's Preview lists its step, and the saved state holds it
  const m = await mountPreview(IDLE);
  check('the real Preview is mounted', m === 'ok', m);
  check('the idle site\'s Preview lists its step', await until(previewLists, 8000));
  const sv = await saved();
  check('the saved state holds the idle site\'s step', sv.idle, JSON.stringify(sv));
  check('the saved state holds at least 14 steps of the scanning site', sv.busy >= 14, JSON.stringify(sv));

  // 4. reload
  await open();
  const re = await counts();
  check('after a second reload the store holds the idle site\'s step', re.idle, JSON.stringify(re));
  check('after a second reload the scanning site keeps at least 14 steps', re.busy >= 14, JSON.stringify(re));
  const m2 = await mountPreview(IDLE);
  check('the real Preview is mounted again', m2 === 'ok', m2);
  check('after a second reload the idle site\'s Preview lists its step', await until(previewLists, 8000));
  const m3 = await mountPreview(BUSY);
  check('the scanning site\'s Preview is mounted', m3 === 'ok', m3);
  check('the scanning site\'s Preview lists 14 steps', await until(async () => (await p.locator('#jsp-preview .js-step').count()) === 14, 8000), String(await p.locator('#jsp-preview .js-step').count()));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
