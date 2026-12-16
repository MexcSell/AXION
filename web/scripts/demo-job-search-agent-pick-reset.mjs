// Job Search mobilized agents (AgentsPane in web/src/pages/plugins/JobSearch.tsx): each site's team is its site agent plus
// Homepage-01, Writer-01 and Researcher-01. After you pick Writer-01 on one site and then select another site, the pick must go
// back to the new site's agent in the same render: Writer-01's radio must never be checked for the new site (and its chat
// must not open first), and the first frame after the switch must already show the new site's agent checked.
// The Job Search page has no route in the app (/plugins/job-search redirects), so this script mounts the real SitesPane and
// AgentsPane (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-preview-focus-reset.mjs does.
// 1. upwork.com is selected; pick Writer-01 in 'Agent to chat with'.
// 2. A MutationObserver records every checked radio from the click on freelancer.com until the screen settles.
// 3. Check: the first frame after the click shows Site-Freelancer checked, and Writer-01 is never checked after the click.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-agent-pick-reset.mjs  (the base URL comes from _base.mjs)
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

const A = { id: 's-upwork', domain: 'upwork.com', agent: 'Site-Upwork' };
const B = { id: 's-freelancer', domain: 'freelancer.com', agent: 'Site-Freelancer' };
const WRITER = 'Writer-01';

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // the dependency URLs the app itself uses (same module instances as the running app)
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls, a, b }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { SitesPane, AgentsPane } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane || !AgentsPane) return 'SitesPane or AgentsPane is not exported';
    const st = useJobs.getState();
    if (!st.sites.some((s) => s.id === a) || !st.sites.some((s) => s.id === b)) return 'the seeded sites are missing';
    const h = pick(R, 'createElement'), useState = pick(R, 'useState');
    const host = document.createElement('div');
    host.id = 'jsa-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;gap:12px;background:#111;overflow:auto';
    document.body.appendChild(host);
    function Harness() {
      const sites = useJobs((s) => s.sites);
      const [selId, setSelId] = useState(a);
      const sel = sites.find((s) => s.id === selId);
      return h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
        h('aside', { id: 'jsa-sites', style: { width: 320 } }, h(SitesPane, { sel, onSel: setSelId })),
        h('section', { id: 'jsa-agents', 'data-site': sel?.id ?? '', style: { flex: 1, position: 'relative' } }, sel ? h(AgentsPane, { site: sel }) : null)));
    }
    pick(D, 'createRoot')(host).render(h(Harness));
    return 'ok';
  }, { urls, a: A.id, b: B.id }).catch((e) => String(e));
  check('the real SitesPane and AgentsPane are mounted', mounted === 'ok', mounted);

  // names of the checked radios in 'Agent to chat with'
  const checked = () => p.evaluate(() => [...document.querySelectorAll('#jsa-agents [role=radiogroup][aria-label="Agent to chat with"] [role=radio][aria-checked=true]')].map((r) => r.textContent?.trim() ?? ''));
  const group = '#jsa-agents [role=radiogroup][aria-label="Agent to chat with"]';

  // 1. site A shows its agent checked, then pick Writer-01
  check(`${A.domain}: ${A.agent} is checked first`, await until(async () => { const c = await checked(); return c.length === 1 && c[0].includes(A.agent); }, 10000), JSON.stringify(await checked().catch(() => [])));
  await p.locator(`${group} [role=radio]`, { hasText: WRITER }).click();
  check(`${A.domain}: ${WRITER} is checked after the pick`, await until(async () => { const c = await checked(); return c.length === 1 && c[0].includes(WRITER); }, 5000), JSON.stringify(await checked().catch(() => [])));

  // 2. select site B and record every checked radio from the click until the screen settles
  const rec = await p.evaluate(async ({ domain, writer }) => {
    const row = [...document.querySelectorAll('#jsa-sites [role=option]')].find((r) => r.textContent?.includes(domain));
    if (!row) return { error: 'site row not found' };
    const pane = document.getElementById('jsa-agents');
    const snap = () => [...(pane?.querySelectorAll('[role=radiogroup][aria-label="Agent to chat with"] [role=radio][aria-checked=true]') ?? [])].map((r) => r.textContent?.trim() ?? '');
    const seen = [];
    let writerSeen = false;
    const note = () => { const c = snap(); seen.push(c.join('|')); if (c.some((t) => t.includes(writer))) writerSeen = true; };
    const mo = new MutationObserver(note);
    mo.observe(pane, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked'] });
    row.click();
    // the first frame after the switch
    await new Promise((r) => requestAnimationFrame(() => r()));
    const firstFrame = snap();
    note();
    // run until the screen settles: 400 ms with no mutation (at most 5 s)
    let last = seen.length, quietSince = performance.now();
    const t0 = performance.now();
    while (performance.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 50));
      if (seen.length !== last) { last = seen.length; quietSince = performance.now(); }
      else if (performance.now() - quietSince >= 400) break;
    }
    mo.disconnect();
    return { firstFrame, finalChecked: snap(), writerSeen, records: seen.length, site: pane?.getAttribute('data-site') ?? '' };
  }, { domain: B.domain, writer: WRITER }).catch((e) => ({ error: String(e) }));
  check(`the ${B.domain} row was clicked`, !rec.error, rec.error ?? '');
  check(`${B.domain} is shown in the agents pane`, rec.site === B.id, rec.site);
  check(`first frame after the switch: only ${B.agent} is checked`, rec.firstFrame?.length === 1 && rec.firstFrame[0].includes(B.agent), JSON.stringify(rec.firstFrame));
  check(`${WRITER} is never checked from the click until the screen settles`, rec.writerSeen === false, `${rec.records} records`);
  check(`after settling: only ${B.agent} is checked`, rec.finalChecked?.length === 1 && rec.finalChecked[0].includes(B.agent), JSON.stringify(rec.finalChecked));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
