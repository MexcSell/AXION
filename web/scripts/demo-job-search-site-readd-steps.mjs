// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): removing a site also removes its investigation steps
// (jobs.ts removeSite returns them), so a re-added domain — which gets the same id s-<domain> — starts with only its new
// "Opened <domain>…" step. Undo (restoreSite) puts the removed steps back in time order.
// The Job Search page has no route in the app, so this script mounts the real SitesPane, Preview (which shows the
// "Investigation process" list) and ToastStack inside the signed-in page, the way demo-job-search-site-undo-after-readd.mjs does.
// 1. Add example.com, let a step appear (one simulation tick), remove it, re-add example.com: its step list shows only
//    the new "Opened example.com…" step, and the store holds no old step for it.
// 2. Remove a seeded site with steps and click Undo: its earlier steps are back, in time order.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-readd-steps.mjs  (the base URL comes from _base.mjs)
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
    const { SitesPane, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    if (!SitesPane || !Preview) return 'SitesPane or Preview is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    const h = pick(R, 'createElement');
    // shows the Preview of the site listed under the given domain (follows the store, so a re-added site is picked up)
    const Shown = ({ domain }) => {
      const site = useJobs((s) => s.sites.find((x) => x.domain === domain));
      return site ? h(Preview, { key: site.id, site }) : h('div', { 'data-jsr-none': '' }, 'not listed');
    };
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jsrShow = (domain) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })),
      h('div', { id: 'jsr-preview', style: { width: 700 } }, h(Shown, { domain })),
      h('div', { id: 'jsr-toasts' }, h(ToastStack)))));
    window.__jsrShow('');
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane and Preview are mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-sites');
  const rows = root.locator('.js-site');
  const row = (domain) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const shownSteps = p.locator('#jsr-preview .js-step');
  const show = (domain) => p.evaluate((d) => window.__jsrShow(d), domain);
  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, url: x.url })), steps: s.steps.map((x) => ({ at: x.at, siteId: x.siteId, kind: x.kind, text: x.text })) };
  });
  const tick = (id) => p.evaluate(async (id) => { const { useJobs } = await import('/src/store/jobs.ts'); useJobs.getState().tick(id); }, id);
  const removeRow = async (domain) => {
    await row(domain).hover();
    await row(domain).getByRole('button', { name: `Remove ${domain}`, exact: true }).click();
  };
  const addUrl = async (url) => {
    const input = root.getByLabel('Job site URL', { exact: true });
    await input.fill(url);
    await input.press('Enter');
  };

  check('the Job sites list shows rows', await until(async () => (await rows.count()) > 0, 8000));

  // 1. add example.com, let a step appear, remove it, re-add it
  const dom = 'example.com';
  await show(dom);
  await addUrl(dom);
  check(`${dom} is listed`, await until(async () => (await row(dom).count()) === 1, 8000));
  const first = (await state()).sites.find((s) => s.domain === dom);
  check('the store holds example.com', !!first);
  if (first) {
    await tick(first.id);
    check('example.com has more than one step after a tick', await until(async () => (await state()).steps.filter((x) => x.siteId === first.id).length > 1, 4000));
    check('its step list shows those steps', await until(async () => (await shownSteps.count()) > 1, 4000), String(await shownSteps.count()));
    const old = (await state()).steps.filter((x) => x.siteId === first.id);
    await p.waitForTimeout(20); // the re-added site's first step gets a later time
    await removeRow(dom);
    check(`${dom} is removed`, await until(async () => (await row(dom).count()) === 0, 8000));
    check('its steps are gone from the store', (await state()).steps.every((x) => x.siteId !== first.id), JSON.stringify((await state()).steps.filter((x) => x.siteId === first.id)));
    await addUrl('example.com');
    check(`${dom} is listed again`, await until(async () => (await row(dom).count()) === 1, 8000));
    const again = (await state()).sites.find((s) => s.domain === dom);
    check('the re-added site gets the same id (s-<domain>)', again?.id === first.id, `${again?.id} vs ${first.id}`);
    const mine = (await state()).steps.filter((x) => x.siteId === again?.id);
    check('the store holds exactly one step for the re-added site', mine.length === 1, JSON.stringify(mine));
    check('that step is the new "Opened example.com…" step', mine.length === 1 && mine[0].kind === 'open' && mine[0].text.startsWith('Opened example.com') && !old.some((o) => o.at === mine[0].at && o.text === mine[0].text), JSON.stringify(mine));
    check('its step list shows exactly one step', await until(async () => (await shownSteps.count()) === 1, 4000), String(await shownSteps.count()));
    const txt = (await shownSteps.first().textContent()) ?? '';
    check('the shown step is "Opened example.com…"', /Opened example\.com/.test(txt), txt);
  }

  // 2. remove a seeded site with steps and press Undo: its earlier steps are back
  const before = await state();
  const withSteps = before.sites.find((s) => s.domain !== dom && before.steps.filter((x) => x.siteId === s.id).length > 1) ?? before.sites.find((s) => s.domain !== dom && before.steps.some((x) => x.siteId === s.id));
  check('a listed site has steps', !!withSteps, JSON.stringify(before.sites.map((s) => s.domain)));
  if (withSteps) {
    const earlier = before.steps.filter((x) => x.siteId === withSteps.id);
    await show(withSteps.domain);
    check(`${withSteps.domain}'s step list shows its steps`, await until(async () => (await shownSteps.count()) === Math.min(14, earlier.length), 4000), String(await shownSteps.count()));
    await removeRow(withSteps.domain);
    check(`${withSteps.domain} is removed`, await until(async () => (await row(withSteps.domain).count()) === 0, 8000));
    check('its steps are gone from the store', (await state()).steps.every((x) => x.siteId !== withSteps.id));
    const t = p.locator('#jsr-toasts .toast', { hasText: `${withSteps.domain} removed` });
    check(`a toast "${withSteps.domain} removed" shows`, await until(async () => (await t.count()) === 1, 4000));
    await t.getByRole('button', { name: 'Undo', exact: true }).click();
    check(`Undo: ${withSteps.domain} is listed again`, await until(async () => (await row(withSteps.domain).count()) === 1, 8000));
    const back = (await state()).steps.filter((x) => x.siteId === withSteps.id);
    const sorted = [...earlier].sort((a, c) => a.at - c.at);
    check('Undo: its earlier steps are back, in time order', JSON.stringify(back) === JSON.stringify(sorted), JSON.stringify(back).slice(0, 300));
    check('Undo: its step list shows them again', await until(async () => (await shownSteps.count()) === Math.min(14, earlier.length), 4000), String(await shownSteps.count()));
    const other = (await state()).steps.filter((x) => x.siteId !== withSteps.id).length;
    check('Undo: other sites\' steps are untouched', other === before.steps.filter((x) => x.siteId !== withSteps.id).length);
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
