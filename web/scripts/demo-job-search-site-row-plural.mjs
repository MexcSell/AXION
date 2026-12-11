// Job Search › sites list (web/src/pages/plugins/JobSearch.tsx): a site row's subtitle uses the singular for exactly one
// job or bid: "0 jobs · 0 bids", "1 job · 1 bid", "2 jobs · 2 bids".
// The Job Search page has no route in the app, so this script mounts the real SitesPane inside the signed-in page,
// the way demo-job-search-profile-word-count.mjs mounts ProfileTab.
// 1. Seed the jobs store (in the browser only) with three paused sites holding 0, 1 and 2 jobs, every job a sent bid.
// 2. Each row's subtitle starts with "0 jobs · 0 bids", "1 job · 1 bid" and "2 jobs · 2 bids".
// Nothing is saved on the server. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-site-row-plural.mjs  (the base URL comes from _base.mjs)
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

const CASES = [
  { domain: 'plural-zero.example', n: 0, want: '0 jobs · 0 bids' },
  { domain: 'plural-one.example', n: 1, want: '1 job · 1 bid' },
  { domain: 'plural-two.example', n: 2, want: '2 jobs · 2 bids' },
];

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls, cases }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { SitesPane } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane) return 'SitesPane is not exported';
    const st = useJobs.getState();
    const baseSite = st.sites[0];
    const baseJob = st.jobs[0];
    if (!baseSite || !baseJob) return 'the jobs store has no seed site or job to copy';
    const statuses = ['bid', 'won', 'lost'];
    const sites = [], jobs = [];
    cases.forEach((c, i) => {
      const id = `plural-site-${i}`;
      sites.push({ ...baseSite, id, domain: c.domain, name: c.domain, state: 'paused', found: c.n });
      for (let k = 0; k < c.n; k++) jobs.push({ ...baseJob, id: `plural-job-${i}-${k}`, siteId: id, status: statuses[k % statuses.length] });
    });
    useJobs.setState({ sites, jobs, steps: [] });
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsp-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsp-sites', style: { width: 360 } }, h(SitesPane, { sel: sites[0], onSel: () => {} })))));
    return 'ok';
  }, { urls, cases: CASES }).catch((e) => String(e));
  check('the real SitesPane is mounted with the seeded sites', mounted === 'ok', mounted);

  const rows = p.locator('#jsp-sites .js-site[role=option]');
  check('three site rows show', await until(async () => (await rows.count()) === 3, 8000), `${await rows.count()} rows`);
  for (const c of CASES) {
    const row = rows.filter({ has: p.locator('b', { hasText: c.domain }) });
    const sub = row.locator('div.grow > div.dim');
    const text = async () => ((await sub.count()) === 1 ? ((await sub.innerText()) ?? '').replace(/\s+/g, ' ').trim() : `(${await sub.count()} subtitles)`);
    const ok = await until(async () => (await text()).startsWith(c.want + ' · '), 4000);
    check(`${c.domain} (${c.n} job${c.n === 1 ? '' : 's'}) reads "${c.want}"`, ok, JSON.stringify(await text()));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
