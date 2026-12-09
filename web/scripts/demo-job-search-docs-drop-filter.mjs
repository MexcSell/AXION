// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): files dropped on the Documents drop zone are filtered by
// the same accept list as the file picker (.pdf,.doc,.docx,.odt,.rtf,.txt,.md,image/*). Other files are skipped with an
// info toast naming them, and there is no "0 documents added" toast when every file is rejected.
// The Job Search page has no route in the app, so this script mounts the real ProfileTab inside the signed-in page,
// the way demo-job-search-docs-unique-ids.mjs does.
// 1. Drop resume-drop.pdf and archive-drop.zip together: only the pdf is listed, an info toast names archive-drop.zip,
//    and the success toast says "1 document added".
// 2. Drop only only-archive.zip: nothing is added and no success toast shows.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-drop-filter.mjs  (the base URL comes from _base.mjs)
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
    // record every toast (the store keeps only the last few and dismisses them after a few seconds)
    window.__jsfToasts = [];
    let seen = new Set(useUI.getState().toasts.map((t) => t.id));
    useUI.subscribe((s) => { for (const t of s.toasts) if (!seen.has(t.id)) { seen.add(t.id); window.__jsfToasts.push({ tone: t.tone, title: t.title, body: t.body ?? '' }); } });
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsf-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsf-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsf-profile');
  const drop = root.locator('.js-drop[role=button]');
  const row = (name) => root.locator('.js-doc', { hasText: name });
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => d.name); });
  const toasts = () => p.evaluate(() => window.__jsfToasts.slice());
  const clearToasts = () => p.evaluate(() => { window.__jsfToasts.length = 0; });
  const dropFiles = async (files) => {
    const dt = await p.evaluateHandle((files) => {
      const d = new DataTransfer();
      for (const f of files) d.items.add(new File([f.body], f.name, { type: f.type }));
      return d;
    }, files);
    await drop.dispatchEvent('dragover', { dataTransfer: dt });
    await drop.dispatchEvent('drop', { dataTransfer: dt });
    await dt.dispose();
  };

  check('the drop zone shows', await until(async () => (await drop.count()) === 1 && await drop.isVisible(), 8000));

  // 1. a pdf and a zip together
  const before = await storeDocs();
  await clearToasts();
  await dropFiles([
    { name: 'resume-drop.pdf', type: 'application/pdf', body: 'demo resume' },
    { name: 'archive-drop.zip', type: 'application/zip', body: 'demo zip' },
  ]);
  check('the dropped pdf is listed', await until(async () => (await row('resume-drop.pdf').count()) === 1, 8000));
  await p.waitForTimeout(500);
  check('the dropped zip is not listed', (await row('archive-drop.zip').count()) === 0);
  const after = await storeDocs();
  check('the store gained only the pdf', after.length === before.length + 1 && after.includes('resume-drop.pdf') && !after.includes('archive-drop.zip'), JSON.stringify(after));
  let ts = await toasts();
  check('an info toast names the skipped zip', ts.some((t) => t.tone === 'info' && (t.title + ' ' + t.body).includes('archive-drop.zip')), JSON.stringify(ts));
  const ok = ts.filter((t) => t.tone === 'success');
  check('one success toast says 1 document added', ok.length === 1 && ok[0].title === '1 document added', JSON.stringify(ok));

  // 2. only a zip
  const before2 = await storeDocs();
  await clearToasts();
  await dropFiles([{ name: 'only-archive.zip', type: 'application/zip', body: 'demo zip only' }]);
  check('an info toast names the skipped only-archive.zip', await until(async () => (await toasts()).some((t) => t.tone === 'info' && (t.title + ' ' + t.body).includes('only-archive.zip')), 8000), JSON.stringify(await toasts()));
  await p.waitForTimeout(500);
  check('the zip alone is not listed', (await row('only-archive.zip').count()) === 0);
  const after2 = await storeDocs();
  check('the store is unchanged after dropping only a zip', after2.length === before2.length && !after2.includes('only-archive.zip'), JSON.stringify(after2));
  ts = await toasts();
  check('no success toast after dropping only a zip', !ts.some((t) => t.tone === 'success'), JSON.stringify(ts));
  check('no "0 documents added" toast', !ts.some((t) => /^0 document/.test(t.title)), JSON.stringify(ts));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
