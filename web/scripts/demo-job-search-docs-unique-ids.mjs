// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): documents added together get unique ids, so removing
// one no longer removes its twin (ids used to be Date.now() + the file name's length, which collided for
// equal-length names in one batch; jobs.ts removeDoc filters by id).
// The Job Search page has no route in the app, so this script mounts the real ProfileTab inside the signed-in page,
// the way demo-job-search-docs-keyboard.mjs does.
// 1. Pick two files at once with equal-length names (cv-en.pdf, cv-de.pdf).
// 2. The store holds 2 new docs with distinct ids.
// 3. Click "Remove cv-en.pdf": cv-de.pdf is still listed and still in the store.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-unique-ids.mjs  (the base URL comes from _base.mjs)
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
    if (!ProfileTab) return 'ProfileTab is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsu-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsu-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsu-profile');
  const drop = root.locator('.js-drop[role=button]');
  const row = (name) => root.locator('.js-doc', { hasText: name });
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => ({ id: d.id, name: d.name })); });

  check('the drop zone shows', await until(async () => (await drop.count()) === 1 && await drop.isVisible(), 8000));
  const before = await storeDocs();

  const [fc] = await Promise.all([
    p.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null),
    drop.click(),
  ]);
  check('clicking the drop zone opens the file chooser', !!fc);
  if (fc) {
    await fc.setFiles([
      { name: 'cv-en.pdf', mimeType: 'application/pdf', buffer: Buffer.from('demo cv-en') },
      { name: 'cv-de.pdf', mimeType: 'application/pdf', buffer: Buffer.from('demo cv-de') },
    ]);
    check('both rows are listed', await until(async () => (await row('cv-en.pdf').count()) === 1 && (await row('cv-de.pdf').count()) === 1, 8000));
    const after = await storeDocs();
    const beforeIds = new Set(before.map((d) => d.id));
    const added = after.filter((d) => !beforeIds.has(d.id));
    check('the store holds 2 new docs', added.length === 2, JSON.stringify(added));
    check('the 2 new docs have distinct ids', added.length === 2 && added[0].id !== added[1].id, JSON.stringify(added));
    check('all doc ids in the store are distinct', new Set(after.map((d) => d.id)).size === after.length);

    await root.getByRole('button', { name: 'Remove cv-en.pdf', exact: true }).click();
    check('cv-en.pdf is no longer listed', await until(async () => (await row('cv-en.pdf').count()) === 0, 8000));
    check('cv-de.pdf is still listed', await until(async () => (await row('cv-de.pdf').count()) === 1, 3000));
    const final = await storeDocs();
    check('the store no longer holds cv-en.pdf', !final.some((d) => d.name === 'cv-en.pdf'));
    check('the store still holds cv-de.pdf', final.some((d) => d.name === 'cv-de.pdf'), JSON.stringify(final.map((d) => d.name)));
    check('the other documents are untouched', final.length === before.length + 1, `${final.length} docs, want ${before.length + 1}`);
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
