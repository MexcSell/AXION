// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): removing a document keeps keyboard focus in the list.
// After a Remove, focus moves to the next document's Remove button (or the previous one if it was the last); when no
// documents are left, it moves to the "Add documents" drop zone, never to <body>.
// The Job Search page has no route in the app, so this script mounts the real ProfileTab inside the signed-in page,
// the way demo-job-search-docs-keyboard.mjs does.
// 1. Add 3 documents through the drop zone's file chooser.
// 2. Focus "Remove <2nd>" and press Enter with the keyboard: document.activeElement is "Remove <3rd>".
// 3. Keep pressing Enter on the focused Remove button until no documents are left: each time focus is on a Remove
//    button, and at the end it is on the "Add documents" drop zone.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-docs-remove-focus.mjs  (the base URL comes from _base.mjs)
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
    host.id = 'jsf-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'jsf-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsf-profile');
  const drop = root.locator('.js-drop[role=button]');
  const storeDocs = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.docs.map((d) => d.name); });
  const active = () => p.evaluate(() => {
    const a = document.activeElement;
    return { tag: a?.tagName?.toLowerCase() ?? null, label: a?.getAttribute?.('aria-label') ?? null, inProfile: !!a?.closest?.('#jsf-profile'), isDrop: !!a?.matches?.('#jsf-profile .js-drop'), isBody: a === document.body };
  });

  check('the drop zone shows', await until(async () => (await drop.count()) === 1 && await drop.isVisible(), 8000));

  // 1. add 3 documents
  const names = ['focus-alpha.txt', 'focus-bravo.txt', 'focus-charlie.txt'];
  const [fc] = await Promise.all([p.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null), drop.click()]);
  check('the drop zone opens the file chooser', !!fc);
  if (fc) await fc.setFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(`demo ${name}`) })));
  check('the 3 documents are listed', await until(async () => {
    for (const n of names) if ((await root.locator('.js-doc', { hasText: n }).count()) !== 1) return false;
    return true;
  }, 8000));
  const docs = await storeDocs();
  const i2 = docs.indexOf(names[1]);
  check('the 3rd document follows the 2nd in the list', i2 >= 0 && docs[i2 + 1] === names[2], JSON.stringify(docs));

  // 2. keyboard Remove on the 2nd → focus on "Remove <3rd>"
  const rm2 = root.getByRole('button', { name: `Remove ${names[1]}`, exact: true });
  await rm2.focus();
  const a0 = await active();
  check(`"Remove ${names[1]}" has focus before Enter`, a0.label === `Remove ${names[1]}`, JSON.stringify(a0));
  await p.keyboard.press('Enter');
  check(`${names[1]} is removed`, await until(async () => !(await storeDocs()).includes(names[1]), 8000));
  const a1 = await active();
  check(`focus moves to "Remove ${names[2]}"`, a1.tag === 'button' && a1.label === `Remove ${names[2]}`, JSON.stringify(a1));

  // 3. remove the rest with the keyboard; focus stays on a Remove button, then lands on the drop zone
  let left = (await storeDocs()).length;
  for (let guard = 0; left > 0 && guard < 50; guard++) {
    const a = await active();
    if (!(a.tag === 'button' && a.inProfile && a.label?.startsWith('Remove '))) { check(`focus is on a Remove button with ${left} document(s) left`, false, JSON.stringify(a)); break; }
    await p.keyboard.press('Enter');
    const want = left - 1;
    if (!(await until(async () => (await storeDocs()).length === want, 8000))) { check(`Enter on "${a.label}" removes it`, false); break; }
    left = want;
  }
  check('every document is removed', left === 0, `${left} left`);
  const aEnd = await active();
  check('focus ends on the "Add documents" drop zone', aEnd.isDrop && aEnd.label === 'Add documents', JSON.stringify(aEnd));
  check('focus is not on <body>', !aEnd.isBody, JSON.stringify(aEnd));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
