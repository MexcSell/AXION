// Job Search (web/src/pages/plugins/JobSearch.tsx): row keyboard handling in the sites and jobs listboxes.
// Enter on a row's Pause/Start or Remove button acts on that button only; it does not select the row. Space (like Enter)
// selects a focused site row or job row, as listbox options should.
// The Job Search page has no route in the app, so this script mounts the real SitesPane (with a ?site= selection, the way
// Investigate keeps it) and the real JobsTab inside the signed-in page, the way demo-job-search-site-remove-focus.mjs does.
// 1. Make sure at least 2 sites are listed, then click the first site row: it is aria-selected and ?site= is its id.
// 2. Focus "Pause/Start <second site>" and press Enter: its state toggles, but the first site stays selected (aria-selected, ?site=).
// 3. Focus the second site row and press Space: it becomes aria-selected and ?site= is its id.
// 4. Jobs: focus the second job row and press Space: it becomes aria-selected.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-row-keys.mjs  (the base URL comes from _base.mjs)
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
    const { SitesPane, JobsTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane) return 'SitesPane is not exported';
    if (!JobsTab) return 'JobsTab is not exported';
    const h = pick(R, 'createElement');
    const useSearchParams = pick(RR, 'useSearchParams');
    // the same ?site= selection Investigate uses
    function Sites() {
      const sites = useJobs((s) => s.sites);
      const [sp, setSp] = useSearchParams();
      const sel = sites.find((s) => s.id === sp.get('site')) ?? sites[0];
      const onSel = (id) => setSp((q) => { const n = new URLSearchParams(q); n.set('site', id); return n; }, { replace: true });
      return h('div', null, h('span', { id: 'jsk-site-param' }, sp.get('site') ?? ''), h(SitesPane, { sel, onSel }));
    }
    const host = document.createElement('div');
    host.id = 'jsk-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;gap:12px;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsk-sites', style: { width: 320 } }, h(Sites)),
      h('div', { id: 'jsk-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane and JobsTab are mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsk-sites');
  const urlInput = root.getByRole('textbox', { name: 'Job site URL', exact: true });
  const sitesNow = () => p.evaluate(async () => { const { useJobs } = await import('/src/store/jobs.ts'); return useJobs.getState().sites.map((s) => ({ id: s.id, domain: s.domain, state: s.state })); });
  const param = async () => (await p.locator('#jsk-site-param').innerText()).trim();
  const row = (domain) => root.locator('.js-site[role=option]').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });

  check('the "Job site URL" input shows', await until(async () => (await urlInput.count()) === 1 && await urlInput.isVisible(), 8000));

  // 1. at least 2 sites; select the first one
  for (const d of ['keys-one.example', 'keys-two.example']) {
    if ((await sitesNow()).length >= 2) break;
    await urlInput.fill(d);
    await urlInput.press('Enter');
    await until(async () => (await sitesNow()).some((s) => s.domain === d), 4000);
  }
  const start = await sitesNow();
  check('at least 2 sites are listed', start.length >= 2, JSON.stringify(start.map((s) => s.domain)));

  if (start.length >= 2) {
    const [first, second] = start;
    await row(first.domain).click();
    check(`${first.domain} is selected after a click`, await until(async () => (await row(first.domain).getAttribute('aria-selected')) === 'true' && (await param()) === first.id, 8000));

    // 2. Enter on the second site's Pause/Start button toggles its state but does not select it
    await row(second.domain).focus();
    const label = second.state === 'scanning' ? `Pause ${second.domain}` : `Start ${second.domain}`;
    const btn = root.getByRole('button', { name: label, exact: true });
    await btn.focus();
    const focused = await p.evaluate(() => document.activeElement?.getAttribute?.('aria-label') ?? null);
    check(`"${label}" has focus before Enter`, focused === label, String(focused));
    await p.keyboard.press('Enter');
    const want = second.state === 'scanning' ? 'paused' : 'scanning';
    check(`${second.domain} state toggles to ${want}`, await until(async () => (await sitesNow()).find((s) => s.id === second.id)?.state === want, 8000));
    await new Promise((r) => setTimeout(r, 300));
    check(`${first.domain} stays aria-selected`, (await row(first.domain).getAttribute('aria-selected')) === 'true');
    check(`${second.domain} is not aria-selected`, (await row(second.domain).getAttribute('aria-selected')) === 'false');
    check('?site= is unchanged', (await param()) === first.id, await param());

    // 3. Space on the second site row selects it
    await row(second.domain).focus();
    await p.keyboard.press('Space');
    check(`Space selects ${second.domain} (aria-selected)`, await until(async () => (await row(second.domain).getAttribute('aria-selected')) === 'true', 8000));
    check(`?site= is ${second.domain}'s id`, await until(async () => (await param()) === second.id, 4000), await param());
  }

  // 4. Space on a job row selects it
  const rows = p.locator('#jsk-jobs [role=listbox][aria-label="Researched jobs"] .js-job-row');
  check('at least two job rows show', await until(async () => (await rows.count()) >= 2, 8000), `${await rows.count()} rows`);
  if ((await rows.count()) >= 2) {
    check('the second job row starts unselected', (await rows.nth(1).getAttribute('aria-selected')) === 'false');
    await rows.nth(1).focus();
    await p.keyboard.press('Space');
    check('Space selects the second job row (aria-selected)', await until(async () => (await rows.nth(1).getAttribute('aria-selected')) === 'true', 8000));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
