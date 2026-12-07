// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): the "Add documents" drop zone (role=button, tabIndex=0)
// opens the file picker with Enter and Space, not only with a click.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real ProfileTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-no-match.mjs mounts JobsTab. The jobs store starts with its demo seed documents.
// 1. Tab from the Headline field to the "Add documents" drop zone.
// 2. Press Enter: the file chooser opens; choosing a file adds a row to the Documents list.
// 3. Press Space: the file chooser opens again; choosing a file adds another row.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-keyboard.mjs  (the base URL comes from _base.mjs)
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

  // the dependency URLs the app itself uses (same module instances as the running app)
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
    host.id = 'jsd-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsd-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsd-profile');
  const drop = root.locator('.js-drop[role=button]');
  const docRows = root.locator('.js-doc');
  const headline = root.getByLabel('Headline', { exact: true });
  const dropFocused = () => p.evaluate(() => !!document.activeElement?.matches?.('#jsd-profile .js-drop'));
  const tabToDrop = async () => {
    await headline.focus();
    for (let i = 0; i < 25; i++) { if (await dropFocused()) return true; await p.keyboard.press('Tab'); }
    return dropFocused();
  };
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => d.name); });

  check('the drop zone shows', await until(async () => (await drop.count()) === 1 && await drop.isVisible(), 8000));
  check('the Documents list shows rows', await until(async () => (await docRows.count()) > 0, 8000), `${await docRows.count()} rows`);

  const pressAndChoose = async (key, name, mimeType) => {
    const before = await docRows.count();
    check(`Tab reaches the "Add documents" drop zone (before ${key})`, await tabToDrop());
    const [fc] = await Promise.all([
      p.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null),
      p.keyboard.press(key),
    ]);
    check(`${key} opens the file chooser`, !!fc);
    if (!fc) return;
    await fc.setFiles({ name, mimeType, buffer: Buffer.from(`demo ${name}`) });
    check(`choosing a file after ${key} adds a row`, await until(async () => (await docRows.count()) === before + 1, 8000), `${await docRows.count()} rows, want ${before + 1}`);
    check(`the new row is named ${name}`, await until(async () => (await root.locator('.js-doc', { hasText: name }).count()) === 1, 8000));
    check(`the store holds ${name}`, (await storeDocs()).includes(name));
  };

  await pressAndChoose('Enter', 'cover-letter.txt', 'text/plain');
  await pressAndChoose('Space', 'certificate-2026.pdf', 'application/pdf');

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
