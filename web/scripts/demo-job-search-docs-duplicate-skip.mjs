// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): a file whose name and size match a document already
// listed (or another file in the same batch) is skipped with an info toast "N file(s) already added", not duplicated.
// The "added" toast counts only the new files.
// The Job Search page has no route in the app, so this script mounts the real ProfileTab inside the signed-in page,
// the way demo-job-search-docs-drop-filter.mjs does.
// 1. Set dup-resume.pdf on the file input: it is listed once, "1 document added".
// 2. Set the same dup-resume.pdf again: still one row, a "1 file already added" info toast, no success toast.
// 3. Set dup-other.pdf plus dup-other.pdf (same batch) plus dup-resume.pdf: only one dup-other.pdf row is added,
//    "1 document added" and "2 files already added".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-duplicate-skip.mjs  (the base URL comes from _base.mjs)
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
    const { useUI } = await import('/src/store/ui.ts');
    if (!ProfileTab) return 'ProfileTab is not exported';
    window.__jsdToasts = [];
    const seen = new Set(useUI.getState().toasts.map((t) => t.id));
    useUI.subscribe((s) => { for (const t of s.toasts) if (!seen.has(t.id)) { seen.add(t.id); window.__jsdToasts.push({ tone: t.tone, title: t.title, body: t.body ?? '' }); } });
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsd-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsd-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsd-profile');
  const input = root.locator('input[type=file]');
  const row = (name) => root.locator('.js-doc', { hasText: name });
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => d.name); });
  const toasts = () => p.evaluate(() => window.__jsdToasts.slice());
  const clearToasts = () => p.evaluate(() => { window.__jsdToasts.length = 0; });
  const file = (name, body) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(body) });
  const resume = () => file('dup-resume.pdf', 'demo duplicate resume');
  const other = () => file('dup-other.pdf', 'demo other document');

  check('the file input exists', await until(async () => (await input.count()) === 1, 8000));

  // 1. first add
  const before = await storeDocs();
  await clearToasts();
  await input.setInputFiles([resume()]);
  check('dup-resume.pdf is listed once', await until(async () => (await row('dup-resume.pdf').count()) === 1, 8000));
  check('"1 document added" shows', await until(async () => (await toasts()).some((t) => t.tone === 'success' && t.title === '1 document added'), 5000), JSON.stringify(await toasts()));

  // 2. the same file again
  await clearToasts();
  await input.setInputFiles([resume()]);
  check('a "1 file already added" notice appears', await until(async () => (await toasts()).some((t) => t.tone === 'info' && t.title === '1 file already added' && t.body.includes('dup-resume.pdf')), 8000), JSON.stringify(await toasts()));
  await p.waitForTimeout(500);
  check('the list still shows one dup-resume.pdf', (await row('dup-resume.pdf').count()) === 1);
  let docs = await storeDocs();
  check('the store holds dup-resume.pdf once', docs.filter((n) => n === 'dup-resume.pdf').length === 1 && docs.length === before.length + 1, JSON.stringify(docs));
  check('no success toast for the duplicate', !(await toasts()).some((t) => t.tone === 'success'), JSON.stringify(await toasts()));

  // 3. a different file still works; duplicates in the same batch are skipped too
  await clearToasts();
  await input.setInputFiles([other(), other(), resume()]);
  check('dup-other.pdf is listed once', await until(async () => (await row('dup-other.pdf').count()) === 1, 8000));
  await p.waitForTimeout(500);
  check('dup-other.pdf is not listed twice', (await row('dup-other.pdf').count()) === 1);
  docs = await storeDocs();
  check('the store gained only dup-other.pdf', docs.length === before.length + 2 && docs.filter((n) => n === 'dup-other.pdf').length === 1, JSON.stringify(docs));
  const ts = await toasts();
  check('the added toast counts only the new file', ts.filter((t) => t.tone === 'success').length === 1 && ts.some((t) => t.tone === 'success' && t.title === '1 document added'), JSON.stringify(ts));
  check('a "2 files already added" notice appears', ts.some((t) => t.tone === 'info' && t.title === '2 files already added'), JSON.stringify(ts));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
