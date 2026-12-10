// Job Search site preview (web/src/pages/plugins/JobSearch.tsx): the row the agent is reading ('.js-mock-job.reading') and the
// cursor move down the list every 1.3 s. Switching to another site must start again from that site's first job, not keep the
// old row index (which could be past the new, shorter list: no row highlighted and the cursor drawn below the list).
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real SitesPane and
// Preview (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-preview-empty.mjs does. The page's simulation driver is not mounted, so the job lists don't change.
// 1. freelancer.com (4 seeded jobs) is set to scanning; upwork.com (scanning, 7 seeded jobs, 6 shown) is selected.
// 2. Wait until the reading row on upwork.com is row 3 or later (index 2 or higher).
// 3. Select freelancer.com and check right away (well before the 1.3 s timer) that a reading row exists and is the first row.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-preview-focus-reset.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 50) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1600, height: 940 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const BIG = { id: 's-upwork', domain: 'upwork.com' };
const SMALL = { id: 's-freelancer', domain: 'freelancer.com' };

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // the dependency URLs the app itself uses (same module instances as the running app)
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls, big, small }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { SitesPane, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane || !Preview) return 'SitesPane or Preview is not exported';
    const st = useJobs.getState();
    if (!st.sites.some((s) => s.id === big) || !st.sites.some((s) => s.id === small)) return 'the seeded sites are missing';
    st.setSiteState(big, 'scanning');
    st.setSiteState(small, 'scanning');
    const h = pick(R, 'createElement'), useState = pick(R, 'useState');
    const host = document.createElement('div');
    host.id = 'jsp-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;gap:12px;background:#111;overflow:auto';
    document.body.appendChild(host);
    function Harness() {
      const sites = useJobs((s) => s.sites);
      const [selId, setSelId] = useState(big);
      const sel = sites.find((s) => s.id === selId);
      return h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
        h('aside', { id: 'jsp-sites', style: { width: 320 } }, h(SitesPane, { sel, onSel: setSelId })),
        h('section', { id: 'jsp-preview', 'aria-label': 'Site preview', 'data-site': sel?.id ?? '', style: { flex: 1, position: 'relative' } }, sel ? h(Preview, { site: sel }) : null)));
    }
    pick(D, 'createRoot')(host).render(h(Harness));
    return 'ok';
  }, { urls, big: BIG.id, small: SMALL.id }).catch((e) => String(e));
  check('the real SitesPane and Preview are mounted', mounted === 'ok', mounted);

  // the preview's rows and the index of the reading row (-1: none)
  const state = () => p.evaluate(() => {
    const pv = document.getElementById('jsp-preview');
    const rows = [...(pv?.querySelectorAll('.js-mock-job') ?? [])];
    return { site: pv?.getAttribute('data-site') ?? '', rows: rows.length, reading: rows.findIndex((r) => r.classList.contains('reading')), readingCount: rows.filter((r) => r.classList.contains('reading')).length };
  });

  // 1. the big site is shown, scanning, with 6 or more jobs
  check(`${BIG.domain} is shown in the preview`, await until(async () => (await state()).site === BIG.id, 8000));
  const s0 = await state();
  check(`${BIG.domain} shows 6 or more jobs`, s0.rows >= 6, `${s0.rows} rows`);
  check(`${BIG.domain}: the preview is LIVE`, (await p.locator('#jsp-preview .js-live').innerText()).includes('LIVE'));

  // 2. wait until the agent reads row 3 or later
  check(`${BIG.domain}: the reading row reaches index 2 or higher`, await until(async () => (await state()).reading >= 2, 12000), JSON.stringify(await state()));

  // 3. select the small site (a click on its row in the sites list) and look right away, in the same task as the click
  const after = await p.evaluate(async ({ domain }) => {
    const row = [...document.querySelectorAll('#jsp-sites [role=option]')].find((r) => r.textContent?.includes(domain));
    if (!row) return { error: 'site row not found' };
    const readingNow = () => [...document.querySelectorAll('#jsp-preview .js-mock-job')].findIndex((r) => r.classList.contains('reading'));
    // the row may have wrapped since the last poll: wait (up to 10 s) until it is index 2 or higher again, then click in the same task
    for (let i = 0; i < 200 && readingNow() < 2; i++) await new Promise((r) => setTimeout(r, 50));
    const before = readingNow();
    const t0 = performance.now();
    row.click();
    // let React commit the selection (two frames and a short pause), still far below the 1.3 s timer
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    await new Promise((r) => setTimeout(r, 30));
    const pv = document.getElementById('jsp-preview');
    const rows = [...(pv?.querySelectorAll('.js-mock-job') ?? [])];
    return { before, site: pv?.getAttribute('data-site') ?? '', rows: rows.length, reading: rows.findIndex((r) => r.classList.contains('reading')), readingCount: rows.filter((r) => r.classList.contains('reading')).length,
      cursor: !!pv?.querySelector('.js-cursor'), ms: Math.round(performance.now() - t0) };
  }, { domain: SMALL.domain }).catch((e) => ({ error: String(e) }));
  check('the small site row was clicked', !after.error, after.error ?? '');
  check(`before the switch the reading row on ${BIG.domain} was index 2 or higher`, after.before >= 2, `index ${after.before}`);
  check(`${SMALL.domain} is shown in the preview`, after.site === SMALL.id, after.site);
  check(`${SMALL.domain} has fewer jobs than ${BIG.domain}`, after.rows > 0 && after.rows < s0.rows, `${after.rows} rows`);
  check('checked right away (before 1.3 s)', after.ms < 1300, `${after.ms} ms`);
  check('a reading row exists right after the switch', after.readingCount === 1, `${after.readingCount} reading rows`);
  check('the reading row is the first row', after.reading === 0, `index ${after.reading}`);
  check('the cursor is drawn for the new site', after.cursor === true);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
