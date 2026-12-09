// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): Undo on a "<domain> removed" toast must not list a site
// twice when the same site was added again since it was removed; it shows an info toast "<domain> is already listed"
// instead (jobs.ts restoreSite returns false, like restoreDoc).
// The Job Search page has no route in the app, so this script mounts the real SitesPane (and the real ToastStack, so the
// Undo button can be clicked) inside the signed-in page, the way demo-job-search-site-undo.mjs does.
// 1. Plain Undo: remove the second site, click Undo: it is back at the same index, no "already listed" toast.
// 2. Remove it again, re-add the same URL through the form: it is listed once (new id).
// 3. Click Undo on the "removed" toast: still exactly one row and one store entry for that domain, and an
//    "already listed" info toast shows.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-undo-after-readd.mjs  (the base URL comes from _base.mjs)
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
    const { useUI } = await import('/src/store/ui.ts');
    if (!SitesPane) return 'SitesPane is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    window.__jsrToasts = [];
    const seen = new Set(useUI.getState().toasts.map((t) => t.id));
    useUI.subscribe((s) => { for (const t of s.toasts) if (!seen.has(t.id)) { seen.add(t.id); window.__jsrToasts.push({ tone: t.tone, title: t.title, body: t.body ?? '' }); } });
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })), h('div', { id: 'jsr-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-sites');
  const rows = root.locator('.js-site');
  const row = (domain) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain, url: x.url })), jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId })) };
  });
  const toasts = () => p.evaluate(() => window.__jsrToasts.slice());
  const clearToasts = () => p.evaluate(() => { window.__jsrToasts.length = 0; });
  const already = async () => (await toasts()).some((t) => t.tone === 'info' && /already listed/i.test(`${t.title} ${t.body}`));
  const removeRow = async (domain) => {
    await row(domain).hover();
    await row(domain).getByRole('button', { name: `Remove ${domain}`, exact: true }).click();
  };

  check('the Job sites list shows rows', await until(async () => (await rows.count()) > 0, 8000));
  const before = await state();
  check('the store has at least 2 sites', before.sites.length >= 2, JSON.stringify(before.sites.map((s) => s.domain)));
  const index = Math.min(1, before.sites.length - 1);
  const target = before.sites[index];
  if (target) {
    // 1. plain Undo restores the site in place
    await removeRow(target.domain);
    check(`${target.domain} is no longer listed`, await until(async () => (await row(target.domain).count()) === 0, 8000));
    const t1 = p.locator('#jsr-toasts .toast', { hasText: `${target.domain} removed` });
    check(`a toast "${target.domain} removed" shows`, await until(async () => (await t1.count()) === 1, 4000));
    await clearToasts();
    await t1.getByRole('button', { name: 'Undo', exact: true }).click();
    check(`plain Undo: ${target.domain} is listed again`, await until(async () => (await row(target.domain).count()) === 1, 8000));
    const back = await state();
    check('plain Undo: the site is back at the same index', back.sites[index]?.id === target.id, JSON.stringify(back.sites.map((s) => s.domain)));
    check('plain Undo: the whole site order is as before', JSON.stringify(back.sites) === JSON.stringify(before.sites));
    await p.waitForTimeout(300);
    check('plain Undo: no "already listed" toast', !(await already()), JSON.stringify(await toasts()));
    await until(async () => (await t1.count()) === 0, 4000);

    // 2. remove again, then re-add the same URL
    await removeRow(target.domain);
    check(`${target.domain} is removed again`, await until(async () => (await row(target.domain).count()) === 0, 8000));
    const t2 = p.locator('#jsr-toasts .toast', { hasText: `${target.domain} removed` });
    check(`a new toast "${target.domain} removed" shows`, await until(async () => (await t2.count()) === 1, 4000));
    const input = root.getByLabel('Job site URL', { exact: true });
    await input.fill(target.url);
    await input.press('Enter');
    check(`${target.domain} is listed again after re-adding it`, await until(async () => (await row(target.domain).count()) === 1, 8000));
    const readded = (await state()).sites.find((s) => s.domain === target.domain);
    check('the store holds the re-added site', !!readded, JSON.stringify((await state()).sites.map((s) => s.domain)));

    // 3. Undo on the "removed" toast does not duplicate it and says why
    await clearToasts();
    const undo = t2.getByRole('button', { name: 'Undo', exact: true });
    check('the "removed" toast still has its Undo button', (await undo.count()) === 1);
    await undo.click();
    check('an "already listed" info toast shows', await until(already, 4000), JSON.stringify(await toasts()));
    await p.waitForTimeout(500);
    check(`exactly one row for ${target.domain}`, (await row(target.domain).count()) === 1, String(await row(target.domain).count()));
    const after = await state();
    check('the store holds it exactly once', after.sites.filter((s) => s.domain === target.domain).length === 1 && after.sites.length === before.sites.length, JSON.stringify(after.sites.map((s) => s.domain)));
    check('the re-added site is the one kept', after.sites.some((s) => s.id === readded?.id) && (readded?.id === target.id || !after.sites.some((s) => s.id === target.id)));
    check('the removed site\'s old jobs were not brought back', readded?.id === target.id || after.jobs.filter((j) => j.siteId === target.id).length === 0);
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
