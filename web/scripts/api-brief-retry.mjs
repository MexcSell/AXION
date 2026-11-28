// api mode: the task drawer (DL-13) when its delegation-brief load fails. GET /missions/:id/delegation-briefs answers 500
// for the first load: the role=alert error offers Retry. Then the next read is held open, Retry is clicked, and the drawer
// shows "Loading…" (role=status) with the old error gone; the read is let through and the brief card renders, no alert.
// The script creates its own mission with one task (e2e-task-fixture.ts). The task gets a root brief first (recorded through the API) if it has none, so there is a card to show.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-brief-retry.mjs"  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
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
const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
let csrf = '', k = 0;
const call = async (method, path, data) => {
  if (!csrf && method !== 'GET') csrf = (await (await p.request.get(base + '/api/v1/me')).json()).me.csrf;
  const headers = method !== 'GET' ? { 'x-csrf': csrf, 'idempotency-key': `brief-retry-${Date.now()}-${k++}` } : {};
  const r = method === 'GET' ? await p.request.get(base + '/api/v1' + path) : await p.request.post(base + '/api/v1' + path, { data, headers });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
};

try {
  // a task of a mission of our own whose drawer shows a brief card (the same match as the drawer: by taskId, else by the
  // owner's instance). G1: not the seeded M-126, which the web client hides (DEMO, d637bc6c); a real mission gets no
  // tasks, so server/src/cli/e2e-task-fixture.ts adds one once the mission's staffing has started
  const created = await call('POST', '/missions', { text: 'Brief retry check mission.', files: [], shared: false });
  const mid = created.body.mission?.id;
  const staffed = !!mid && await until(async () => ((await call('GET', `/missions/${mid}/hierarchy`)).body.nodes ?? []).length > 0, 30000, 300);
  const fx = staffed ? JSON.parse(execFileSync('node', ['--env-file=.env', '--import', 'tsx', 'src/cli/e2e-task-fixture.ts', mid], { cwd: new URL('../../server/', import.meta.url).pathname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim().split('\n').pop()) : null;
  const tasks = fx ? (await call('GET', `/missions/${mid}/tasks`)).body : null;
  const task = Array.isArray(tasks) ? tasks.find((t) => t.id === fx.taskId) : null;
  check('a mission of our own has a task', !!task, `mission ${mid ?? 'none'} (${created.status})`);
  if (task) {
    const hasBrief = async () => ((await call('GET', `/missions/${mid}/delegation-briefs`)).body.briefs ?? []).some((x) => x.taskId === task.id || x.toInstanceId === `${mid}:${task.owner}`);
    if (!(await hasBrief())) {
      const hier = (await call('GET', `/missions/${mid}/hierarchy`)).body;
      const node = (hier.nodes ?? []).find((n) => n.instanceId === `${mid}:${task.owner}`) ?? (hier.nodes ?? []).find((n) => n.agentId === task.owner);
      const brief = { goal: 'Retry check', acceptance: ['The brief card renders after Retry'], capabilities: [{ kind: 'read' }], escalation: 'Ask the owner' };
      const r = node ? await call('POST', `/missions/${mid}/delegation-briefs`, { toInstanceId: node.instanceId, brief }) : { status: 0, body: {} };
      check('a root brief for the task owner was recorded', r.status === 201, r.body.message ?? '');
    }
    check('the task has a brief on the server', await hasBrief());

    // fail while `mode` is 'fail' (a dev StrictMode double effect may send the first load twice), hold while 'hold'
    const re = /\/api\/v1\/missions\/[^/]+\/delegation-briefs/;
    let mode = 'fail', failed = 0, held = 0, release;
    const open = new Promise((r) => { release = r; });
    await p.route(re, async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      if (mode === 'fail') { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }); }
      if (mode === 'hold') { held++; await open; }
      return route.continue().catch(() => {});
    });
    await goto(`/missions/${mid}?tab=task-flow`);
    await p.locator(`[aria-label^="${task.id} "]`).first().click({ timeout: 15000 });
    const dlg = p.locator('[role="dialog"]').first();
    await dlg.waitFor({ timeout: 8000 });
    const alert = dlg.locator('[role=alert][data-brief-error]');
    const card = dlg.locator('[data-testid="delegation-brief"]');
    const loading = dlg.locator('[role=status]', { hasText: /^Loading…$/ });
    check('Task drawer: the failed brief load shows a role=alert error', await until(async () => (await alert.count()) === 1, 15000));
    check('Task drawer: the mocked failure was served', failed > 0, String(failed));
    check('Task drawer: no brief card while the load failed', (await card.count()) === 0);
    const retry = alert.getByRole('button', { name: 'Retry' });
    check('Task drawer: the alert offers Retry', (await retry.count()) === 1);

    mode = 'hold';
    await retry.click();
    check('Task drawer: Retry re-reads the briefs', await until(async () => held > 0, 8000), String(held));
    check('Task drawer: during the re-read "Loading…" shows (loading is true)', await until(async () => (await loading.count()) === 1, 8000));
    check('Task drawer: during the re-read the old error is gone', (await alert.count()) === 0);

    mode = 'pass';
    release();
    check('Task drawer: after Retry the brief card renders', await until(async () => (await card.count()) === 1, 10000));
    check('Task drawer: after Retry the error is gone', (await alert.count()) === 0 && (await dlg.locator('[role=alert]', { hasText: 'mocked failure' }).count()) === 0);
    check('Task drawer: after Retry the loading text is gone', (await loading.count()) === 0);
    await p.unroute(re).catch(() => {});
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
