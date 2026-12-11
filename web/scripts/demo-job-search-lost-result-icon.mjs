// Job Search (web/src/store/jobs.ts, web/src/pages/plugins/JobSearch.tsx): a 'result' step records whether the bid was
// won or lost (InvestigationStep.outcome). The Preview's process list shows a lost result with the XCircle icon in the
// 'bad' colour and a won result with the green Trophy. Older saved steps without `outcome` fall back to the text
// ("Not selected …" is lost).
// The Job Search page has no route in the app, so this script mounts the real SitesPane + Preview (the Investigate view)
// inside the signed-in page, the way demo-job-search-you-banner.mjs does.
// 1. Store axion.jobs.v1 with a won result step, a lost result step and an older lost step without outcome for
//    freelancer.com (idle); reload.
// 2. Open Investigate on freelancer.com: the "Not selected" steps show lucide-circle-x (no lucide-trophy) with the 'lost'
//    class; the "Won" step still shows lucide-trophy.
// 3. resultLost() reads the outcome first and falls back to the text.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-lost-result-icon.mjs  (the base URL comes from _base.mjs)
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

const KEY = 'axion.jobs.v1';
const SITE = 's-freelancer';
const DOMAIN = 'freelancer.com';
const WON = 'Won “Senior React developer for SaaS dashboard” (icon check)';
const LOST = 'Not selected for “Next.js marketing site rebuild” (icon check)';
const OLD_LOST = 'Not selected for “Accessibility audit and fixes” (older saved step)';

const open = async () => {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
};

try {
  await open();
  // 1. seed the steps
  const seeded = await p.evaluate(async ({ key, site, won, lost, oldLost }) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    if (!s.sites.some((x) => x.id === site)) return false;
    const now = Date.now();
    const sites = s.sites.map((x) => ({ ...x, state: x.id === site ? 'idle' : x.state }));
    const steps = [
      ...s.steps.filter((x) => x.siteId !== site),
      { at: now - 3 * 60_000, siteId: site, kind: 'result', text: oldLost },
      { at: now - 2 * 60_000, siteId: site, kind: 'result', text: won, outcome: 'won' },
      { at: now - 60_000, siteId: site, kind: 'result', text: lost, outcome: 'lost' },
    ];
    localStorage.setItem(key, JSON.stringify({ state: { sites, jobs: s.jobs, profile: s.profile, steps }, version: 1 }));
    return true;
  }, { key: KEY, site: SITE, won: WON, lost: LOST, oldLost: OLD_LOST });
  check('the site exists and the result steps are stored', seeded);
  await open();

  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const stored = await p.evaluate(async ({ site }) => {
    const { useJobs } = await import('/src/store/jobs.ts');
    return useJobs.getState().steps.filter((x) => x.siteId === site && x.kind === 'result').length;
  }, { site: SITE });
  check('after a reload the store holds the 3 result steps', stored === 3, String(stored));

  // 2. open Investigate on the site
  const mounted = await p.evaluate(async ({ urls }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { SitesPane, Preview } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!SitesPane || !Preview) return 'SitesPane or Preview is not exported';
    const h = pick(R, 'createElement');
    const useState = pick(R, 'useState');
    const Investigate = () => {
      const [id, setId] = useState(null);
      const site = useJobs((s) => s.sites.find((x) => x.id === id));
      return h('div', { style: { display: 'flex', flex: 1 } },
        h('div', { id: 'jlr-sites', style: { width: 320 } }, h(SitesPane, { sel: site, onSel: setId })),
        h('div', { id: 'jlr-preview', style: { width: 700 } }, site ? h(Preview, { key: site.id, site }) : h('div', null, 'no site selected')));
    };
    const host = document.createElement('div');
    host.id = 'jlr-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h(Investigate))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane and Preview are mounted', mounted === 'ok', mounted);

  const siteRow = p.locator('#jlr-sites .js-site').filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(DOMAIN)}$`) }) });
  check(`the Investigate view lists ${DOMAIN}`, await until(async () => (await siteRow.count()) === 1, 8000));
  await siteRow.click();
  check(`${DOMAIN} is selected`, await until(async () => (await siteRow.getAttribute('aria-selected')) === 'true', 4000));

  const stepOf = (text) => p.locator('#jlr-preview .js-step').filter({ hasText: text });
  const icon = async (text) => {
    const row = stepOf(text);
    return {
      n: await row.count(),
      cls: (await row.getAttribute('class').catch(() => '')) ?? '',
      x: await row.locator('.js-step-ico svg.lucide-circle-x').count(),
      trophy: await row.locator('.js-step-ico svg.lucide-trophy').count(),
      color: await row.locator('.js-step-ico').evaluate((e) => getComputedStyle(e).color).catch(() => ''),
    };
  };
  check('the process list shows the three result steps', await until(async () => (await stepOf(WON).count()) === 1 && (await stepOf(LOST).count()) === 1 && (await stepOf(OLD_LOST).count()) === 1, 8000));

  const lost = await icon(LOST);
  check('the "Not selected" step shows lucide-circle-x, no lucide-trophy', lost.n === 1 && lost.x === 1 && lost.trophy === 0, JSON.stringify(lost));
  check('the "Not selected" step is marked lost', /\blost\b/.test(lost.cls), lost.cls);
  const oldLost = await icon(OLD_LOST);
  check('the older "Not selected" step without outcome shows lucide-circle-x, no lucide-trophy', oldLost.n === 1 && oldLost.x === 1 && oldLost.trophy === 0, JSON.stringify(oldLost));
  const won = await icon(WON);
  check('the "Won" step still shows lucide-trophy, no lucide-circle-x', won.n === 1 && won.trophy === 1 && won.x === 0, JSON.stringify(won));
  check('the "Won" step is not marked lost', !/\blost\b/.test(won.cls), won.cls);
  check('the lost and won icons have different colours', !!lost.color && !!won.color && lost.color !== won.color, `${lost.color} vs ${won.color}`);

  // 3. resultLost(): outcome first, text as the fallback
  const fn = await p.evaluate(async () => {
    const { resultLost } = await import('/src/store/jobs.ts');
    if (typeof resultLost !== 'function') return null;
    const st = (o) => ({ at: 1, siteId: 's', kind: 'result', text: 'Not selected for “x”', ...o });
    return [
      resultLost(st({ outcome: 'lost' })), resultLost(st({ outcome: 'won', text: 'Not selected for “x”' })),
      resultLost(st({})), resultLost(st({ text: 'Won “x”' })), resultLost(st({ kind: 'read' })),
    ];
  });
  check('resultLost reads the outcome, then falls back to the text', JSON.stringify(fn) === JSON.stringify([true, false, true, false, false]), JSON.stringify(fn));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
