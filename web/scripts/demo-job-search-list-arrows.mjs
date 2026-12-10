// Job Search (web/src/pages/plugins/JobSearch.tsx): ArrowUp/ArrowDown/Home/End in the sites and jobs listboxes move focus
// to the previous/next/first/last row and select it.
// The Job Search page has no route in the app, so this script mounts the real SitesPane (with a ?site= selection, the way
// Investigate keeps it, and the real Preview of the selected site) and the real JobsTab inside the signed-in page,
// the way demo-job-search-row-keys.mjs does.
// 1. Jobs: focus the first job row, press ArrowDown: the second row is focused, aria-selected, and the detail shows its title.
//    End selects (and focuses) the last row, Home the first.
// 2. Sites: make sure at least 2 sites are listed, select the first, press ArrowDown: the second site is focused,
//    aria-selected, ?site= is its id and the preview shows its URL. End/Home select the last/first site.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-list-arrows.mjs  (the base URL comes from _base.mjs)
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
    const { SitesPane, JobsTab, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane) return 'SitesPane is not exported';
    if (!JobsTab) return 'JobsTab is not exported';
    if (!Preview) return 'Preview is not exported';
    const h = pick(R, 'createElement');
    const useSearchParams = pick(RR, 'useSearchParams');
    function Sites() {
      const sites = useJobs((s) => s.sites);
      const [sp, setSp] = useSearchParams();
      const sel = sites.find((s) => s.id === sp.get('site')) ?? sites[0];
      const onSel = (id) => setSp((q) => { const n = new URLSearchParams(q); n.set('site', id); return n; }, { replace: true });
      return h('div', { style: { display: 'flex', gap: 12 } },
        h('div', { style: { width: 320 } }, h('span', { id: 'jsa-site-param' }, sp.get('site') ?? ''), h(SitesPane, { sel, onSel })),
        h('div', { id: 'jsa-prev', style: { width: 420 } }, sel ? h(Preview, { site: sel }) : null));
    }
    const host = document.createElement('div');
    host.id = 'jsa-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;gap:12px;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsa-sites' }, h(Sites)),
      h('div', { id: 'jsa-jobs', style: { display: 'flex' } }, h(JobsTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane, Preview and JobsTab are mounted', mounted === 'ok', mounted);

  const focusedIs = (loc) => loc.evaluate((el) => el === document.activeElement);

  // 1. jobs list
  const rows = p.locator('#jsa-jobs [role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detailTitle = p.locator('#jsa-jobs .js-detail .js-d-title');
  const rowTitle = async (n) => (await rows.nth(n).locator('b').first().innerText()).trim();
  check('at least two job rows show', await until(async () => (await rows.count()) >= 2, 8000), `${await rows.count()} rows`);
  const n = await rows.count();
  if (n >= 2) {
    await rows.nth(0).focus();
    await p.keyboard.press('ArrowDown');
    const t1 = await rowTitle(1);
    check('ArrowDown focuses the second job row', await until(() => focusedIs(rows.nth(1)), 4000));
    check('ArrowDown selects the second job row (aria-selected)', await until(async () => (await rows.nth(1).getAttribute('aria-selected')) === 'true', 4000));
    check('the first job row is no longer selected', (await rows.nth(0).getAttribute('aria-selected')) === 'false');
    check('the detail shows the second job\'s title', await until(async () => (await detailTitle.innerText()).trim() === t1, 4000), t1);

    await p.keyboard.press('End');
    const tl = await rowTitle(n - 1);
    check('End focuses the last job row', await until(() => focusedIs(rows.nth(n - 1)), 4000));
    check('End selects the last job row', await until(async () => (await rows.nth(n - 1).getAttribute('aria-selected')) === 'true', 4000));
    check('the detail shows the last job\'s title', await until(async () => (await detailTitle.innerText()).trim() === tl, 4000), tl);

    await p.keyboard.press('Home');
    const t0 = await rowTitle(0);
    check('Home focuses the first job row', await until(() => focusedIs(rows.nth(0)), 4000));
    check('Home selects the first job row', await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000));
    check('the detail shows the first job\'s title', await until(async () => (await detailTitle.innerText()).trim() === t0, 4000), t0);
  }

  // 2. sites list
  const root = p.locator('#jsa-sites');
  const urlInput = root.getByRole('textbox', { name: 'Job site URL', exact: true });
  const sitesNow = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().sites.map((s) => ({ id: s.id, domain: s.domain, url: s.url })); });
  const param = async () => (await p.locator('#jsa-site-param').innerText()).trim();
  const siteRows = root.locator('.js-site[role=option]');
  const prevUrl = async () => (await p.locator('#jsa-prev .js-url').innerText()).trim();

  check('the "Job site URL" input shows', await until(async () => (await urlInput.count()) === 1 && await urlInput.isVisible(), 8000));
  for (const d of ['arrows-one.example', 'arrows-two.example']) {
    if ((await sitesNow()).length >= 2) break;
    await urlInput.fill(d);
    await urlInput.press('Enter');
    await until(async () => (await sitesNow()).some((s) => s.domain === d), 4000);
  }
  const all = await sitesNow();
  check('at least 2 sites are listed', all.length >= 2, JSON.stringify(all.map((s) => s.domain)));
  if (all.length >= 2) {
    const m = all.length;
    await siteRows.nth(0).click();
    check(`${all[0].domain} is selected after a click`, await until(async () => (await siteRows.nth(0).getAttribute('aria-selected')) === 'true' && (await param()) === all[0].id, 8000));
    await siteRows.nth(0).focus();
    await p.keyboard.press('ArrowDown');
    check(`ArrowDown focuses ${all[1].domain}`, await until(() => focusedIs(siteRows.nth(1)), 4000));
    check(`ArrowDown selects ${all[1].domain} (aria-selected)`, await until(async () => (await siteRows.nth(1).getAttribute('aria-selected')) === 'true', 4000));
    check(`?site= is ${all[1].domain}'s id`, await until(async () => (await param()) === all[1].id, 4000), await param());
    check(`the preview shows ${all[1].url}`, await until(async () => (await prevUrl()) === all[1].url, 4000), await prevUrl().catch(() => ''));

    await p.keyboard.press('End');
    check(`End focuses and selects ${all[m - 1].domain}`, await until(async () => (await focusedIs(siteRows.nth(m - 1))) && (await siteRows.nth(m - 1).getAttribute('aria-selected')) === 'true' && (await param()) === all[m - 1].id, 4000));
    check(`the preview shows ${all[m - 1].url}`, await until(async () => (await prevUrl()) === all[m - 1].url, 4000));

    await p.keyboard.press('Home');
    check(`Home focuses and selects ${all[0].domain}`, await until(async () => (await focusedIs(siteRows.nth(0))) && (await siteRows.nth(0).getAttribute('aria-selected')) === 'true' && (await param()) === all[0].id, 4000));
    check(`the preview shows ${all[0].url}`, await until(async () => (await prevUrl()) === all[0].url, 4000));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
