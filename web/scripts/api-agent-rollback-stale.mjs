// api mode: the Roll back dialog (DL-76) when a re-read of GET /agents/:id fails after a good load. The kept active → target
// version chips stay, a role=alert [data-stale="versions"] says the versions shown may be out of date with Retry, and
// Roll back is disabled (its title gives that reason) until a re-read works.
// GET /agents/:id answers the agent read before the route was set (plus one older version if the seed has only one), so the
// dialog has a version to roll back to; it answers 500 while a flag is set (StrictMode runs effects twice), and the flag is
// cleared just before the Retry click. The re-read is triggered inside the dialog: a Roll back click whose POST is mocked to
// be refused (so nothing changes on the server) makes the dialog read the agent again.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-agent-rollback-stale.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca'); // the administrator
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  const agents = (await (await p.request.get(base + '/api/v1/agents')).json()).agents ?? [];
  const ids = agents.map((a) => a.id);
  const A = ids.includes('coder-01') ? 'coder-01' : ids[0];
  check('a seeded agent to open the dialog for', !!A, ids.join(','));
  const detail = (await (await p.request.get(base + `/api/v1/agents/${encodeURIComponent(A)}`)).json()).agent ?? {};
  const versions = Array.isArray(detail.versions) ? [...detail.versions] : [];
  const active = versions.find((v) => v.id === detail.versionId);
  check('the agent read shows its active version', !!active, String(versions.length));
  let target = versions.find((v) => v.id !== detail.versionId);
  if (!target && active) { // one version only: add an older one with another configuration to roll back to
    target = { ...active, id: 'v-rollback-stale-older', seq: 0, label: 'v0.0.1-older', parentVersionId: null, skills: [...active.skills, 'rollback-stale-skill'] };
    versions.push(target);
  }
  const body = JSON.stringify({ agent: { ...detail, versions } });

  // GET /agents/:id: the recorded answer, or 500 while `failing`; POST /agents/:id/rollback: always refused (nothing changes)
  let failing = false, failed = 0, served = 0, posts = 0;
  const reRead = new RegExp(`/api/v1/agents/${esc(encodeURIComponent(A))}(\\?|$)`);
  const reRollback = new RegExp(`/api/v1/agents/${esc(encodeURIComponent(A))}/rollback(\\?|$)`);
  await p.route(reRead, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    served++;
    return route.fulfill({ status: 200, contentType: 'application/json', body }).catch(() => {});
  });
  await p.route(reRollback, (route) => {
    if (route.request().method() !== 'POST') return route.continue().catch(() => {});
    posts++;
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'AGENT_CHANGED', message: 'mocked refusal' }) }).catch(() => {});
  });
  await until(async () => p.evaluate(() => !!window.__axion?.openDialog));

  // 1. open the dialog and let it load
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate(([agentId, versionId]) => window.__axion.openDialog('agent-rollback', { agentId, versionId }), [A, target?.id]);
  const rb = p.locator('[data-dialog="DL-76"]');
  const pair = rb.locator('[data-rollback-pair]');
  const stale = rb.locator('[role=alert][data-stale="versions"]');
  const rbBtn = rb.getByRole('button', { name: 'Roll back', exact: true });
  const pairShows = async () => { const t = await pair.innerText(); return t.includes(active.label) && t.includes(target.label); };
  check('the dialog opens', await until(async () => (await rb.count()) === 1, 10000));
  check('the dialog loads the active and target versions', await until(pairShows, 15000), await pair.innerText().catch(() => '?'));
  await rb.locator('#rb-why').fill('Checking the stale re-read.');
  check('after a good load and a reason, Roll back is enabled', await until(async () => !(await rbBtn.isDisabled()), 5000), String(await rbBtn.getAttribute('title')));
  check('no stale alert after a good load', (await stale.count()) === 0);

  // 2. the re-read fails: a refused Roll back makes the dialog read the agent again
  failing = true;
  const servedAtFail = served;
  await rbBtn.click();
  check('the mocked rollback was refused', await until(async () => posts > 0, 5000), String(posts));
  check('the re-read got the mocked failure', await until(async () => failed > 0, 10000), String(failed));
  check('a role=alert stale banner appears', await until(async () => (await stale.count()) === 1, 10000));
  const text = (await stale.count()) ? await stale.innerText() : '';
  check('the alert says the versions may be out of date', text.includes('may be out of date'), text);
  check('the alert offers Retry', (await stale.getByRole('button', { name: 'Retry' }).count()) === 1);
  check('the first-load "could not be read" text is not shown', !(await rb.innerText()).includes('The versions could not be read'));
  check('the kept version chips are still shown', await pairShows(), await pair.innerText());
  check('Roll back is disabled', await rbBtn.isDisabled());
  const title = await rbBtn.getAttribute('title');
  check('the Roll back title gives the reason', /may be out of date/.test(title ?? ''), String(title));

  // 3. the route works again; Retry reads again and Roll back is enabled
  check('no read was let through while failing', served === servedAtFail, `served ${served} of ${servedAtFail}`);
  const before = served;
  failing = false;
  await stale.getByRole('button', { name: 'Retry' }).click();
  check('Retry reads the agent again', await until(async () => served > before, 8000, 25), `served ${served}`);
  check('after Retry the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry Roll back is enabled again', await until(async () => !(await rbBtn.isDisabled()), 10000), String(await rbBtn.getAttribute('title')));
  check('after Retry the version chips are shown', await pairShows(), await pair.innerText());
  await p.unroute(reRead).catch(() => {});
  await p.unroute(reRollback).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
