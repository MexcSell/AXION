// Job Search (web/src/pages/plugins/JobSearch.tsx): only a visible tab runs the investigation ticks. All tabs share one
// saved store (axion.jobs.v1) and reload it when another tab writes, so two open tabs ran two simulations (steps doubled,
// a tab that ticked before it reloaded saved over the other's new jobs or bids). useInvestigation now skips a tick while
// document.hidden is true; hidden tabs follow the visible one through the store's storage listener.
// The Job Search page has no route in the app, so this script mounts the real useInvestigation hook inside the
// signed-in page, the way demo-job-search-pause-step.mjs mounts the real Investigate panes.
// 1. Make upwork.com a scanning site, override document.hidden / visibilityState to hidden, mount the hook.
// 2. Wait about 6 s: no new steps and no new jobs for the site.
// 3. Set it back to visible, fire visibilitychange, wait about 6 s: new steps appear.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-hidden-tab-no-tick.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SITE = 's-upwork';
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
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js') };
  check('the app\'s React and react-dom modules are found', !!urls.react && !!urls.dom, JSON.stringify(urls));

  // 1. hidden tab, scanning site, the real simulation driver mounted
  const mounted = await p.evaluate(async ({ urls, SITE }) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom);
    const { useInvestigation } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    if (typeof useInvestigation !== 'function') return 'useInvestigation is not exported';
    if (!useJobs.getState().sites.some((x) => x.id === SITE)) return 'site s-upwork is not in the store';
    useJobs.getState().setSiteState(SITE, 'scanning');
    if (useJobs.getState().sites.find((x) => x.id === SITE)?.state !== 'scanning') return 'site s-upwork is not scanning';
    const Driver = () => { useInvestigation(); return null; };
    const host = document.createElement('div');
    host.id = 'jht-harness';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(pick(R, 'createElement')(Driver));
    return 'ok';
  }, { urls, SITE }).catch((e) => String(e));
  check('the real useInvestigation hook is mounted with a scanning site in a hidden tab', mounted === 'ok', mounted);

  const state = () => p.evaluate(async (SITE) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { steps: s.steps.filter((x) => x.siteId === SITE).map((x) => x.at), jobs: s.jobs.filter((j) => j.siteId === SITE).map((j) => j.id), state: s.sites.find((x) => x.id === SITE)?.state };
  }, SITE);

  // 2. hidden: no ticks
  const t0 = await p.evaluate(() => Date.now());
  const before = await state();
  await p.waitForTimeout(6000);
  const hidden = await state();
  check('document.hidden reads true in the page', await p.evaluate(() => document.hidden && document.visibilityState === 'hidden'));
  check('the site is still scanning', hidden.state === 'scanning', String(hidden.state));
  const newHiddenSteps = hidden.steps.filter((at) => at >= t0).length;
  check('a hidden tab adds no steps in about 6 s', newHiddenSteps === 0, `${newHiddenSteps} new steps`);
  const newHiddenJobs = hidden.jobs.filter((id) => !before.jobs.includes(id)).length;
  check('a hidden tab adds no jobs in about 6 s', newHiddenJobs === 0, `${newHiddenJobs} new jobs`);

  // 3. visible again: ticks resume
  const t1 = await p.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    return Date.now();
  });
  await p.waitForTimeout(6000);
  const visible = await state();
  const newVisibleSteps = visible.steps.filter((at) => at >= t1).length;
  check('a visible tab adds new steps in about 6 s', newVisibleSteps > 0, `${newVisibleSteps} new steps`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
