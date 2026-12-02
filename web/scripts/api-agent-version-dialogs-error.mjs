// api mode: the Propose-change (DL-75) and Roll back (DL-76) dialogs when GET /agents/:id fails and nothing was loaded.
// The dialogs show the "could not be read" alert with Retry, and nothing says "loading" beside it: the 'from' chip and the
// diff area say "not loaded", and the disabled Submit / Roll back tooltips say the read failed.
// GET /agents/:id answers 500 while the failure flag is set (StrictMode runs effects twice); the flag is cleared just before
// the Retry click, after which the alert and the "not loaded" text are gone and the diff renders.
// Only Luca signs in (through _session.mjs).
// Run: ./scripts/api-e2e.sh api-agent-version-dialogs-error.mjs  (the base URL comes from _base.mjs)
import { chromium } from 'playwright';
import { signIn, settle } from './_session.mjs';
import { resolveBase } from './_base.mjs';
const base = resolveBase();
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 100) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.testhook', '1'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// every visible text and every title attribute inside the dialog
const dialogText = (sel) => p.evaluate((sel) => {
  const d = document.querySelector(sel);
  if (!d) return null;
  const titles = [...d.querySelectorAll('[title]')].map((e) => e.getAttribute('title') ?? '');
  return { text: d.innerText ?? '', titles };
}, sel);
const mentionsLoading = (t) => !!t && (/loading/i.test(t.text) || t.titles.some((x) => /loading/i.test(x)));

try {
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);

  // a seeded agent and its versions, read through the signed-in page session before the failure is set
  const agents = (await (await p.request.get(base + '/api/v1/agents')).json()).agents ?? [];
  const ids = agents.map((a) => a.id);
  const A = ids.includes('coder-01') ? 'coder-01' : ids[0];
  check('a seeded agent to open the dialogs for', !!A, ids.join(','));
  const detail = (await (await p.request.get(base + `/api/v1/agents/${encodeURIComponent(A)}`)).json()).agent ?? {};
  const versions = detail.versions ?? [];
  const versionId = (versions.find((v) => v.id !== detail.versionId) ?? versions[0])?.id;
  check('the agent has a version to roll back to', !!versionId, String(versions.length));

  const re = new RegExp(`/api/v1/agents/${esc(encodeURIComponent(A))}(\\?|$)`);
  let failing = true, failed = 0, passed = 0;
  await p.route(re, (route) => {
    if (route.request().method() !== 'GET') return route.continue().catch(() => {});
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure' }) }).catch(() => {}); }
    passed++;
    return route.continue().catch(() => {});
  });
  await until(async () => p.evaluate(() => !!window.__axion?.openDialog));

  // 1. Roll back while the read fails
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate(([agentId, versionId]) => window.__axion.openDialog('agent-rollback', { agentId, versionId }), [A, versionId]);
  const rb = p.locator('[data-dialog="DL-76"]');
  const rbAlert = rb.locator('[role=alert]').filter({ hasText: 'The versions could not be read' });
  check('Roll back: the "could not be read" alert shows', await until(async () => (await rbAlert.count()) === 1, 15000));
  check('Roll back: the mocked failure was served', failed > 0, String(failed));
  check('Roll back: the alert offers Retry', (await rbAlert.getByRole('button', { name: 'Retry' }).count()) === 1);
  const rbBtn = rb.getByRole('button', { name: 'Roll back', exact: true });
  check('Roll back: the Roll back button stays disabled', await rbBtn.isDisabled());
  const rbTitle = await rbBtn.getAttribute('title');
  check('Roll back: the button tooltip says the versions could not be read', rbTitle === 'The versions could not be read', String(rbTitle));
  const rbT = await dialogText('[data-dialog="DL-76"]');
  check('Roll back: no "loading" text or tooltip', !!rbT && !mentionsLoading(rbT), JSON.stringify(rbT).slice(0, 300));

  // 2. Propose a change while the read fails
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate((agentId) => window.__axion.openDialog('agent-version-propose', { agentId }), A);
  const pr = p.locator('[data-dialog="DL-75"]');
  const prAlert = pr.locator('[role=alert]').filter({ hasText: 'The active version could not be read' });
  check('Propose: the "could not be read" alert shows', await until(async () => (await prAlert.count()) === 1, 15000));
  const retry = prAlert.getByRole('button', { name: 'Retry' });
  check('Propose: the alert offers Retry', (await retry.count()) === 1);
  const submit = pr.getByRole('button', { name: 'Submit proposal' });
  check('Propose: Submit stays disabled', await submit.isDisabled());
  const subTitle = await submit.getAttribute('title');
  check('Propose: the Submit tooltip says the active version could not be read', subTitle === 'The active version could not be read', String(subTitle));
  check('Propose: the "from" chip says "not loaded"', (await pr.locator('[role=status]').filter({ hasText: /^not loaded$/ }).count()) >= 1);
  const diffArea = pr.locator('[data-dialog-diff]');
  check('Propose: the diff area says "not loaded"', ((await diffArea.innerText()) ?? '').trim() === 'not loaded', await diffArea.innerText());
  const prT = await dialogText('[data-dialog="DL-75"]');
  check('Propose: no "loading" text or tooltip', !!prT && !mentionsLoading(prT), JSON.stringify(prT).slice(0, 300));
  check('no read was let through before the Retry click', passed === 0, String(passed));

  // 3. Retry succeeds
  failing = false;
  await retry.click();
  check('Retry re-reads the agent', await until(async () => passed > 0, 8000, 25), String(passed));
  check('Propose: after Retry the alert is gone', await until(async () => (await prAlert.count()) === 0, 10000));
  check('Propose: after Retry the diff renders', await until(async () => /No change yet/.test(await diffArea.innerText()), 10000), await diffArea.innerText());
  const prT2 = await dialogText('[data-dialog="DL-75"]');
  check('Propose: after Retry no "not loaded" or "loading" text', !!prT2 && !/not loaded/i.test(prT2.text) && !mentionsLoading(prT2), JSON.stringify(prT2).slice(0, 300));
  const subTitle2 = await submit.getAttribute('title');
  check('Propose: after Retry the Submit tooltip no longer says the read failed', subTitle2 !== 'The active version could not be read', String(subTitle2));

  // the Roll back dialog reads the agent again and shows no error either
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate(([agentId, versionId]) => window.__axion.openDialog('agent-rollback', { agentId, versionId }), [A, versionId]);
  check('Roll back: reopened after Retry', await until(async () => (await rb.count()) === 1, 10000));
  check('Roll back: the button tooltip moves past the read', await until(async () => {
    const t = await rbBtn.getAttribute('title');
    return t !== 'The versions could not be read' && t !== 'Loading versions…';
  }, 10000), String(await rbBtn.getAttribute('title')));
  check('Roll back: after Retry no alert', (await rbAlert.count()) === 0);
  await p.unroute(re).catch(() => {});
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
