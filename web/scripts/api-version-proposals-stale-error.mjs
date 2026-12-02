// api mode: a failed version-proposals read belongs to the agent it was asked for. useTickedRead (api/versionProposals.ts)
// returns the error only while it is for the current path (as api/playbooks.ts does), so switching agent after a failure
// shows "Loading proposals…" for the new agent, not the previous agent's "Version proposals not loaded" banner.
// The agent profile remounts per agent, so this script mounts the real VersionProposalList (from the Vite dev server, with
// the app's own React and stores) inside the signed-in page and changes its agentId prop in place, the way a hook's path
// changes without a remount:
// 1. GET /agents/A/version-proposals always answers 500: the "Version proposals not loaded" banner shows (data-version-proposals='error').
// 2. Switch to agent B, whose read is held: no banner, the list says loading (this is where A's error showed before the fix).
// 3. Release B's read (the real server answers): still no banner, and B's list shows (data-version-proposals='ready').
// Mocked failures hold for the whole run (StrictMode runs effects twice). Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-version-proposals-stale-error.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { wait: p, open }; };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const FAIL = { status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // two seeded agents, read through the signed-in page session
  const agents = (await (await p.request.get(base + '/api/v1/agents')).json()).agents ?? [];
  const ids = agents.map((a) => a.id);
  const A = ids.includes('coder-01') ? 'coder-01' : ids[0];
  const B = ids.find((x) => x && x !== A);
  check('two seeded agents to switch between', !!A && !!B, ids.join(','));

  let failed = 0, held = 0;
  const bGate = gate();
  await p.route(new RegExp(`/api/v1/agents/${esc(encodeURIComponent(A))}/version-proposals(\\?|$)`), (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    failed++; return route.fulfill(FAIL);
  });
  await p.route(new RegExp(`/api/v1/agents/${esc(encodeURIComponent(B))}/version-proposals(\\?|$)`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    held++; await bGate.wait;
    return route.continue();
  });

  // the dependency URLs the app itself uses (same module instances as the running app)
  const src = async (path) => (await (await p.request.get(base + path)).text());
  const texts = (await src('/src/main.tsx')) + '\n' + (await src('/src/features/agents/VersionProposals.tsx'));
  const dep = (file) => new RegExp(`"([^"]*/deps/${esc(file)}(?:\\?[^"]*)?)"`).exec(texts)?.[1] ?? null;
  const urls = { react: dep('react.js'), dom: dep('react-dom_client.js'), router: dep('react-router-dom.js') };
  check('the app\'s React, react-dom and router modules are found', !!urls.react && !!urls.dom && !!urls.router, JSON.stringify(urls));

  await p.evaluate(async ({ urls, A }) => {
    const pick = (m, k) => m[k] ?? m.default?.[k];
    const R = await import(urls.react), D = await import(urls.dom), RR = await import(urls.router);
    const { VersionProposalList } = await import('/src/features/agents/VersionProposals.tsx');
    const h = pick(R, 'createElement'), useState = pick(R, 'useState');
    const host = document.createElement('div');
    host.id = 'vp-stale-harness';
    document.body.appendChild(host);
    function Harness() {
      const [agentId, setAgentId] = useState(A);
      window.__vpSwitch = setAgentId;
      return h(pick(RR, 'MemoryRouter'), null, h('div', { 'data-harness-agent': agentId }, h(VersionProposalList, { agentId, compact: true })));
    }
    pick(D, 'createRoot')(host).render(h(Harness));
  }, { urls, A });

  const list = p.locator('#vp-stale-harness [data-version-proposals]');
  const banner = p.locator('#vp-stale-harness [role=alert]').filter({ hasText: 'Version proposals not loaded' });
  check('agent A failed: the "Version proposals not loaded" banner shows', await until(async () => (await banner.count()) === 1, 15000));
  check('agent A: the list says error', (await list.getAttribute('data-version-proposals')) === 'error');
  check('the mocked failure was served', failed > 0, `${failed} served`);

  await p.evaluate((B) => window.__vpSwitch(B), B);
  check('switched to agent B (same mounted list)', await until(async () => (await p.locator(`#vp-stale-harness [data-harness-agent="${B}"]`).count()) === 1, 5000));
  check('B\'s read was asked and is held', await until(async () => held > 0, 8000), `${held} held`);
  const loading = p.locator('#vp-stale-harness').getByText('Loading proposals…', { exact: true });
  check('agent B shows "Loading proposals…" while its read is held', await until(async () => (await loading.count()) === 1, 8000));
  check('no "Version proposals not loaded" banner for agent B while it loads', (await banner.count()) === 0);
  check('the list says loading, not error', (await list.getAttribute('data-version-proposals')) === 'loading', String(await list.getAttribute('data-version-proposals')));

  bGate.open();
  check('B\'s list shows after its read (data-version-proposals=ready)', await until(async () => (await list.getAttribute('data-version-proposals')) === 'ready', 10000));
  check('still no banner after B loaded', (await banner.count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
