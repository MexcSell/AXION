// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): removing a job site shows a "<domain> removed" toast with
// an Undo action; Undo puts the same site back at its old position with all its jobs (jobs.ts removeSite / restoreSite).
// The Job Search page has no route in the app, so this script mounts the real SitesPane (and the real ToastStack) inside the
// signed-in page, the way demo-job-search-docs-remove-undo.mjs does.
// 1. Count the sites and the jobs of the second site, hover its row and click "Remove <domain>".
// 2. The site and its jobs are gone from the list and the store; a toast "<domain> removed" with an Undo button shows.
// 3. Click Undo: the site is back at the same index with the same job count (same job ids).
// 4. A second Undo (restoreSite again with the same data) does not duplicate the site or its jobs.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-undo.mjs  (the base URL comes from _base.mjs)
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
    const { SitesPane } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!SitesPane) return 'SitesPane is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsu-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsu-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })), h('div', { id: 'jsu-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsu-sites');
  const rows = root.locator('.js-site');
  const row = (domain) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain })), jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId })) };
  });

  check('the Job sites list shows rows', await until(async () => (await rows.count()) > 0, 8000));
  const before = await state();
  check('the store has at least 2 sites', before.sites.length >= 2, JSON.stringify(before.sites.map((s) => s.domain)));
  const index = Math.min(1, before.sites.length - 1);
  const target = before.sites[index];
  if (target) {
    const jobIds = before.jobs.filter((j) => j.siteId === target.id).map((j) => j.id).sort();
    check(`${target.domain} has jobs`, jobIds.length > 0, String(jobIds.length));
    const rowCount = await rows.count();
    check('the list shows every site', rowCount === before.sites.length, `${rowCount}, want ${before.sites.length}`);

    await row(target.domain).hover();
    await row(target.domain).getByRole('button', { name: `Remove ${target.domain}`, exact: true }).click();
    check(`${target.domain} is no longer listed`, await until(async () => (await row(target.domain).count()) === 0, 8000));
    const mid = await state();
    check('the store no longer holds the site', !mid.sites.some((s) => s.id === target.id) && mid.sites.length === before.sites.length - 1, JSON.stringify(mid.sites.map((s) => s.domain)));
    check('the store no longer holds its jobs', mid.jobs.filter((j) => j.siteId === target.id).length === 0);

    const t = p.locator('#jsu-toasts .toast', { hasText: `${target.domain} removed` });
    check(`a toast "${target.domain} removed" shows`, await until(async () => (await t.count()) === 1 && await t.isVisible(), 4000));
    const undo = t.getByRole('button', { name: 'Undo', exact: true });
    check('the toast has an Undo button', (await undo.count()) === 1);
    await undo.click();

    check(`${target.domain} is listed again`, await until(async () => (await row(target.domain).count()) === 1, 8000));
    const after = await state();
    check('the store has the same number of sites again', after.sites.length === before.sites.length, `${after.sites.length}, want ${before.sites.length}`);
    check('the site is back at the same index', after.sites[index]?.id === target.id, JSON.stringify(after.sites.map((s) => s.domain)));
    check('the whole site order is as before', JSON.stringify(after.sites) === JSON.stringify(before.sites));
    const backJobs = after.jobs.filter((j) => j.siteId === target.id).map((j) => j.id).sort();
    check('the site has the same job count again', backJobs.length === jobIds.length, `${backJobs.length}, want ${jobIds.length}`);
    check('with the same jobs', JSON.stringify(backJobs) === JSON.stringify(jobIds));
    const rowText = await row(target.domain).locator('.dim').first().textContent().catch(() => null);
    check('the row shows the job count', !!rowText && rowText.startsWith(`${jobIds.length} jobs`), String(rowText));
    const shownAt = await rows.nth(index).locator('b').first().textContent().catch(() => null);
    check('the row is at the same position in the list', shownAt === target.domain, String(shownAt));
    check('the toast closes after Undo', await until(async () => (await t.count()) === 0, 4000));

    // a second Undo: the toast is gone, so replay the same restore through the store with the removed data
    if (await undo.count()) await undo.click().catch(() => {});
    await p.evaluate(async ({ id, index }) => {
      const { useJobs } = await import('/src/store/jobs.ts');
      const s = useJobs.getState();
      const site = s.sites.find((x) => x.id === id);
      if (site) s.restoreSite({ ...site }, index, s.jobs.filter((j) => j.siteId === id).map((j) => ({ ...j })));
    }, { id: target.id, index });
    await new Promise((r) => setTimeout(r, 300));
    const twice = await state();
    check('a second Undo does not duplicate the site', twice.sites.filter((s) => s.id === target.id).length === 1 && twice.sites.length === before.sites.length, JSON.stringify(twice.sites.map((s) => s.domain)));
    check('nor its jobs', twice.jobs.filter((j) => j.siteId === target.id).length === jobIds.length);
    check('the list still shows it once', (await row(target.domain).count()) === 1);
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
