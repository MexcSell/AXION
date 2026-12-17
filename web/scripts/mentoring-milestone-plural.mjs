// api mode: the mentoring plan progress chip uses the singular for a one-milestone plan.
// Two real plans are created through the signed-in page session: one milestone for coder-01, three for analyst-01.
// Agent profile > Mentoring: coder-01's chip reads '0 of 1 milestone done', analyst-01's reads '0 of 3 milestones done'.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh mentoring-milestone-plural.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the first name is the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me?.csrf ?? '';
  const reevalOn = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
  const cases = [
    { agent: 'coder-01', milestones: ['Only milestone'], text: '0 of 1 milestone done', progress: '0/1' },
    { agent: 'analyst-01', milestones: ['First milestone', 'Second milestone', 'Third milestone'], text: '0 of 3 milestones done', progress: '0/3' },
  ];
  let n = 0;
  for (const c of cases) {
    const r = await p.request.post(base + `/api/v1/agents/${c.agent}/mentoring`, {
      headers: { 'x-csrf': csrf, 'idempotency-key': `milestone-plural-${Date.now()}-${n++}` },
      data: { mentorId: 'mentor-01', skill: `Plural check ${c.milestones.length}`, milestones: c.milestones, reevalOn },
    });
    const plan = (await r.json().catch(() => ({}))).plan;
    check(`${c.agent}: a plan with ${c.milestones.length} milestone(s) is created`, r.status() === 201 && plan?.milestonesTotal === c.milestones.length, `${r.status()}`);
    if (!plan) continue;
    await p.goto(base + `/agents/${c.agent}?tab=mentoring`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    const chip = p.locator(`[data-mentoring-plan="${plan.id}"] [data-progress="${c.progress}"]`);
    check(`${c.agent}: the progress chip shows`, await until(async () => (await chip.count()) === 1, 15000));
    const txt = (await chip.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    check(`${c.agent}: the chip reads '${c.text}'`, txt === c.text, txt);
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
