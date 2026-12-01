// api mode: the Skill ratings panel (Agent Profile › Performance) when GET /agents/:id/skills fails (until Retry).
// The panel shows the error in a role=alert holding a Retry button ([data-skills-retry]); clicking it reads the ratings
// again, the rows render and the alert is gone. No page errors.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-skill-vector-retry.mjs"  (the base URL comes from _base.mjs)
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
  // a seeded agent (read through the API request context, which page.route does not intercept)
  const list = await (await p.request.get(base + '/api/v1/agents')).json().catch(() => ({}));
  const agent = (list.agents ?? []).find((a) => a.id !== 'gm') ?? list.agents?.[0];
  check('an agent exists', !!agent?.id);
  if (agent?.id) {
    // every GET of this agent's skills (not /skills/compare) answers 500 until just before the Retry click
    // (StrictMode runs the effect twice in the dev server, so a fail-once mock would be used up by a discarded run)
    const SKILLS = new RegExp(`/api/v1/agents/${encodeURIComponent(agent.id)}/skills(\\?|$)`);
    let failing = true, failed = 0, through = 0;
    await p.route(SKILLS, (route) => {
      if (route.request().method() === 'GET' && failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }); }
      if (route.request().method() === 'GET') through++;
      return route.continue();
    });

    await p.goto(base + `/agents/${agent.id}?tab=performance`, { waitUntil: 'domcontentloaded' });
    const panel = p.locator('[data-testid="skill-vector"]');
    if (!(await until(async () => (await panel.count()) === 1, 10000))) {
      // fall back to the tab itself if the query did not select it
      await p.getByRole('tab', { name: 'Performance' }).first().click().catch(() => {});
    }
    check('the skill ratings panel is shown', await until(async () => (await panel.count()) === 1, 10000));
    const alert = panel.locator('[role=alert]');
    check('the failed load shows a role=alert in the panel', await until(async () => (await alert.count()) === 1, 15000));
    check('the mocked failure was served', failed > 0, String(failed));
    const retry = alert.locator('[data-skills-retry]');
    check('the alert offers a Retry button', (await retry.count()) === 1 && (await retry.innerText()).trim() === 'Retry');
    check('no rows are shown while the read fails', (await panel.locator('.sk-row').count()) === 0);

    check('no request got through before the Retry click', through === 0, `through ${through}`);
    failing = false;
    await retry.click();
    check('the Retry click sends the read within about 2 s', await until(async () => through > 0, 2000, 25), `through ${through}`);
    await settle(p);
    check('after Retry the ratings render (8 class rows)', await until(async () => (await panel.locator('.sk-row').count()) === 8, 15000));
    check('after Retry the alert is gone', await until(async () => (await alert.count()) === 0, 5000));
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
