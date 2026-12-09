// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): removing a document shows a "Removed <name>" toast with
// an Undo action; Undo puts the same document (same id, name and size) back at its old position (jobs.ts restoreDoc).
// The Job Search page has no route in the app, so this script mounts the real ProfileTab (and the real ToastStack, so the
// toast is not hidden under the harness) inside the signed-in page, the way demo-job-search-docs-keyboard.mjs does.
// 1. Read the first document in the store (index 0) and click its Remove button.
// 2. It is gone from the list and the store; a toast "Removed <name>" with an Undo button shows.
// 3. Click Undo: the document is back at index 0 with the same id, name and size, and the list shows it again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-remove-undo.mjs  (the base URL comes from _base.mjs)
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
    const { ProfileTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!ProfileTab) return 'ProfileTab is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-profile', style: { flex: 1 } }, h(ProfileTab)), h('div', { id: 'jsr-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-profile');
  const row = (name) => root.locator('.js-doc', { hasText: name });
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => ({ id: d.id, name: d.name, size: d.size })); });

  check('the Documents list shows rows', await until(async () => (await root.locator('.js-doc').count()) > 0, 8000));
  const before = await storeDocs();
  check('the store has at least 2 documents', before.length >= 2, JSON.stringify(before.map((d) => d.name)));
  const index = 0;
  const target = before[index];
  if (target) {
    await root.getByRole('button', { name: `Remove ${target.name}`, exact: true }).click();
    check(`${target.name} is no longer listed`, await until(async () => (await row(target.name).count()) === 0, 8000));
    const mid = await storeDocs();
    check('the store no longer holds it', !mid.some((d) => d.id === target.id) && mid.length === before.length - 1, JSON.stringify(mid.map((d) => d.name)));

    const t = p.locator('#jsr-toasts .toast', { hasText: `Removed ${target.name}` });
    check(`a toast "Removed ${target.name}" shows`, await until(async () => (await t.count()) === 1 && await t.isVisible(), 4000));
    const undo = t.getByRole('button', { name: 'Undo', exact: true });
    check('the toast has an Undo button', (await undo.count()) === 1);
    await undo.click();

    check(`${target.name} is listed again`, await until(async () => (await row(target.name).count()) === 1, 8000));
    const after = await storeDocs();
    check('the store has the same number of documents again', after.length === before.length, `${after.length}, want ${before.length}`);
    const back = after[index];
    check('the document is back at the same index', back?.id === target.id, JSON.stringify(after.map((d) => d.name)));
    check('with the same name and size', back?.name === target.name && back?.size === target.size, JSON.stringify(back));
    check('the whole order is as before', JSON.stringify(after) === JSON.stringify(before));
    const firstRow = await root.locator('.js-doc').first().locator('b').textContent().catch(() => null);
    check('the first row in the list shows it', firstRow === target.name, String(firstRow));
    check('the toast closes after Undo', await until(async () => (await t.count()) === 0, 4000));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
