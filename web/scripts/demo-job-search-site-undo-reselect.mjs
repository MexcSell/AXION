// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): Undo on a removed site that was the selected one selects it again.
// Removing the selected site moves the selection to the next row (M-377); Undo in the "<domain> removed" toast puts the site back
// and (new) calls onSel with its id, so ?site= and the preview show the restored site. A site that was not selected keeps
// today's behaviour: Undo restores it and the selection stays as it is.
// The Job Search page has no route in the app, so this script mounts the real SitesPane, Preview and ToastStack inside the
// signed-in page under a MemoryRouter, wired to ?site= the way Investigate does (sites.find(?site=) ?? sites[0], setSel sets ?site=).
// 1. Click the freelancer.com row: ?site= is its id and the preview URL bar shows freelancer.com.
// 2. Remove freelancer.com: ?site= moves to another site. Click Undo: ?site= is freelancer.com's id again, the preview URL bar shows it.
// 3. Remove upwork.com (not selected), click Undo: upwork.com is listed again and ?site= and the preview still show freelancer.com.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-undo-reselect.mjs  (the base URL comes from _base.mjs)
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
    const useSearchParams = pick(RR, 'useSearchParams');
    // the same selection wiring as Investigate: ?site= names the selected site, an unknown one falls back to the first
    function Harness() {
      const sites = useJobs((s) => s.sites);
      const [sp, setSp] = useSearchParams();
      const sel = sites.find((s) => s.id === sp.get('site')) ?? sites[0];
      const setSel = (id) => setSp((q) => { const n = new URLSearchParams(q); n.set('site', id); return n; }, { replace: true });
      window.__jsrsSite = sp.get('site');
      return h('div', { style: { display: 'flex', gap: 12 } },
        h('div', { id: 'jsrs-sites', style: { width: 320 } }, h(SitesPane, { sel, onSel: setSel })),
        h('div', { id: 'jsrs-preview', style: { width: 640 } }, sel ? h(Preview, { site: sel }) : null));
    }
    const host = document.createElement('div');
    host.id = 'jsrs-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h(Harness), h('div', { id: 'jsrs-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane and Preview are mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsrs-sites');
  const rows = root.locator('.js-site[role=option]');
  const row = (d) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(d)}$`) }) });
  const siteParam = () => p.evaluate(() => window.__jsrsSite ?? null);
  const urlBar = () => p.locator('#jsrs-preview .js-url').first().textContent().catch(() => null);
  const sites = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().sites.map((s) => ({ id: s.id, domain: s.domain })); });
  const removeAndUndo = async (domain) => {
    await row(domain).hover();
    await row(domain).getByRole('button', { name: `Remove ${domain}`, exact: true }).click();
    check(`${domain} is removed`, await until(async () => (await row(domain).count()) === 0, 8000));
    const t = p.locator('#jsrs-toasts .toast', { hasText: `${domain} removed` });
    check(`a toast "${domain} removed" shows`, await until(async () => (await t.count()) === 1 && await t.isVisible(), 4000));
    return t.getByRole('button', { name: 'Undo', exact: true });
  };

  check('the Job sites list shows rows', await until(async () => (await rows.count()) > 0, 8000));
  const start = await sites();
  const fl = start.find((s) => s.domain === 'freelancer.com');
  const other = start.find((s) => s.domain !== 'freelancer.com');
  check('freelancer.com and another site are listed', !!fl && !!other, JSON.stringify(start.map((s) => s.domain)));

  if (fl && other) {
    // 1. select freelancer.com
    await row(fl.domain).click();
    check('?site= is freelancer.com\'s id after selecting it', await until(async () => (await siteParam()) === fl.id, 4000), String(await siteParam()));
    check('the preview URL bar shows freelancer.com', await until(async () => ((await urlBar()) ?? '').includes('freelancer.com'), 4000), String(await urlBar()));

    // 2. remove the selected site, then Undo
    const undo = await removeAndUndo(fl.domain);
    check('the selection moved off freelancer.com', await until(async () => { const s = await siteParam(); return !!s && s !== fl.id; }, 4000), String(await siteParam()));
    check('the Undo button shows', (await undo.count()) === 1);
    await undo.click();
    check('freelancer.com is listed again', await until(async () => (await row(fl.domain).count()) === 1, 8000));
    check('?site= is freelancer.com\'s id again after Undo', await until(async () => (await siteParam()) === fl.id, 4000), String(await siteParam()));
    check('the preview URL bar shows freelancer.com again', await until(async () => ((await urlBar()) ?? '').includes('freelancer.com'), 4000), String(await urlBar()));
    check('freelancer.com\'s row shows as selected', await until(async () => (await row(fl.domain).getAttribute('aria-selected')) === 'true', 4000));

    // 3. remove a site that is not selected, then Undo: the selection does not change
    const undo2 = await removeAndUndo(other.domain);
    check(`?site= stays freelancer.com's id after removing ${other.domain}`, (await siteParam()) === fl.id, String(await siteParam()));
    await undo2.click();
    check(`${other.domain} is listed again`, await until(async () => (await row(other.domain).count()) === 1, 8000));
    await new Promise((r) => setTimeout(r, 300));
    check(`?site= stays freelancer.com's id after the Undo of ${other.domain}`, (await siteParam()) === fl.id, String(await siteParam()));
    check('the preview URL bar still shows freelancer.com', ((await urlBar()) ?? '').includes('freelancer.com'), String(await urlBar()));
    check(`${other.domain}'s row is not selected`, (await row(other.domain).getAttribute('aria-selected')) === 'false');
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
