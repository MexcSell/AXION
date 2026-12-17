// api mode: the mission Hierarchy graph header count (web/src/features/mission/HierarchyGraph.tsx) and the
// Delegation card count (web/src/features/mission/WorkspaceTabs.tsx) use the singular for 1, as M-406 did for
// the graph's edge labels.
// The script loads the page's own copy of HierarchyGraph.tsx from the dev server and calls the label helpers:
// (1,1) reads "1 agent instance · 1 link", (3,0) reads "3 agent instances · 0 links",
// instancesLabel(1) reads "1 instance", instancesLabel(2) reads "2 instances".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh hierarchy-count-plural.mjs  (the base URL comes from _base.mjs)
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

try {
  await p.goto(`${base}/missions`, { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the app is loaded', await until(async () => (await p.locator('[data-journey="missions-ready"]').count()) > 0, 15000));

  const labels = await p.evaluate(async () => {
    const m = await import('/src/features/mission/HierarchyGraph.tsx');
    const h = m.hierarchyCountLabel;
    const i = m.instancesLabel;
    if (typeof h !== 'function' || typeof i !== 'function') return null;
    return { oneOne: h(1, 1), threeZero: h(3, 0), i1: i(1), i2: i(2) };
  });
  check('the label helpers are exported', !!labels, JSON.stringify(labels));
  if (labels) {
    check('(1,1) reads "1 agent instance · 1 link"', labels.oneOne === '1 agent instance · 1 link', labels.oneOne);
    check('(3,0) reads "3 agent instances · 0 links"', labels.threeZero === '3 agent instances · 0 links', labels.threeZero);
    check('instancesLabel(1) reads "1 instance"', labels.i1 === '1 instance', labels.i1);
    check('instancesLabel(2) reads "2 instances"', labels.i2 === '2 instances', labels.i2);
  }

  // both places really use the helpers (no hand-built plural templates left)
  const graph = await (await p.request.get(`${base}/src/features/mission/HierarchyGraph.tsx`)).text();
  check('the graph header uses the helper', /hierarchyCountLabel\(mc\.nodes\.length, mc\.edges\.length\)/.test(graph));
  check('no "} agent instances ·" template remains', !/\} agent instances ·/.test(graph));
  const tabs = await (await p.request.get(`${base}/src/features/mission/WorkspaceTabs.tsx`)).text();
  check('the Delegation card uses the helper', /instancesLabel\(mc\.nodes\.length\)/.test(tabs));
  check('no "} instances<" template remains', !/\} instances</.test(tabs));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
