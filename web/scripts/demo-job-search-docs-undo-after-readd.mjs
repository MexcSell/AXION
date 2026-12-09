// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): Undo on a "Removed <name>" toast must not list a document
// twice when the same file (same name and size, new id) was added again since it was removed (jobs.ts restoreDoc, M-342).
// The Job Search page has no route in the app, so this script mounts the real ProfileTab (and the real ToastStack, so the
// Undo button can be clicked) inside the signed-in page, the way demo-job-search-docs-remove-undo.mjs does.
// 1. Set readd-resume.pdf on the file input: it is listed once.
// 2. Remove it: a "Removed readd-resume.pdf" toast with Undo shows.
// 3. Set the same readd-resume.pdf again: it is listed once (new id).
// 4. Click Undo on the first "Removed" toast: still listed exactly once, and an info notice says it is already in
//    your documents.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-undo-after-readd.mjs  (the base URL comes from _base.mjs)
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
    const { useUI } = await import('/src/store/ui.ts');
    if (!ProfileTab) return 'ProfileTab is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    window.__jruToasts = [];
    const seen = new Set(useUI.getState().toasts.map((t) => t.id));
    useUI.subscribe((s) => { for (const t of s.toasts) if (!seen.has(t.id)) { seen.add(t.id); window.__jruToasts.push({ tone: t.tone, title: t.title, body: t.body ?? '' }); } });
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jru-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jru-profile', style: { flex: 1 } }, h(ProfileTab)), h('div', { id: 'jru-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jru-profile');
  const input = root.locator('input[type=file]');
  const NAME = 'readd-resume.pdf';
  const row = () => root.locator('.js-doc', { hasText: NAME });
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => ({ id: d.id, name: d.name, size: d.size })); });
  const toasts = () => p.evaluate(() => window.__jruToasts.slice());
  const clearToasts = () => p.evaluate(() => { window.__jruToasts.length = 0; });
  const file = () => ({ name: NAME, mimeType: 'application/pdf', buffer: Buffer.from('demo re-added resume') });

  check('the file input exists', await until(async () => (await input.count()) === 1, 8000));
  const before = await storeDocs();

  // 1. add the file
  await input.setInputFiles([file()]);
  check(`${NAME} is listed once`, await until(async () => (await row().count()) === 1, 8000));
  const first = (await storeDocs()).find((d) => d.name === NAME);
  check('the store holds it', !!first, JSON.stringify(await storeDocs()));

  // 2. remove it
  await root.getByRole('button', { name: `Remove ${NAME}`, exact: true }).click();
  check(`${NAME} is no longer listed`, await until(async () => (await row().count()) === 0, 4000));
  const removed = p.locator('#jru-toasts .toast', { hasText: `Removed ${NAME}` });
  check(`a toast "Removed ${NAME}" shows`, await until(async () => (await removed.count()) === 1, 3000));

  // 3. add the same file again (new id)
  await input.setInputFiles([file()]);
  check(`${NAME} is listed again`, await until(async () => (await row().count()) === 1, 3000));
  const second = (await storeDocs()).find((d) => d.name === NAME);
  check('the re-added document has a new id', !!second && !!first && second.id !== first.id, JSON.stringify({ first, second }));

  // 4. Undo on the first "Removed" toast
  await clearToasts();
  const undo = removed.getByRole('button', { name: 'Undo', exact: true });
  check('the "Removed" toast still has its Undo button', (await undo.count()) === 1);
  await undo.click();
  check('an "already in your documents" notice shows', await until(async () => (await toasts()).some((t) => t.tone === 'info' && /already in your documents/i.test(`${t.title} ${t.body}`)), 4000), JSON.stringify(await toasts()));
  await p.waitForTimeout(500);
  check(`${NAME} is listed exactly once`, (await row().count()) === 1, String(await row().count()));
  const after = await storeDocs();
  check('the store holds it exactly once', after.filter((d) => d.name === NAME).length === 1 && after.length === before.length + 1, JSON.stringify(after.map((d) => d.name)));
  check('the re-added copy is the one kept', after.some((d) => d.id === second?.id) && !after.some((d) => d.id === first?.id));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
