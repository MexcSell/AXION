// api mode: the mission header's Activity line ('{n} agents · measured once agents execute') and the StaffingCard
// 'Staffed' chip (plan + executor) say '1 agent' for one and 'N agents' otherwise, never '1 agents'.
// The script creates two missions of its own (_mission.mjs) and rewrites their GET /missions and /missions/:id answers:
// one with a single assigned agent and an empty, finished staffing plan; one with 3 agents and a plan of 2 (3 with the executor).
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/mission-card-agent-count.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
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
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };

try {
  const one = await newMission(p, base, 'agent-count-one');
  const three = await newMission(p, base, 'agent-count-three');
  check('two missions of our own were created', !!one && !!three, `${one ?? 'none'} / ${three ?? 'none'}`);
  if (one && three) {
    const shape = {
      [one]: { agentIds: ['gm'], plan: [] },
      [three]: { agentIds: ['gm', 'coder-01', 'tester-01'], plan: [{ agentId: 'coder-01', why: 'writes the code' }, { agentId: 'tester-01', why: 'checks it' }] },
    };
    const patch = (m) => {
      const s = m && shape[m.id];
      if (!s) return m;
      return { ...m, agentIds: s.agentIds, staffing: { ...(m.staffing ?? {}), stage: 'working', plan: s.plan, joined: s.plan.length, log: m.staffing?.log ?? [], stalled: undefined } };
    };
    // only the mission list and a single mission read, never their sub-resources (hierarchy, tasks, …)
    const re = /\/api\/v1\/missions(\/[^/?]+)?(\?.*)?$/;
    let served = 0;
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const r = await p.request.get(route.request().url());
      const body = await r.json().catch(() => null);
      if (!r.ok() || !body) return route.fulfill({ status: r.status(), contentType: 'application/json', body: body ? JSON.stringify(body) : '{}' });
      if (Array.isArray(body.missions)) body.missions = body.missions.map(patch);
      if (body.mission) body.mission = patch(body.mission);
      served++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });

    const activity = p.locator('.mw-header .mc-budget > div.dim').first();
    const chip = p.locator('.stf .chip').first();
    const read = async (l) => ((await l.textContent().catch(() => '')) ?? '').trim();

    await goto(`/missions/${one}?tab=overview`);
    check('the rewritten mission answers were served', await until(async () => served > 0, 15000), String(served));
    check('1 agent: the Activity line reads "1 agent ·"', await until(async () => (await read(activity)).startsWith('1 agent ·'), 15000), await read(activity));
    check('1 agent: the Activity line does not say "1 agents"', !(await read(activity)).includes('1 agents'), await read(activity));
    check('1 agent: the Staffed chip reads "1 agent"', await until(async () => (await read(chip)) === '1 agent', 15000), await read(chip));
    check('1 agent: the staffing card does not say "1 agents"', !((await p.locator('.stf').first().textContent().catch(() => '')) ?? '').includes('1 agents'));

    await goto(`/missions/${three}?tab=overview`);
    check('3 agents: the Activity line reads "3 agents ·"', await until(async () => (await read(activity)).startsWith('3 agents ·'), 15000), await read(activity));
    check('3 agents: the Staffed chip reads "3 agents"', await until(async () => (await read(chip)) === '3 agents', 15000), await read(chip));
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
