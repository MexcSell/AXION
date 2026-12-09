// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): removing a job site keeps keyboard focus in the sites pane.
// After a Remove, focus moves to the next site's row (or the previous one if it was the last); when no sites are left,
// it moves to the "Job site URL" input, never to <body>. The Undo toast still shows.
// The Job Search page has no route in the app, so this script mounts the real SitesPane (and the real ToastStack) inside
// the signed-in page, the way demo-job-search-site-undo.mjs does.
// 1. Make sure at least 3 sites are listed (adds some through the "Job site URL" form if needed).
// 2. Focus "Remove <middle site>" and press Enter: document.activeElement is the next site's row; an Undo toast shows.
// 3. Remove every remaining site with the keyboard (focus the Remove button of the focused row, press Enter): each time
//    focus lands on a site row, and at the end on the "Job site URL" input.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-remove-focus.mjs  (the base URL comes from _base.mjs)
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
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })), h('div', { id: 'jsr-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-sites');
  const urlInput = root.getByRole('textbox', { name: 'Job site URL', exact: true });
  const domains = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().sites.map((s) => s.domain); });
  const active = () => p.evaluate(() => {
    const a = document.activeElement;
    const row = a?.matches?.('#jsr-sites .js-site[role=option]') ? a : null;
    return {
      tag: a?.tagName?.toLowerCase() ?? null, label: a?.getAttribute?.('aria-label') ?? null, isBody: a === document.body,
      rowDomain: row ? (row.querySelector('b')?.textContent ?? null) : null,
    };
  });

  check('the "Job site URL" input shows', await until(async () => (await urlInput.count()) === 1 && await urlInput.isVisible(), 8000));

  // 1. at least 3 sites
  for (const d of ['focus-one.example', 'focus-two.example', 'focus-three.example']) {
    if ((await domains()).length >= 3) break;
    await urlInput.fill(d);
    await urlInput.press('Enter');
    await until(async () => (await domains()).includes(d), 4000);
  }
  const start = await domains();
  check('at least 3 sites are listed', start.length >= 3, JSON.stringify(start));

  // 2. keyboard Remove on a middle site → focus on the next site's row
  if (start.length >= 3) {
    const mid = start[1], next = start[2];
    // the row's buttons show on :focus-within, so a keyboard user reaches the row first, then its Remove button
    await root.locator('.js-site[role=option]').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(mid)}$`) }) }).focus();
    const rm = root.getByRole('button', { name: `Remove ${mid}`, exact: true });
    await rm.focus();
    const a0 = await active();
    check(`"Remove ${mid}" has focus before Enter`, a0.label === `Remove ${mid}`, JSON.stringify(a0));
    await p.keyboard.press('Enter');
    check(`${mid} is removed`, await until(async () => !(await domains()).includes(mid), 8000));
    const a1 = await active();
    check(`focus moves to the row of ${next}`, a1.rowDomain === next, JSON.stringify(a1));
    const t = p.locator('#jsr-toasts .toast', { hasText: `${mid} removed` });
    check(`the "${mid} removed" toast shows with Undo`, await until(async () => (await t.count()) === 1 && (await t.getByRole('button', { name: 'Undo', exact: true }).count()) === 1, 4000));
  }

  // 3. remove the rest with the keyboard; focus stays on a site row, then lands on the URL input
  let left = (await domains()).length;
  for (let guard = 0; left > 0 && guard < 50; guard++) {
    const a = await active();
    if (!a.rowDomain) { check(`focus is on a site row with ${left} site(s) left`, false, JSON.stringify(a)); break; }
    await root.getByRole('button', { name: `Remove ${a.rowDomain}`, exact: true }).focus();
    await p.keyboard.press('Enter');
    const want = left - 1;
    if (!(await until(async () => (await domains()).length === want, 8000))) { check(`Enter on "Remove ${a.rowDomain}" removes it`, false); break; }
    left = want;
  }
  check('every site is removed', left === 0, `${left} left`);
  const aEnd = await active();
  check('focus ends on the "Job site URL" input', aEnd.tag === 'input' && aEnd.label === 'Job site URL', JSON.stringify(aEnd));
  check('focus is not on <body>', !aEnd.isBody, JSON.stringify(aEnd));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
