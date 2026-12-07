// Notifications › News (web/src/features/notifications/News.tsx): when news exists but the search or the
// All/Users/Agents switch hides all of it, the tab says "No news matches" with a Clear filters button, not "No news".
// The News tab is not shown as a tab on the Notifications page yet, so this script mounts the real NewsTab
// (from the Vite dev server, with the app's own React, router and stores) inside the signed-in page, the way
// demo-job-search-no-match.mjs mounts JobsTab. The news store starts with its demo seed items.
// 1. The seeded news cards show.
// 2. Type a search with no match: "No news matches" and Clear filters show, "No news" does not, no cards.
// 3. Click Clear filters: the search box is empty and the seeded cards return.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh demo-news-no-match.mjs  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.testhook', '1'); localStorage.removeItem('axion.news.v1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const NO_MATCH = 'No news matches';
const NO_NEWS = 'No news';
const QUERY = 'zzqx-no-such-news-9271';

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // the dependency URLs the app itself uses (same module instances as the running app)
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/App.tsx')) + '\n' + (await src('/src/features/notifications/News.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  const mounted = await p.evaluate(async ({ urls }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { NewsTab } = await import('/src/features/notifications/News.tsx');
    const { useNews } = await import('/src/store/news.ts');
    const { TipProvider } = await import('/src/components/ui/Tip.tsx');
    if (!NewsTab) return 'NewsTab is not exported';
    if (!useNews.getState().items.length) return 'the news store has no seed items';
    const h = pick(R, 'createElement');
    const host = document.createElement('div');
    host.id = 'nnm-harness';
    host.style.cssText = 'position:fixed;inset:20px;z-index:99999;display:flex;background:#111;overflow:auto';
    document.body.appendChild(host);
    pick(D, 'createRoot')(host).render(h(TipProvider, null, h(pick(RR, 'MemoryRouter'), null, h('div', { id: 'nnm-news', style: { flex: 1 } }, h(NewsTab)))));
    return 'ok';
  }, { urls }).catch((e) => String(e));
  check('the real NewsTab is mounted with seeded news', mounted === 'ok', mounted);

  const root = p.locator('#nnm-news');
  const cards = root.locator('article.news-card');
  const noMatch = root.getByText(NO_MATCH, { exact: true });
  const noNews = root.getByText(NO_NEWS, { exact: true });
  const search = root.getByLabel('Search news');

  // 1. seeded cards show
  check('news cards show before filtering', await until(async () => (await cards.count()) > 0, 8000), `${await cards.count()} cards`);
  const before = await cards.count();
  check('no empty state while news shows', (await noMatch.count()) === 0 && (await noNews.count()) === 0);

  // 2. a search with no match
  await search.fill(QUERY);
  check('a search with no match hides every card', await until(async () => (await cards.count()) === 0, 8000), `${await cards.count()} cards`);
  check('"No news matches" shows', await until(async () => (await noMatch.count()) === 1 && await noMatch.isVisible(), 8000));
  check('"No news" does not show', (await noNews.count()) === 0);
  const clear = root.getByRole('button', { name: 'Clear filters', exact: true });
  check('a Clear filters button shows', (await clear.count()) === 1 && await clear.isVisible());

  // 3. clear filters
  await clear.click();
  check('the search box is empty after Clear filters', await until(async () => (await search.inputValue()) === '', 8000));
  check('the seeded cards return after Clear filters', await until(async () => (await cards.count()) >= before, 8000), `${await cards.count()} of ${before}`);
  check('"No news matches" is gone', await until(async () => (await noMatch.count()) === 0, 8000));
  check('"No news" still not shown', (await noNews.count()) === 0);

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
