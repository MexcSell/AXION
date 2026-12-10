// Job Search (web/src/pages/plugins/JobSearch.tsx): the "Bids sent" KPI tile counts every sent bid (bid, won, lost) and
// opens the Jobs tab at ?status=sent, a filter that lists exactly those jobs, so the list matches the clicked number.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real page
// (default export, from the Vite dev server, with the app's own React, router and stores) inside the signed-in page,
// in a MemoryRouter, the way demo-job-search-kpi-filter.mjs does. A small probe records the router URL.
// Every site is paused first, so the simulation does not add or change jobs while rows are counted.
// 1. Start on the Profile tab, read the "Bids sent" tile value N, click it: the URL has tab=jobs and status=sent, the
//    "Sent" option of the Bid status filter is selected and shows N, and the listbox has exactly N rows, each with
//    status Bid sent, Won or Not selected. N equals the bid + won + lost jobs in the store.
// 2. Mount again at the recorded URL (a reload or a shared link): Sent is still selected with the same N rows.
// 3. Picking another option (Won) and then Sent again writes ?status= each time.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-bids-sent-filter.mjs  (the base URL comes from _base.mjs)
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

let urls = null;
const open = async () => {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  // pause every site, so the simulation does not add or change jobs while rows are counted
  await p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    for (const s of useJobs.getState().sites) useJobs.getState().setSiteState(s.id, 'paused');
  });
};
/** mount the real Job Search page at `entry` (path + search) in a MemoryRouter; the probe keeps the router URL in window.__jsSentLoc */
const mount = (entry) => p.evaluate(async ({ urls, entry }) => {
  const pick = (m, k) => m[k] ?? m.default?.[k];
  const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
  const mod = await import('/src/pages/plugins/JobSearch.tsx');
  const { TipProvider } = await import('/src/components/ui/Tip.tsx');
  const Page = mod.default;
  if (!Page) return 'JobSearchPage is not the default export';
  const h = pick(R, 'createElement');
  const useLocation = pick(RR, 'useLocation');
  const Probe = () => { const l = useLocation(); window.__jsSentLoc = l.pathname + l.search; return null; };
  if (window.__jsSentRoot) { window.__jsSentRoot.unmount(); document.getElementById('jss-harness')?.remove(); }
  const host = document.createElement('div');
  host.id = 'jss-harness';
  host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;flex-direction:column;background:#111;overflow:auto';
  document.body.appendChild(host);
  const root = pick(D, 'createRoot')(host);
  window.__jsSentRoot = root;
  root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), { initialEntries: [entry] },
    h(Probe), h('div', { id: 'jss-page', style: { flex: 1, display: 'flex', flexDirection: 'column' } }, h(Page)))));
  return 'ok';
}, { urls, entry }).catch((e) => String(e));

const root = p.locator('#jss-page');
const group = root.getByRole('radiogroup', { name: 'Bid status' });
const seg = (re) => group.getByRole('radio', { name: re });
const SENT_RE = /^Sent \d+$/;
const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
const tile = (label) => root.getByRole('button', { name: new RegExp(`^${esc(label)}: \\d+$`) });
const tileNum = async (label) => Number(/(\d+)$/.exec((await tile(label).getAttribute('aria-label')) ?? '')?.[1] ?? NaN);
const segNum = async (re) => Number(/(\d+)$/.exec((await seg(re).innerText()).trim())?.[1] ?? NaN);
const chips = () => rows.evaluateAll((els) => els.map((e) => e.querySelector(':scope > .chip')?.textContent?.trim() ?? ''));
const loc = () => p.evaluate(() => window.__jsSentLoc ?? '');
const param = (u, k) => new URLSearchParams(u.split('?')[1] ?? '').get(k);
const storeCount = (statuses) => p.evaluate(async (statuses) => {
  const { useJobs } = await import('/src/store/jobs.ts');
  return useJobs.getState().jobs.filter((j) => statuses.includes(j.status)).length;
}, statuses);
// the row chips of a bid, won and lost job
const SENT_LABELS = ['Bid sent', 'Won', 'Not selected'];
const sentRows = async (n) => { const c = await chips(); return c.length === n && c.every((x) => SENT_LABELS.includes(x)); };

try {
  await open();
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));
  const nSent = await storeCount(['bid', 'won', 'lost']);
  const nBid = await storeCount(['bid']);
  check('the seed has sent bids beyond the ones still in "bid"', nSent > nBid && nBid > 0, `sent ${nSent}, bid ${nBid}`);

  // 1. click the Bids sent tile from the Profile tab
  let m = await mount('/job-search?tab=profile');
  check('the real Job Search page is mounted', m === 'ok', m);
  check('the Bids sent tile shows', await until(async () => (await tile('Bids sent').count()) === 1, 8000));
  const n = await tileNum('Bids sent');
  check('the Bids sent tile counts bid + won + lost jobs', n === nSent, `tile ${n}, store ${nSent}`);
  await tile('Bids sent').click();
  check('the Jobs tab opens', await until(async () => (await group.count()) === 1, 8000));
  check('the URL has tab=jobs and status=sent', await until(async () => { const u = await loc(); return param(u, 'tab') === 'jobs' && param(u, 'status') === 'sent'; }, 8000), await loc());
  check('the Sent option is selected', await until(async () => (await seg(SENT_RE).getAttribute('aria-checked')) === 'true', 8000));
  check('only one option is selected', await until(async () => (await group.locator('[role=radio][aria-checked=true]').count()) === 1, 8000));
  check('the Sent option shows the tile\'s number', await until(async () => (await segNum(SENT_RE)) === n, 8000), `segment ${await segNum(SENT_RE).catch(() => NaN)}, tile ${n}`);
  check('the listbox has exactly N rows, each Bid sent, Won or Not selected', await until(() => sentRows(n), 8000), `${JSON.stringify(await chips())}, N ${n}`);
  const saved = await loc();

  // 2. the same URL mounted again keeps the Sent filter
  await open();
  m = await mount(saved);
  check('the page mounts again at the saved URL', m === 'ok', m);
  check('after a reload Sent is still selected', await until(async () => (await seg(SENT_RE).getAttribute('aria-checked')) === 'true', 8000));
  check('after a reload the listbox still has N sent rows', await until(() => sentRows(n), 8000), `${JSON.stringify(await chips())}, N ${n}`);

  // 3. the option can be picked by hand too
  await seg(/^Won \d+$/).click();
  check('picking Won writes status=won', await until(async () => param(await loc(), 'status') === 'won', 8000), await loc());
  await seg(SENT_RE).click();
  check('picking Sent writes status=sent', await until(async () => param(await loc(), 'status') === 'sent', 8000), await loc());
  check('picking Sent lists the N sent rows', await until(() => sentRows(n), 8000), `${JSON.stringify(await chips())}, N ${n}`);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
