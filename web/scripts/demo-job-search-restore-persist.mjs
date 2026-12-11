// Job Search (web/src/store/jobs.ts): only the newest 200 jobs are saved in localStorage. Undo of a removed site
// (restoreSite) puts its jobs back at the end of the list, so a plain jobs.slice(0, 200) dropped them on save when more
// than 200 jobs were stored, even though they were newer than the ones kept. Saving now keeps the newest 200 by foundAt.
// The Job Search page has no route in the app, so this script mounts the real SitesPane (with the real ToastStack, so the
// Undo button can be clicked) and later the real page, inside the signed-in page, the way
// demo-job-search-site-undo-after-readd.mjs and demo-job-search-site-filter-url.mjs do.
// 1. Store 230+ jobs in localStorage axion.jobs.v1 (210 old ones on upwork.com) and reload: the store has them.
// 2. Add the site restore-persist.dev through the form and tick it until it finds a job.
// 3. Remove the site, click Undo on the "removed" toast: the site and its job are back, and the saved state holds the job.
// 4. Reload and mount the page at ?tab=jobs&jobsite=<site id>: the restored site's job is listed.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-restore-persist.mjs  (the base URL comes from _base.mjs)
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
const DOMAIN = 'restore-persist.dev';
const OLD = 210;
let urls = null;
const open = async () => {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
};
/** mount `what` ('sites': SitesPane + ToastStack, or 'page': the whole Job Search page at `entry`) in a MemoryRouter */
const mount = (what, entry = '/job-search') => p.evaluate(async ({ urls, what, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
  if (what === 'sites' && !mod.SitesPane) return 'SitesPane is not exported';
  if (what === 'page' && !mod.default) return 'JobSearchPage is not the default export';
  if (!ToastStack) return 'ToastStack is not exported';
  const h = pick(R, 'createElement');
  if (window.__jrpRoot) { window.__jrpRoot.unmount(); document.getElementById('jrp-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jrp-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jrpRoot = root;
  const body = what === 'sites'
    ? h('div', { id: 'jrp-sites', style: { width: 320 } }, h(mod.SitesPane, { onSel: () => {} }))
    : h('div', { id: 'jrp-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(mod.default));
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] }, body, h('div', { id: 'jrp-toasts' }, h(ToastStack)))));
  return 'ok';
}, { urls, what, entry }).catch((e) => String(e));

