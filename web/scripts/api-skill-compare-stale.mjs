// api mode: the Skill ratings panel (Agent Profile › Performance) never shows the previous agent's comparison while a new one loads.
// GET /agents/:id/skills/compare is answered by a mock: the first agent gets "distinguishable" on every class, the second
// "indistinguishable", and the second answer is held until the script releases it. While it waits the panel shows
// "Comparing…" and no verdict chip (none of the first agent's); after it answers, every chip is the second agent's verdict.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-skill-compare-stale.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const CLASSES = [['research', 'Research'], ['writing', 'Writing'], ['coding', 'Coding'], ['data', 'Data'], ['browsing', 'Browsing'], ['planning', 'Planning'], ['review', 'Review'], ['communication', 'Communication']];
const compareBody = (agentId, withId, verdict) => JSON.stringify({ compare: {
  agentId, withId, method: 'mocked',
  classes: CLASSES.map(([classId, label]) => ({ classId, label, verdict, reason: `mocked ${verdict} for ${withId}.`, sharedLevels: [2, 3] })),
} });
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  // a seeded agent (read through the API request context, which page.route does not intercept)
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const agent = (list.agents ?? []).find((a) => a.id !== 'gm') ?? list.agents?.[0];
  check('an agent exists', !!agent?.id);
  if (agent?.id) {
    let first = '', second = '';
    let release = () => {};
    const held = new Promise((r) => { release = r; });
    let firstServed = 0, secondAsked = 0, secondServed = 0;
    const COMPARE = new RegExp(`/api/v1/agents/${encodeURIComponent(agent.id)}/skills/compare\\?`);
    await p.route(COMPARE, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const withId = new URL(route.request().url()).searchParams.get('with') ?? '';
      if (withId && withId === second) {
        secondAsked++;
        await held; // the second agent's comparison waits until the script has looked at the panel
        secondServed++;
        return route.fulfill({ status: 200, contentType: 'application/json', body: compareBody(agent.id, withId, 'indistinguishable') });
      }
      if (withId && withId === first) firstServed++;
      return route.fulfill({ status: 200, contentType: 'application/json', body: compareBody(agent.id, withId, 'distinguishable') });
    });

    await p.goto(base + `/agents/${agent.id}?tab=performance`, { waitUntil: 'domcontentloaded' });
    const panel = p.locator('[data-testid="skill-vector"]');
    if (!(await until(async () => (await panel.count()) === 1, 10000))) {
      // fall back to the tab itself if the query did not select it
      await p.getByRole('tab', { name: 'Performance' }).first().click().catch(() => {});
    }
    check('the skill ratings panel is shown', await until(async () => (await panel.count()) === 1, 10000));
    await settle(p);
    check('the ratings render (8 class rows)', await until(async () => (await panel.locator('.sk-row').count()) === 8, 15000));

    const select = panel.locator('select[aria-label="Compare with another agent"]');
    let opts = [];
    await until(async () => {
      opts = await select.locator('option').evaluateAll((os) => os.map((o) => ({ value: o.value, name: (o.textContent ?? '').trim() })).filter((o) => o.value));
      return opts.length >= 2;
    }, 10000);
    check('at least two other agents can be compared with', opts.length >= 2, String(opts.length));
    if (opts.length >= 2) {
      first = opts[0].value; second = opts[1].value;
      const chips = panel.locator('[data-verdict]');
      const head = panel.locator('.sk-head');

      await select.selectOption(first);
      check('the first comparison shows its verdicts (8 distinguishable)', await until(async () => (await panel.locator('[data-verdict="distinguishable"]').count()) === 8, 10000), `served ${firstServed}`);
      check('the header names the first agent', await until(async () => ((await head.textContent() ?? '')).includes(`vs ${opts[0].name}`), 5000));

      await select.selectOption(second);
      check('the second comparison was asked for', await until(async () => secondAsked > 0, 5000), `asked ${secondAsked}`);
      check('while it waits the panel shows "Comparing…"', await until(async () => (await panel.getByText('Comparing…', { exact: true }).count()) === 1, 5000));
      // sample for a while: no chip of the first agent (no chip at all) and no "vs <name>" header while the answer is held
      let leaked = 0, samples = 0;
      await until(async () => {
        samples++;
        const n = await chips.count();
        const h = (await head.count()) ? (await head.textContent() ?? '') : '';
        if (n > 0 || h.includes('vs ')) leaked++;
        return samples >= 10;
      }, 5000, 80);
      check('while it waits no verdict chip of the first agent is shown', leaked === 0 && (await chips.count()) === 0, `leaked in ${leaked} of ${samples} samples`);
      check('while it waits the comparison is still held', secondServed === 0, `served ${secondServed}`);

      release();
      check('after it answers the verdicts are the second agent\'s (8 indistinguishable)', await until(async () => (await panel.locator('[data-verdict="indistinguishable"]').count()) === 8, 10000), `served ${secondServed}`);
      check('after it answers no first-agent verdict is left', (await panel.locator('[data-verdict="distinguishable"]').count()) === 0);
      check('after it answers the header names the second agent', await until(async () => ((await head.textContent() ?? '')).includes(`vs ${opts[1].name}`), 5000));
      check('after it answers "Comparing…" is gone', await until(async () => (await panel.getByText('Comparing…', { exact: true }).count()) === 0, 5000));
    }
    release();
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
