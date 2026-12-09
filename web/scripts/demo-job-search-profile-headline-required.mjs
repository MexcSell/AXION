// Job Search › Profile (web/src/pages/plugins/JobSearch.tsx): with unsaved changes and a blank headline (empty or only
// spaces), a hint "Enter a headline to save" shows under the Headline input, linked by aria-describedby, and the input
// has aria-invalid=true. Save profile stays disabled. The hint goes away once a headline is typed or Undo is pressed.
// The Job Search page has no route in the app, so this script mounts the real ProfileTab inside the signed-in page,
// the way demo-job-search-profile-save-trim.mjs does.
// 1. Clear the Headline: hint visible, aria-invalid=true, aria-describedby points at the hint, Save disabled.
// 2. Type a headline: hint gone, Save enabled.
// 3. Enter only spaces: hint back, Save disabled. Press Undo: hint gone.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-profile-headline-required.mjs  (the base URL comes from _base.mjs)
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
const HINT = 'Enter a headline to save';

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const saved = `Saved headline ${Date.now().toString(36)}`;
  const mounted = await p.evaluate(async ({ urls, saved }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { ProfileTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    if (!ProfileTab) return 'ProfileTab is not exported';
    useJobs.getState().setProfile({ headline: saved });
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsr-profile', style: { flex: 1 } }, h(ProfileTab)))));
    return 'ok';
  }, { urls, saved }).catch((e) => String(e));
  check('the real ProfileTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsr-profile');
  const input = root.getByRole('textbox', { name: 'Headline', exact: true });
  const save = root.getByRole('button', { name: 'Save profile', exact: true });
  const undo = root.getByRole('button', { name: 'Undo', exact: true });
  const hint = root.getByText(HINT, { exact: true });

  check('the Headline input shows the saved headline', await until(async () => (await input.count()) === 1 && (await input.inputValue()) === saved, 8000));
  check('no hint before any change', (await hint.count()) === 0);
  check('the input is not marked invalid before any change', (await input.getAttribute('aria-invalid')) !== 'true');

  const expectBlank = async (label) => {
    check(`${label}: the hint is visible`, await until(async () => (await hint.count()) === 1 && await hint.isVisible(), 4000));
    check(`${label}: the input has aria-invalid=true`, await until(async () => (await input.getAttribute('aria-invalid')) === 'true', 4000));
    const hintId = await hint.getAttribute('id').catch(() => null);
    const describedBy = await input.getAttribute('aria-describedby');
    check(`${label}: aria-describedby points to the hint`, !!hintId && (describedBy ?? '').split(/\s+/).includes(hintId), JSON.stringify({ hintId, describedBy }));
    check(`${label}: Save profile is disabled`, await until(async () => await save.isDisabled(), 4000));
  };
  const expectNoHint = async (label) => {
    check(`${label}: the hint is gone`, await until(async () => (await hint.count()) === 0, 4000));
    check(`${label}: the input is not marked invalid`, await until(async () => (await input.getAttribute('aria-invalid')) !== 'true', 4000));
    check(`${label}: aria-describedby is cleared`, !(await input.getAttribute('aria-describedby')));
  };

  // 1. cleared headline
  await input.fill('');
  await expectBlank('cleared headline');

  // 2. type a headline
  await input.fill('Staff TypeScript engineer');
  await expectNoHint('typed headline');
  check('typed headline: Save profile is enabled', await until(async () => await save.isEnabled(), 4000));

  // 3. only spaces, then Undo
  await input.fill('    ');
  await expectBlank('spaces-only headline');
  check('Undo is enabled', await until(async () => await undo.isEnabled(), 4000));
  await undo.click();
  await expectNoHint('after Undo');
  check('after Undo: the input shows the saved headline again', await until(async () => (await input.inputValue()) === saved, 4000), JSON.stringify(await input.inputValue()));
  check('after Undo: Save profile is disabled', await until(async () => await save.isDisabled(), 4000));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
