// Job Search › Jobs (web/src/store/jobs.ts, web/src/pages/plugins/JobSearch.tsx): the demo seed's won and lost jobs are
// decided 30 min after their bid (decidedAt = bidAt + 30 min), so the decision is always after the bid and in the past.
// Before, decidedAt = foundAt + 26 h put it hours in the future and the timeline showed "Won — just now" for a day.
// 1. On a fresh demo load every stored won/lost job has bidAt <= decidedAt <= Date.now().
// 2. The seeded won job's detail timeline shows its decision as "N min ago", not "just now".
// The Job Search page has no route in the app, so this script mounts the real JobsTab inside the signed-in page, the way
// demo-job-search-skip-time.mjs does. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-seed-decided-past.mjs  (the base URL comes from _base.mjs)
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

  // 1. the stored seed, read before the JobsTab is mounted (so no simulation tick has decided a bid yet)
  const seed = await p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const now = Date.now();
    return useJobs.getState().jobs.filter((j) => j.status === 'won' || j.status === 'lost')
      .map((j) => ({ id: j.id, title: j.title, status: j.status, bidAt: j.bidAt ?? null, decidedAt: j.decidedAt ?? null, now }));
  });
  check('the seed has a won and a lost job', seed.some((j) => j.status === 'won') && seed.some((j) => j.status === 'lost'), JSON.stringify(seed.map((j) => j.status)));
  for (const j of seed) {
    check(`${j.status} job ${j.id}: bidAt <= decidedAt <= now`,
      typeof j.bidAt === 'number' && typeof j.decidedAt === 'number' && j.bidAt <= j.decidedAt && j.decidedAt <= j.now,
      `bidAt ${j.bidAt}, decidedAt ${j.decidedAt}, now ${j.now}`);
  }
  const won = seed.find((j) => j.status === 'won');

  // 2. mount the real JobsTab and open the won job's detail
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/pages/plugins/JobSearch.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { JobsTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!JobsTab) return 'JobsTab is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jsd-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jsd-jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jsd-jobs');
  const group = root.getByRole('radiogroup', { name: 'Bid status' });
  const wonOpt = group.getByRole('radio', { name: /^Won \d+$/ });
  const rows = root.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detail = root.locator('aside[aria-label="Job details"]');
  const last = async () => detail.locator('ol.js-tl > li').last().evaluate((li) => ({
    label: li.querySelector('.grow')?.textContent?.trim() ?? '',
    on: li.classList.contains('on'),
    time: li.querySelector('.tnum')?.textContent?.trim() ?? '',
  })).catch(() => ({ label: '', on: false, time: '' }));
  const title = async () => (await detail.locator('.js-d-title').textContent().catch(() => ''))?.trim() ?? '';

  await wonOpt.click();
  check('the Won option is selected', await until(async () => (await wonOpt.getAttribute('aria-checked')) === 'true', 8000));
  check('Won rows show', await until(async () => (await rows.count()) >= 1, 8000), `${await rows.count()} rows`);
  // a simulation tick may have decided another bid meanwhile (decided "just now"): look for the seeded won job's row
  let seen = null;
  const n = await rows.count();
  for (let i = 0; i < n && won; i++) {
    await rows.nth(i).click();
    if (!(await until(async () => (await title()) !== '' && (await rows.nth(i).getAttribute('aria-selected')) === 'true', 4000))) continue;
    if ((await title()) !== won.title) continue;
    await until(async () => (await last()).label.startsWith('Won'), 4000);
    const l = await last();
    seen = l;
    if (/^\d+ min ago$/.test(l.time)) break;
  }
  check('the seeded won job\'s timeline shows "Won — the client accepted", done, as "N min ago" (not "just now")',
    !!seen && seen.label === 'Won — the client accepted' && seen.on && /^\d+ min ago$/.test(seen.time), JSON.stringify(seen));

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
