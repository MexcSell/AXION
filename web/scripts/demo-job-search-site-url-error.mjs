// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): when Add site is rejected, the "Job site URL" input is
// marked aria-invalid=true, its aria-describedby names the error's id, and focus goes back to the input. Typing clears both.
// The Job Search page has no route in the app, so this script mounts the real SitesPane inside the signed-in page,
// the way demo-job-search-site-remove-focus.mjs does.
// 1. Type "not a url" and click "Add site and start searching": the error says "Enter a valid site address", the input has
//    aria-invalid=true, aria-describedby names the error's id, and focus is on the input.
// 2. Type one character: aria-invalid, aria-describedby and the error are gone.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-url-error.mjs  (the base URL comes from _base.mjs)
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
    if (!SitesPane) return 'SitesPane is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-sites');
  const input = root.getByRole('textbox', { name: 'Job site URL', exact: true });
  const submit = root.getByRole('button', { name: 'Add site and start searching', exact: true });
  const alert = root.locator('[role=alert]');
  const focusedIsInput = () => p.evaluate(() => { const a = document.activeElement; return a?.tagName === 'INPUT' && a.getAttribute('aria-label') === 'Job site URL'; });

  check('the "Job site URL" input shows', await until(async () => (await input.count()) === 1 && await input.isVisible(), 8000));
  check('the input is not marked invalid at first', (await input.getAttribute('aria-invalid')) !== 'true');
  check('no error at first', (await alert.count()) === 0);

  // 1. a rejected address
  await input.fill('not a url');
  check('Add site is enabled', await until(async () => await submit.isEnabled(), 4000));
  await submit.click();
  check('the error shows', await until(async () => (await alert.count()) === 1 && await alert.isVisible(), 4000));
  const text = (await alert.textContent().catch(() => '')) ?? '';
  check('the error says "Enter a valid site address"', text.includes('Enter a valid site address'), JSON.stringify(text));
  check('the input has aria-invalid=true', await until(async () => (await input.getAttribute('aria-invalid')) === 'true', 4000));
  const errId = await alert.getAttribute('id').catch(() => null);
  const describedBy = await input.getAttribute('aria-describedby');
  check('aria-describedby names the error\'s id', !!errId && (describedBy ?? '').split(/\s+/).includes(errId), JSON.stringify({ errId, describedBy }));
  check('focus is back on the input', await until(focusedIsInput, 4000));

  // 2. typing one character clears it
  await input.press('End');
  await p.keyboard.type('x');
  check('the input keeps the typed text', (await input.inputValue()) === 'not a urlx', JSON.stringify(await input.inputValue()));
  check('typing removes aria-invalid', await until(async () => (await input.getAttribute('aria-invalid')) !== 'true', 4000));
  check('typing clears aria-describedby', await until(async () => !(await input.getAttribute('aria-describedby')), 4000));
  check('typing removes the error', await until(async () => (await alert.count()) === 0, 4000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
