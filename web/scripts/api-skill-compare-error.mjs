// api mode: the Skill ratings panel (Agent Profile › Performance) when GET /agents/:id/skills/compare fails (until Retry).
// After picking an agent in "Compare with", the panel shows "Comparison not loaded: <error>" in a role=alert holding a Retry
// button ([data-skills-compare-retry]); clicking it reads the comparison again, the verdict chips appear and the alert is gone.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-skill-compare-error.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const CLASSES = [['research', 'Research'], ['writing', 'Writing'], ['coding', 'Coding'], ['data', 'Data'], ['browsing', 'Browsing'], ['planning', 'Planning'], ['review', 'Review'], ['communication', 'Communication']];
const compareBody = (agentId, withId) => JSON.stringify({ compare: {
  agentId, withId, method: 'mocked',
  classes: CLASSES.map(([classId, label]) => ({ classId, label, verdict: 'indistinguishable', reason: `mocked for ${withId}.`, sharedLevels: [2, 3] })),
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
    // every compare GET answers 500 until just before the Retry click
    // (StrictMode runs the effect twice in the dev server, so a fail-once mock would be used up by a discarded run)
    let failing = true, failed = 0, served = 0;
    const COMPARE = new RegExp(`/api/v1/agents/${encodeURIComponent(agent.id)}/skills/compare\\?`);
    await p.route(COMPARE, (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked compare failure' }) }); }
      served++;
      const withId = new URL(route.request().url()).searchParams.get('with') ?? '';
      return route.fulfill({ status: 200, contentType: 'application/json', body: compareBody(agent.id, withId) });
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
      opts = await select.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
      return opts.length >= 1;
    }, 10000);
    check('another agent can be compared with', opts.length >= 1, String(opts.length));
    if (opts.length >= 1) {
      await select.selectOption(opts[0]);
      const alert = panel.locator('[role=alert]');
      check('the failed comparison shows a role=alert in the panel', await until(async () => (await alert.count()) === 1, 15000));
      check('the mocked failure was served', failed > 0, String(failed));
      const text = (await alert.count()) ? (await alert.innerText()) : '';
      check('the alert says "Comparison not loaded" with the error', text.includes('Comparison not loaded') && text.includes('mocked compare failure'), text.slice(0, 120));
      const retry = alert.locator('[data-skills-compare-retry]');
      check('the alert offers a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
      check('no verdict chip is shown while the read fails', (await panel.locator('[data-verdict]').count()) === 0);

      check('no comparison got through before the Retry click', served === 0, `served ${served}`);
      failing = false;
      await retry.click();
      check('the Retry click sends the read within about 2 s', await until(async () => served > 0, 2000, 25), `served ${served}`);
      check('after Retry the verdict chips appear (8)', await until(async () => (await panel.locator('[data-verdict]').count()) === 8, 10000));
      check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
    }
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
