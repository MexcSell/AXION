// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): removing the selected job site selects the row focus moves to.
// SitesPane.remove calls onSel(next.id) for the same next row that gets focus when the removed site is the selected one,
// so ?site= never names a removed site; removing a site that is not selected does not call onSel.
// The Job Search page has no route in the app, so this script mounts the real SitesPane inside the signed-in page,
// the way demo-job-search-site-remove-focus.mjs does, with an onSel spy and a sel prop it controls.
// 1. Make sure at least 3 sites are listed (adds some through the "Job site URL" form if needed).
// 2. Re-render with sel = the middle site, clear the spy, press Enter on "Remove <middle>":
//    onSel is called once with the next site's id, and that site's row has focus.
// 3. Re-render with sel = that next site, clear the spy, press Enter on "Remove <first site>": onSel is not called.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-remove-selected-site.mjs  (the base URL comes from _base.mjs)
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
    const { useJobs } = await import('/src/store/jobs.ts');
    if (!SitesPane) return 'SitesPane is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jsrSel = [];
    const onSel = (id) => { window.__jsrSel.push(id); };
    window.__jsrRender = (selId) => {
      const sel = selId ? useJobs.getState().sites.find((s) => s.id === selId) : undefined;
      root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
        h('div', { id: 'jsr-sites', style: { width: 320 } }, h(SitesPane, { sel, onSel })), h('div', { id: 'jsr-toasts' }, h(ToastStack)))));
    };
    window.__jsrRender(undefined);
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-sites');
  const urlInput = root.getByRole('textbox', { name: 'Job site URL', exact: true });
  const sites = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().sites.map((s) => ({ id: s.id, domain: s.domain })); });
  const spy = () => p.evaluate(() => [...window.__jsrSel]);
  const select = (id) => p.evaluate((id) => { window.__jsrRender(id); window.__jsrSel = []; }, id);
  const rowOf = (d) => root.locator('.js-site[role=option]').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(d)}$`) }) });
  const active = () => p.evaluate(() => {
    const a = document.activeElement;
    const row = a?.matches?.('#jsr-sites .js-site[role=option]') ? a : null;
    return { label: a?.getAttribute?.('aria-label') ?? null, rowDomain: row ? (row.querySelector('b')?.textContent ?? null) : null };
  });

  check('the "Job site URL" input shows', await until(async () => (await urlInput.count()) === 1 && await urlInput.isVisible(), 8000));

  // 1. at least 3 sites
  for (const d of ['selrm-one.example', 'selrm-two.example', 'selrm-three.example']) {
    if ((await sites()).length >= 3) break;
    await urlInput.fill(d);
    await urlInput.press('Enter');
    await until(async () => (await sites()).some((s) => s.domain === d), 4000);
  }
  const start = await sites();
  check('at least 3 sites are listed', start.length >= 3, JSON.stringify(start.map((s) => s.domain)));

  if (start.length >= 3) {
    const [first, mid, next] = start;

    // 2. the selected (middle) site is removed: onSel(next.id), and focus on next's row
    await select(mid.id);
    check(`${mid.domain} shows as selected`, await until(async () => (await rowOf(mid.domain).getAttribute('aria-selected')) === 'true', 4000));
    await rowOf(mid.domain).focus();
    const rm = root.getByRole('button', { name: `Remove ${mid.domain}`, exact: true });
    await rm.focus();
    const a0 = await active();
    check(`"Remove ${mid.domain}" has focus before Enter`, a0.label === `Remove ${mid.domain}`, JSON.stringify(a0));
    await p.keyboard.press('Enter');
    check(`${mid.domain} is removed`, await until(async () => !(await sites()).some((s) => s.id === mid.id), 8000));
    const calls = await spy();
    check(`onSel is called once with ${next.domain}'s id`, calls.length === 1 && calls[0] === next.id, JSON.stringify(calls));
    const a1 = await active();
    check(`focus is on the row of ${next.domain}`, a1.rowDomain === next.domain, JSON.stringify(a1));

    // 3. an unselected site is removed: onSel is not called
    await select(next.id);
    check(`${next.domain} shows as selected`, await until(async () => (await rowOf(next.domain).getAttribute('aria-selected')) === 'true', 4000));
    await rowOf(first.domain).focus();
    await root.getByRole('button', { name: `Remove ${first.domain}`, exact: true }).focus();
    await p.keyboard.press('Enter');
    check(`${first.domain} is removed`, await until(async () => !(await sites()).some((s) => s.id === first.id), 8000));
    await new Promise((r) => setTimeout(r, 300));
    const calls2 = await spy();
    check('removing an unselected site does not call onSel', calls2.length === 0, JSON.stringify(calls2));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
