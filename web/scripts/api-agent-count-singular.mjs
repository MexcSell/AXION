// api mode: the agent totals on the Agents › Hierarchy GM card (web/src/features/agents/AgentHierarchy.tsx) and in the
// collapsed rail status tooltip (web/src/components/layout/Rail.tsx) use the singular for 1, as the department cards and
// the tooltip's own mission count already do (and as M-413 did for "1/1 task").
//   - a tenant whose only agent is the GM: the GM card reads "General Manager · 1 agent" and the tooltip has "1/1 agent ·";
//   - with two agents both say "agents" ("General Manager · 2 agents", "2/2 agents ·").
// The script answers the agent catalog read (GET /agents) with the server's own GM (plus one more agent for the second
// case), so the counts do not depend on the seed. Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-agent-count-singular.mjs  (the base URL comes from _base.mjs)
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
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced', railCollapsed: true }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const word = (n) => `${n} ${n === 1 ? 'agent' : 'agents'}`;
const ONE_AGENTS = /(^|[^\d.,])1 agents\b/;
const norm = (s) => (s ?? '').replace(/\s+/g, ' ').trim();

try {
  const real = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const all = real.agents ?? [];
  const gm = all.find((a) => a.id === 'gm');
  const other = all.find((a) => a.id !== 'gm');
  check('the server has a GM and another agent', !!gm && !!other, `${all.length} agents`);
  if (!gm || !other) throw new Error('no agents to answer with');

  let n = 1;
  let listed = 0;
  const AGENTS_LIST = /\/api\/v1\/agents(\?.*)?$/;
  await p.route(AGENTS_LIST, async (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    listed++;
    const agents = (n === 1 ? [gm] : [gm, other]).map((a) => ({ ...a, status: 'idle' }));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ agents }) }).catch(() => {});
  });

  for (const k of [1, 2]) {
    n = k;
    listed = 0;
    await p.goto(`${base}/operations?tab=agents&sub=directory&view=hierarchy`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    check(`${k}: the agent catalog read was answered`, await until(async () => listed > 0, 15000), `listed ${listed}`);

    // ------------------------------------------------------------ Hierarchy GM card
    const sub = p.locator('.ah-gm .dim').filter({ hasText: /General Manager/ }).first();
    const subText = async () => norm(await sub.textContent().catch(() => ''));
    const want = `General Manager · ${word(k)}`;
    check(`${k}: the GM card reads "${want}"`, await until(async () => (await subText()) === want, 15000), await subText());
    check(`${k}: the GM card has no "1 agents"`, !ONE_AGENTS.test(await subText()), await subText());

    // ------------------------------------------------------------ collapsed rail: status tooltip
    const mini = p.locator('.rail .core-mini').first();
    check(`${k}: the rail is collapsed (mini core shown)`, await until(async () => (await mini.count()) === 1, 10000));
    await mini.focus();
    const tip = p.locator('.tooltip').filter({ hasText: /System online/ }).first();
    const tipText = async () => norm(await tip.textContent().catch(() => ''));
    const part = `${k}/${word(k)} ·`;
    check(`${k}: the rail status tooltip contains "${part}"`, await until(async () => (await tipText()).includes(part), 10000), await tipText());
    check(`${k}: the rail status tooltip has no "1 agents"`, !/\/1 agents\b/.test(await tipText()), await tipText());
    await mini.blur().catch(() => {});
  }
  await p.unroute(AGENTS_LIST).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
