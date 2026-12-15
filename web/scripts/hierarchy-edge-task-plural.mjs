// api mode: the delegated-edge label in the mission Hierarchy graph (web/src/features/mission/HierarchyGraph.tsx)
// uses the singular for 1, as M-401 to M-405 did elsewhere in the mission views.
// The script loads the page's own copy of HierarchyGraph.tsx from the dev server and calls the label helper
// the edge uses: a target with tasks=1 and one with an unknown count (falls back to 1) both read "1 task";
// tasks=3 reads "3 tasks".
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh hierarchy-edge-task-plural.mjs  (the base URL comes from _base.mjs)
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
    const f = m.delegatedEdgeLabel;
    if (typeof f !== 'function') return null;
    return { one: f(1), unknown: f(undefined), nul: f(null), three: f(3) };
  });
  check('the label helper is exported', !!labels, JSON.stringify(labels));
  if (labels) {
    check('tasks=1 reads "1 task"', labels.one === '1 task', labels.one);
    check('tasks unknown reads "1 task"', labels.unknown === '1 task', labels.unknown);
    check('tasks null reads "1 task"', labels.nul === '1 task', labels.nul);
    check('tasks=3 reads "3 tasks"', labels.three === '3 tasks', labels.three);
  }

  // the edge really uses the helper (no hand-built "N tasks" template left in the module)
  const code = await (await p.request.get(`${base}/src/features/mission/HierarchyGraph.tsx`)).text();
  check('the delegated edge uses the helper', /delegatedEdgeLabel\(nodeMap\[e\.to\]\?\.tasks\)/.test(code));
  check('no "?? 1} tasks" template remains', !/\?\? 1\} tasks/.test(code));
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
