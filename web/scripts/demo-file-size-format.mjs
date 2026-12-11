// One file-size format everywhere (web/src/lib/format.ts fmtSize): at least '1 KB', whole KB below 1 MiB, 'x.x MB' from 1 MiB.
// 1. fmtSize itself: 0 / 100 / 1024 / 182000 / 2400000 / 1 MiB bytes.
// 2. Job Search › Profile (the real ProfileTab, mounted inside the signed-in page the way demo-job-search-docs-unique-ids.mjs
//    does, since Job Search has no route): the seeded portfolio.pdf reads '2.3 MB' (it read '2344 KB') and resume-2026.pdf '178 KB'.
// 3. Add mission dialog (DL-01): a 100-byte file attached through the file input shows '1 KB', not '0 KB'.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-file-size-format.mjs  (the base URL comes from _base.mjs)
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

  // ------------------------------------------------------------ 1. the helper
  const sizes = await p.evaluate(async () => {
    const { fmtSize } = await import('/src/lib/format.ts');
    if (typeof fmtSize !== 'function') return null;
    return [0, 100, 1024, 182000, 1048575, 1048576, 2400000].map((n) => fmtSize(n));
  }).catch((e) => String(e));
  const want = ['1 KB', '1 KB', '1 KB', '178 KB', '1024 KB', '1.0 MB', '2.3 MB'];
  check('fmtSize is exported from lib/format.ts and formats sizes', JSON.stringify(sizes) === JSON.stringify(want), JSON.stringify(sizes));

  // ------------------------------------------------------------ 2. Job Search › Profile documents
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
    if (!ProfileTab) return 'ProfileTab is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'fsf-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__fsfUnmount = () => { root.unmount(); host.remove(); };
    root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'fsf-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const prof = p.locator('#fsf-profile');
  const row = (name) => prof.locator('.js-doc', { hasText: name });
  check('portfolio.pdf is listed', await until(async () => (await row('portfolio.pdf').count()) === 1, 8000));
  const portfolio = (await row('portfolio.pdf').count()) ? (await row('portfolio.pdf').innerText()).replace(/\s+/g, ' ') : '';
  check('portfolio.pdf reads 2.3 MB', /\b2\.3 MB\b/.test(portfolio), portfolio.slice(0, 120));
  check('portfolio.pdf no longer reads 2344 KB', !/2344 KB/.test(portfolio), portfolio.slice(0, 120));
  const resume = (await row('resume-2026.pdf').count()) ? (await row('resume-2026.pdf').innerText()).replace(/\s+/g, ' ') : '';
  check('resume-2026.pdf reads 178 KB', /\b178 KB\b/.test(resume), resume.slice(0, 120));
  await p.evaluate(() => window.__fsfUnmount?.()).catch(() => {});

  // ------------------------------------------------------------ 3. Add mission: a 100-byte file shows 1 KB
  check('test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog), 15000));
  await p.evaluate(() => window.__axion.openDialog('mission-create', {}));
  const dialog = p.locator('[data-dialog="DL-01"]').first();
  await dialog.waitFor({ timeout: 8000 });
  await dialog.locator('input[type=file]').first().setInputFiles([{ name: 'tiny-note.txt', mimeType: 'text/plain', buffer: Buffer.alloc(100, 'a') }]);
  const card = dialog.locator('.ma-file-meta', { hasText: 'tiny-note.txt' });
  check('the 100-byte file is attached', await until(async () => (await card.count()) === 1, 8000));
  const cardText = (await card.count()) ? (await card.innerText()).replace(/\s+/g, ' ') : '';
  check('the 100-byte file shows 1 KB', /\b1 KB\b/.test(cardText), cardText);
  check('the 100-byte file does not show 0 KB', !/\b0 KB\b/.test(cardText), cardText);
  await dialog.getByRole('button', { name: 'Cancel' }).click().catch(() => {});

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