const state = () => p.evaluate(async () => {
  const { useJobs } = await import('/src/store/jobs.ts');
  const s = useJobs.getState();
  return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, state: x.state })), jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId, title: j.title, foundAt: j.foundAt })) };
});
const savedJobIds = () => p.evaluate((key) => { try { return (JSON.parse(localStorage.getItem(key) ?? 'null')?.state?.jobs ?? []).map((j) => j.id); } catch { return []; } }, KEY);

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  // 1. more than 200 jobs in localStorage: the current ones plus 210 old ones on upwork.com
  await p.evaluate(async ({ key, old }) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    const now = Date.now();
    const olds = Array.from({ length: old }, (_, i) => ({
      id: `s-upwork-old${i}`, siteId: 's-upwork', title: `Archived listing ${i}`, company: 'Oakline', remote: 'Remote', rate: '$40–60/h', skills: ['React', 'TypeScript'],
      match: 60, status: 'found', foundAt: now - 30 * 86_400_000 - i * 60_000, url: `upwork.com/jobs/old${i}`, summary: 'An older listing.',
    }));
    const sites = s.sites.map((x) => ({ ...x, state: 'paused' }));
    localStorage.setItem(key, JSON.stringify({ state: { sites, jobs: [...s.jobs, ...olds], profile: s.profile, steps: s.steps.slice(-60) }, version: 1 }));
  }, { key: KEY, old: OLD });
  await open();
  const start = await state();
  check('the store holds more than 200 jobs after a reload', start.jobs.length > 200, String(start.jobs.length));
  check(`${DOMAIN} is not listed yet`, !start.sites.some((s) => s.domain === DOMAIN));

  // 2. add the site through the form and let it find a job
  let m = await mount('sites');
  check('the real SitesPane is mounted', m === 'ok', m);
  const root = p.locator('#jrp-sites');
  const rows = root.locator('.js-site');
  const row = (domain) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const input = root.getByLabel('Job site URL', { exact: true });
  await input.fill(DOMAIN);
  await input.press('Enter');
  check(`${DOMAIN} is listed after adding it`, await until(async () => (await row(DOMAIN).count()) === 1, 8000));
  const site = (await state()).sites.find((s) => s.domain === DOMAIN);
  check('the store holds the new site', !!site);
  const siteId = site?.id ?? '';
  const found = await until(() => p.evaluate(async (siteId) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    useJobs.getState().tick(siteId);
    return useJobs.getState().jobs.some((j) => j.siteId === siteId);
  }, siteId), 45000, 500);
  check(`${DOMAIN} found a job`, found);
  const mine = (await state()).jobs.filter((j) => j.siteId === siteId);
  const job = mine[0];
  check('the found job is newer than the oldest stored jobs', !!job && job.foundAt > Date.now() - 86_400_000, JSON.stringify(job));
  // stop the site, so it adds no more jobs while it is removed and restored
  await p.evaluate(async (siteId) => { const { useJobs } = await import('/src/store/jobs.ts'); useJobs.getState().setSiteState(siteId, 'paused'); }, siteId);

  // 3. remove the site, then Undo
  await row(DOMAIN).hover();
  await row(DOMAIN).getByRole('button', { name: `Remove ${DOMAIN}`, exact: true }).click();
  check(`${DOMAIN} is no longer listed`, await until(async () => (await row(DOMAIN).count()) === 0, 8000));
  check('its jobs left the store', (await state()).jobs.every((j) => j.siteId !== siteId));
  const toast = p.locator('#jrp-toasts .toast', { hasText: `${DOMAIN} removed` });
  check(`a toast "${DOMAIN} removed" shows`, await until(async () => (await toast.count()) === 1, 4000));
  await toast.getByRole('button', { name: 'Undo', exact: true }).click();
  check(`Undo: ${DOMAIN} is listed again`, await until(async () => (await row(DOMAIN).count()) === 1, 8000));
  const back = await state();
  check('Undo: its jobs are back in the store', mine.every((j) => back.jobs.some((x) => x.id === j.id)), `${mine.length} jobs`);
  check('Undo: the store still holds more than 200 jobs', back.jobs.length > 200, String(back.jobs.length));
  const saved = await savedJobIds();
  check('the saved state holds 200 jobs', saved.length === 200, String(saved.length));
  check('the saved state holds the restored job', !!job && saved.includes(job.id), job?.id);

  // 4. reload, open the Jobs tab filtered to the restored site
  await open();
  const after = await state();
  check('after a reload the restored site is listed', after.sites.some((s) => s.id === siteId));
  check('after a reload the restored job is in the store', !!job && after.jobs.some((j) => j.id === job.id), job?.id);
  m = await mount('page', `/job-search?tab=jobs&jobsite=${encodeURIComponent(siteId)}`);
  check('the real Job Search page is mounted', m === 'ok', m);
  const page = p.locator('#jrp-page');
  const siteSel = page.getByLabel('Filter by site');
  check(`the site filter shows ${DOMAIN}`, await until(async () => (await siteSel.inputValue()) === siteId, 8000), await siteSel.inputValue().catch(() => ''));
  const jobRows = page.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const listed = () => jobRows.evaluateAll((els) => els.map((e) => ({ title: e.querySelector('b')?.textContent ?? '', meta: e.querySelector('.dim.ellipsis')?.textContent ?? '' })));
  check('the restored site\'s job is listed in the Jobs tab', await until(async () => { const l = await listed(); return l.length > 0 && l.some((r) => r.title === job?.title) && l.every((r) => r.meta.includes(DOMAIN)); }, 8000), JSON.stringify((await listed()).slice(0, 3)));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
