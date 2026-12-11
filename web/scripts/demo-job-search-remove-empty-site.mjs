// Job Search › Investigate (web/src/pages/plugins/JobSearch.tsx): removing a site that has no jobs yet must not toast
// "Its 0 jobs were removed too." (the body says "It had no jobs yet." instead). A site with jobs keeps
// "Its N job(s) was/were removed too." and its Undo still restores it.
// The Job Search page has no route in the app, so this script mounts the real SitesPane (and the real ToastStack) inside the
// signed-in page, the way demo-job-search-site-undo.mjs does.
// 1. Add a new site through the "Job site URL" form and remove it at once: the toast has no "0 jobs".
// 2. Remove a seeded site with jobs: the toast says "job was" / "jobs were removed too"; Undo puts it back with its jobs.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-remove-empty-site.mjs  (the base URL comes from _base.mjs)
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

const DOMAIN = `noj${Date.now().toString(36)}.com`;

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
    const { SitesPane } = await import('/src/pages/plugins/JobSearch.tsx');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!SitesPane) return 'SitesPane is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jre-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      h('div', { id: 'jre-sites', style: { width: 320 } }, h(SitesPane, { onSel: () => {} })), h('div', { id: 'jre-toasts' }, h(ToastStack)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real SitesPane is mounted', mounted === 'ok', mounted);

  const root = p.locator('#jre-sites');
  const rows = root.locator('.js-site');
  const row = (domain) => rows.filter({ has: p.locator('b', { hasText: new RegExp(`^${esc(domain)}$`) }) });
  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { sites: s.sites.map((x) => ({ id: x.id, domain: x.domain })), jobs: s.jobs.map((j) => ({ id: j.id, siteId: j.siteId })) };
  });
  check('the Job sites list shows rows', await until(async () => (await rows.count()) > 0, 8000));
  const before = await state();

  // 1. add a new site through the form and remove it at once
  await root.getByLabel('Job site URL', { exact: true }).fill(DOMAIN);
  await root.getByRole('button', { name: 'Add site and start searching', exact: true }).click();
  let added = null;
  check('the new site is added to the store', await until(async () => {
    const s = await state();
    added = s.sites.find((x) => !before.sites.some((y) => y.id === x.id)) ?? null;
    return !!added;
  }, 8000), JSON.stringify(added));
  if (added) {
    check(`${added.domain} is listed`, await until(async () => (await row(added.domain).count()) === 1, 8000));
    await row(added.domain).hover();
    await row(added.domain).getByRole('button', { name: `Remove ${added.domain}`, exact: true }).click();
    check(`${added.domain} is no longer listed`, await until(async () => (await row(added.domain).count()) === 0, 8000));
    const t = p.locator('#jre-toasts .toast', { hasText: `${added.domain} removed` });
    check(`a toast "${added.domain} removed" shows`, await until(async () => (await t.count()) === 1 && await t.isVisible(), 4000));
    const text = (await t.textContent().catch(() => '')) ?? '';
    check('the toast does not say "0 jobs"', !text.includes('0 jobs'), text);
    check('the toast still has an Undo button', (await t.getByRole('button', { name: 'Undo', exact: true }).count()) === 1);
  }

  // 2. remove a seeded site with jobs
  const mid = await state();
  const target = mid.sites.find((s) => before.sites.some((x) => x.id === s.id) && mid.jobs.some((j) => j.siteId === s.id));
  check('a seeded site with jobs exists', !!target, JSON.stringify(mid.sites.map((s) => s.domain)));
  if (target) {
    const index = mid.sites.findIndex((s) => s.id === target.id);
    const jobIds = mid.jobs.filter((j) => j.siteId === target.id).map((j) => j.id).sort();
    await row(target.domain).hover();
    await row(target.domain).getByRole('button', { name: `Remove ${target.domain}`, exact: true }).click();
    check(`${target.domain} is no longer listed`, await until(async () => (await row(target.domain).count()) === 0, 8000));
    const t = p.locator('#jre-toasts .toast', { hasText: `${target.domain} removed` });
    check(`a toast "${target.domain} removed" shows`, await until(async () => (await t.count()) === 1 && await t.isVisible(), 4000));
    const text = (await t.textContent().catch(() => '')) ?? '';
    check('the toast says "job was" or "jobs were removed too"', /job was removed too|jobs were removed too/.test(text), text);
    check('the toast names the job count', text.includes(`Its ${jobIds.length} job`), text);
    const undo = t.getByRole('button', { name: 'Undo', exact: true });
    check('the toast has an Undo button', (await undo.count()) === 1);
    await undo.click();
    check(`${target.domain} is listed again after Undo`, await until(async () => (await row(target.domain).count()) === 1, 8000));
    const after = await state();
    check('the site is back at the same index', after.sites[index]?.id === target.id, JSON.stringify(after.sites.map((s) => s.domain)));
    const back = after.jobs.filter((j) => j.siteId === target.id).map((j) => j.id).sort();
    check('with the same jobs', JSON.stringify(back) === JSON.stringify(jobIds), `${back.length}, want ${jobIds.length}`);
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
