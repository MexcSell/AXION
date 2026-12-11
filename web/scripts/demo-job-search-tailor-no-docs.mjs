// Job Search (web/src/pages/plugins/JobSearch.tsx): a bid tailored while the profile has no documents does not claim it
// attached one (jobs.ts tailor() only adds "Attached the most relevant document (…)" when profile.docs has a document,
// and then names that real document — never a made-up 'portfolio').
// The Job Search page has no route in the app, so this script mounts the real ProfileTab and then the real JobsTab inside
// the signed-in page, the way demo-job-search-bid-diff-base.mjs does.
// 1. Profile: remove every document.
// 2. Jobs: Bid now on a Found job; in Bid sent its detail has no 'Attached' line.
// 3. Profile: add a document.
// 4. Jobs: Bid now on another Found job; its 'Attached' line names that document.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-job-search-tailor-no-docs.mjs  (the base URL comes from _base.mjs)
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
    const { JobsTab, ProfileTab } = await import('/src/pages/plugins/JobSearch.tsx');
    const { useJobs } = await import('/src/store/jobs.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    const { ToastStack } = await import('/src/components/ui/Toasts.tsx');
    if (!JobsTab || !ProfileTab) return 'JobsTab or ProfileTab is not exported';
    if (!ToastStack) return 'ToastStack is not exported';
    if (useJobs.getState().jobs.filter((j) => j.status === 'found').length < 2) return 'the jobs store has fewer than two Found seed jobs';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'jtn-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    const root = pick(D, 'createRoot')(host);
    window.__jtnShow = (view) => root.render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null,
      view === 'jobs' ? h('div', { id: 'jtn-jobs', key: 'jobs', style: { flex: 1, display: 'flex' } }, h(JobsTab))
        : h('div', { id: 'jtn-profile', key: 'profile', style: { flex: 1 } }, h(ProfileTab)),
      h('div', { id: 'jtn-toasts' }, h(ToastStack)))));
    window.__jtnShow('profile');
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real JobsTab and ProfileTab are mounted', mounted === 'ok', mounted);

  const state = () => p.evaluate(async () => {
    const { useJobs } = await import('/src/store/jobs.ts');
    const s = useJobs.getState();
    return { docs: s.profile.docs.map((d) => ({ id: d.id, name: d.name })), jobs: s.jobs.map((j) => ({ id: j.id, title: j.title, status: j.status, tailored: j.tailored ?? null })) };
  });

  const profRoot = p.locator('#jtn-profile');
  const jobsRoot = p.locator('#jtn-jobs');
  const group = jobsRoot.getByRole('radiogroup', { name: 'Bid status' });
  const foundOpt = group.getByRole('radio', { name: /^Found \d+$/ });
  const sentOpt = group.getByRole('radio', { name: /^Bid sent \d+$/ });
  const rows = jobsRoot.locator('[role=listbox][aria-label="Researched jobs"] .js-job-row');
  const detail = jobsRoot.locator('aside[aria-label="Job details"]');
  const detailTitle = async () => ((await detail.locator('.js-d-title').textContent().catch(() => '')) ?? '').trim();
  const emphLines = async () => (await detail.locator('.js-emph li').allTextContents()).map((t) => t.trim());

  const showJobs = async () => {
    await p.evaluate(() => window.__jtnShow('jobs'));
    check('the Jobs view shows', await until(async () => (await group.count()) === 1, 8000));
  };
  const showProfile = async () => {
    await p.evaluate(() => window.__jtnShow('profile'));
    check('the Profile view shows', await until(async () => (await profRoot.locator('input[type=file]').count()) === 1, 8000));
  };

  // Bid now on the first Found row; returns the store's job that became bid (or null)
  const bidOnFirstFound = async (label) => {
    const before = await state();
    const foundIds = new Set(before.jobs.filter((j) => j.status === 'found').map((j) => j.id));
    await foundOpt.click();
    check(`${label}: the Found option is selected`, await until(async () => (await foundOpt.getAttribute('aria-checked')) === 'true', 8000));
    check(`${label}: Found rows show`, await until(async () => (await rows.count()) === foundIds.size, 8000), `${await rows.count()} rows, want ${foundIds.size}`);
    await rows.nth(0).click();
    check(`${label}: the first Found row is selected`, await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true', 4000));
    const rowTitle = ((await rows.nth(0).locator('b').first().textContent()) ?? '').trim();
    check(`${label}: the detail shows the selected Found job`, await until(async () => (await detailTitle()) === rowTitle, 6000), `${await detailTitle()} vs ${rowTitle}`);
    const bidBtn = detail.getByRole('button', { name: 'Bid now', exact: true });
    check(`${label}: the Found job offers Bid now`, await until(async () => (await bidBtn.count()) === 1, 4000));
    // keyboard activation: the bottom-right toast stack (e.g. "Removed …", "1 document added") may cover the button
    await bidBtn.press('Enter');
    let job = null;
    check(`${label}: the store has the job as bid`, await until(async () => {
      job = (await state()).jobs.find((j) => foundIds.has(j.id) && j.status === 'bid') ?? null;
      return !!job;
    }, 4000));
    if (job) check(`${label}: the bid job is the selected one`, job.title === rowTitle, `${job.title} vs ${rowTitle}`);
    return job;
  };
  // open the Bid sent list and select the row at index 0 (newest bid first)
  const openSent = async (label, job) => {
    await sentOpt.click();
    check(`${label}: the Bid sent option is selected`, await until(async () => (await sentOpt.getAttribute('aria-checked')) === 'true', 8000));
    check(`${label}: row 1 of Bid sent is the job`, await until(async () => ((await rows.nth(0).locator('b').first().textContent()) ?? '').trim() === job.title, 8000));
    await rows.nth(0).click();
    check(`${label}: the detail shows the job`, await until(async () => (await rows.nth(0).getAttribute('aria-selected')) === 'true' && (await detailTitle()) === job.title, 6000), await detailTitle());
    check(`${label}: the detail lists what was tailored`, await until(async () => (await emphLines()).length >= 2, 4000), JSON.stringify(await emphLines()));
  };

  // 1. Profile: remove every document
  check('the Profile view shows', await until(async () => (await profRoot.locator('input[type=file]').count()) === 1, 8000));
  const startDocs = (await state()).docs;
  check('the profile starts with documents', startDocs.length > 0, JSON.stringify(startDocs));
  for (let n = 0; n < 20; n++) {
    const docs = (await state()).docs;
    if (!docs.length) break;
    const d = docs[0];
    // keyboard activation: earlier "Removed …" toasts may cover the button
    await profRoot.getByRole('button', { name: `Remove ${d.name}`, exact: true }).first().press('Enter');
    check(`${d.name} is removed`, await until(async () => !(await state()).docs.some((x) => x.id === d.id), 4000));
  }
  check('the profile has no documents', (await state()).docs.length === 0, JSON.stringify((await state()).docs));
  check('the Profile view says there are no documents', await until(async () => (await profRoot.getByText('No documents yet.', { exact: true }).count()) === 1, 4000));

  // 2. Jobs: Bid now with no documents
  await showJobs();
  const first = await bidOnFirstFound('bid with no documents');
  if (first) {
    const emph = first.tailored?.emphasis ?? [];
    check('the stored bid claims no attachment', emph.length > 0 && !emph.some((e) => /attached/i.test(e)), JSON.stringify(emph));
    check('the stored bid never names a made-up portfolio', !emph.some((e) => /portfolio/i.test(e)), JSON.stringify(emph));
    await openSent('bid with no documents', first);
    const lines = await emphLines();
    check('the detail has no \'Attached\' line', lines.length > 0 && !lines.some((l) => /attached/i.test(l)), JSON.stringify(lines));
  }

  // 3. Profile: add a document
  await showProfile();
  const NAME = `tailor-proof-${Date.now().toString(36)}.pdf`;
  await profRoot.locator('input[type=file]').setInputFiles([{ name: NAME, mimeType: 'application/pdf', buffer: Buffer.from('demo tailored-bid document') }]);
  check(`${NAME} is listed`, await until(async () => (await profRoot.locator('.js-doc', { hasText: NAME }).count()) === 1, 8000));
  check('the store holds exactly that document', await until(async () => { const d = (await state()).docs; return d.length === 1 && d[0].name === NAME; }, 4000), JSON.stringify((await state()).docs));

  // 4. Jobs: Bid now on another Found job with that document
  await showJobs();
  const second = await bidOnFirstFound('bid with a document');
  if (second) {
    check('the second bid is a different job', second.id !== first?.id);
    const want = `Attached the most relevant document (${NAME})`;
    const emph = second.tailored?.emphasis ?? [];
    check('the stored bid names the added document', emph.includes(want), JSON.stringify(emph));
    await openSent('bid with a document', second);
    const lines = await emphLines();
    const attached = lines.filter((l) => /attached/i.test(l));
    check('the detail has one \'Attached\' line naming the document', attached.length === 1 && attached[0] === want, JSON.stringify(lines));
  }

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
