// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): Save profile stores the trimmed headline and also trims the
// headline in the form, so the form matches what was saved and Save profile and Undo turn off.
// The Job Search page has no route in the app, so this script mounts the real ProfileTab inside the signed-in page,
// the way demo-job-search-docs-remove-undo.mjs does.
// 1. Type a headline with a trailing space: Save profile and Undo turn on.
// 2. Click Save profile: the store holds the trimmed headline, the input shows the trimmed text,
//    and Save profile and Undo are both disabled.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-profile-save-trim.mjs  (the base URL comes from _base.mjs)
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
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-profile');
  const input = root.getByRole('textbox', { name: 'Headline', exact: true });
  const save = root.getByRole('button', { name: 'Save profile', exact: true });
  const undo = root.getByRole('button', { name: 'Undo', exact: true });
  const storeHeadline = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().profile.headline; });

  check('the Headline input shows', await until(async () => (await input.count()) === 1 && await input.isVisible(), 8000));
  const wanted = `Staff TypeScript engineer ${Date.now().toString(36)}`;
  await input.fill(wanted + ' ');
  check('the input holds the text with a trailing space', (await input.inputValue()) === wanted + ' ', JSON.stringify(await input.inputValue()));
  check('Save profile is enabled after typing', await until(async () => await save.isEnabled(), 4000));
  check('Undo is enabled after typing', await until(async () => await undo.isEnabled(), 4000));

  await save.click();
  check('the store holds the trimmed headline', await until(async () => (await storeHeadline()) === wanted, 4000), JSON.stringify(await storeHeadline()));
  check('the headline input shows the trimmed text', await until(async () => (await input.inputValue()) === wanted, 4000), JSON.stringify(await input.inputValue()));
  check('Save profile is disabled after saving', await until(async () => await save.isDisabled(), 4000));
  check('Undo is disabled after saving', await until(async () => await undo.isDisabled(), 4000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
