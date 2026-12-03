// api mode: the six dimensions panel (Agents > Dimensions in System Operations) and its Process view when a refresh of
// GET /company/dimensions or GET /company/process fails after a good load. The cells of the earlier read stay, the panel
// is marked data-dimensions=stale (data-process=stale), and a role=alert "... may be out of date" with a Retry button
// appears; Retry reads again and, once the API recovers, the alert is gone and the panel is ready again.
// The refresh is triggered the way the app does it on events: bumpScorecard.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-dimensions-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 150) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));
const bump = () => p.evaluate(async () => { (await import('/src/api/scorecard.ts')).bumpScorecard(); });

try {
  // every GET of an endpoint answers 500 while its flag is set, until just before the Retry click (StrictMode runs the
  // effect twice in the dev server, and events may re-read, so the failure holds instead of failing once)
  const st = { dimensions: { failing: false, failed: 0, through: 0 }, process: { failing: false, failed: 0, through: 0 } };
  const mock = (s) => (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (s.failing) { s.failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
    if (s.failed > 0) s.through++;
    return route.continue();
  };
  await p.route(/\/api\/v1\/company\/dimensions(\?|$)/, mock(st.dimensions));
  await p.route(/\/api\/v1\/company\/process(\?|$)/, mock(st.process));

  // --- Six dimensions (outcomes view) ---
  await p.goto(base + '/operations?tab=agents&sub=dimensions', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const wrap = p.locator('.dim-wrap');
  const cells = wrap.locator('[data-cell]');
  const dAlert = wrap.locator('[role=alert][data-dimensions-stale]');
  check('the first load shows the six dimensions cells', await until(async () => (await wrap.getAttribute('data-dimensions')) === 'ready' && (await cells.count()) > 0, 20000));
  check('no stale alert after a good load', (await dAlert.count()) === 0);
  const cellCount = await cells.count();

  st.dimensions.failing = true;
  await bump();
  check('the dimensions refresh was answered with the mocked failure', await until(async () => st.dimensions.failed > 0, 10000), String(st.dimensions.failed));
  check('a six dimensions "may be out of date" alert appears', await until(async () => (await dAlert.count()) === 1, 10000));
  const dText = (await dAlert.count()) ? await dAlert.innerText() : '';
  check('the alert says the refresh failed and the cells may be out of date', /Six dimensions refresh failed/.test(dText) && /The cells below may be out of date/.test(dText), dText);
  check('the alert carries the error text', dText.includes('mocked failure'), dText);
  const dRetry = dAlert.getByRole('button', { name: 'Retry' });
  check('the alert holds a Retry button', (await dRetry.count()) === 1);
  check('the panel is marked data-dimensions=stale', (await wrap.getAttribute('data-dimensions')) === 'stale');
  check('the cells of the earlier read stay', (await cells.count()) === cellCount, `${await cells.count()} of ${cellCount}`);
  check('no first-load error state', (await wrap.locator('[data-dimensions-retry]').count()) === 0);

  check('no successful dimensions read before the Retry click', st.dimensions.through === 0, `through ${st.dimensions.through}`);
  st.dimensions.failing = false;
  await dRetry.click();
  check('the Retry click sends the dimensions read within about 2 s', await until(async () => st.dimensions.through > 0, 2000, 25), `through ${st.dimensions.through}`);
  check('after Retry the dimensions alert is gone', await until(async () => (await dAlert.count()) === 0, 10000));
  check('after Retry the panel is data-dimensions=ready', await until(async () => (await wrap.getAttribute('data-dimensions')) === 'ready', 10000));
  check('after Retry the cells are shown', (await cells.count()) === cellCount);

  // --- Process view ---
  await p.goto(base + '/operations?tab=agents&sub=dimensions&view=process', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const proc = p.locator('.proc-wrap');
  const cards = proc.locator('.proc-card[data-pcell]');
  const pAlert = proc.locator('[role=alert][data-process-stale]');
  check('the first load shows the process cards', await until(async () => (await proc.getAttribute('data-process')) === 'ready' && (await cards.count()) > 0, 20000));
  check('no process stale alert after a good load', (await pAlert.count()) === 0);
  const cardCount = await cards.count();

  st.process.failing = true;
  await bump();
  check('the process refresh was answered with the mocked failure', await until(async () => st.process.failed > 0, 10000), String(st.process.failed));
  check('a process "may be out of date" alert appears', await until(async () => (await pAlert.count()) === 1, 10000));
  const pText = (await pAlert.count()) ? await pAlert.innerText() : '';
  check('the alert says the refresh failed and the figures may be out of date', /Process figures refresh failed/.test(pText) && /may be out of date/.test(pText), pText);
  check('the process alert carries the error text', pText.includes('mocked failure'), pText);
  const pRetry = pAlert.getByRole('button', { name: 'Retry' });
  check('the process alert holds a Retry button', (await pRetry.count()) === 1);
  check('the view is marked data-process=stale', (await proc.getAttribute('data-process')) === 'stale');
  check('the process cards of the earlier read stay', (await cards.count()) === cardCount, `${await cards.count()} of ${cardCount}`);

  check('no successful process read before the Retry click', st.process.through === 0, `through ${st.process.through}`);
  st.process.failing = false;
  await pRetry.click();
  check('the Retry click sends the process read within about 2 s', await until(async () => st.process.through > 0, 2000, 25), `through ${st.process.through}`);
  check('after Retry the process alert is gone', await until(async () => (await pAlert.count()) === 0, 10000));
  check('after Retry the view is data-process=ready', await until(async () => (await proc.getAttribute('data-process')) === 'ready', 10000));
  check('after Retry the process cards are shown', (await cards.count()) === cardCount);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
