// api mode: the Tag a failure dialog (DL-78) on a subject with no tags, after a failed refresh. GET /failure-tags first answers
// a fixed subject with an empty tag list ("No tags yet."); then, while the failure flag is set, it answers 500 and a (mocked)
// Tag failure write bumps a refresh. The [data-tags-stale] alert appears and "No tags yet." is gone (the list may be out of date).
// The flag is cleared just before the Retry click (StrictMode runs effects twice in dev): the alert goes and "No tags yet." returns.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-failure-tags-stale-empty.mjs"  (the base URL comes from _base.mjs)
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

const SUBJECT = 'T-STALE-EMPTY';
const now = new Date().toISOString();
const tag = (id) => ({
  id, subjectKind: 'task', subjectId: SUBJECT, missionId: 'M-STALE-EMPTY', taxonomyVersion: 'fixture',
  modeId: 'FM-1.3', modeName: 'Step repetition', categoryId: 'FC1', categoryName: 'Specification', note: null,
  taggedBy: 'agent-fixture', taggedByName: 'Fixture agent', taggedByKind: 'agent', status: 'proposed', selfConfirmed: false, createdAt: now,
  decidedBy: null, decidedByName: null, decidedAt: null, attributions: [], attributionDisagreements: 0,
  detectionChannel: null, detectedAfterSeconds: null, mechanism: null, controlExpected: null, controlCaught: null, detectionNote: null,
});
const body = { subject: { kind: 'task', id: SUBJECT, missionId: 'M-STALE-EMPTY', demo: false, failed: true, retried: false }, tags: [] };

try {
  // GETs answer an empty tag list; while `failing` is set they answer 500. The write is mocked so no record changes.
  let failing = false, failed = 0, served = 0, tagged = 0;
  await p.route(/\/api\/v1\/failure-tags\?/, (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (failing) { failed++; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'INTERNAL', message: 'mocked failure.' }) }).catch(() => {}); }
    served++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
  });
  await p.route(/\/api\/v1\/failure-tags$/, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    tagged++;
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag: tag('FT-STALE-EMPTY-NEW') }) }).catch(() => {});
  });

  await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
  check('the test hook is available', await until(async () => p.evaluate(() => !!window.__axion?.openDialog)));
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate((id) => window.__axion.openDialog('failure-tag', { subjectKind: 'task', subjectId: id }), SUBJECT);

  const list = p.locator('[data-tag-list]');
  const empty = list.getByText('No tags yet.', { exact: true });
  const stale = p.locator('[data-tags-stale]');
  check('"No tags yet." is shown for a subject with no tags', await until(async () => (await empty.count()) === 1, 15000), `served ${served}`);
  check('no stale alert before a failure', (await stale.count()) === 0);

  // later reads fail; a Tag failure write bumps the refresh
  failing = true;
  await p.locator('[data-mode-picker] [data-mode]').first().click();
  const submit = p.locator('[data-tag-submit]');
  check('Tag failure is enabled once a mode is chosen', await until(async () => await submit.isEnabled(), 5000));
  await submit.click();
  check('the Tag failure write was sent', await until(async () => tagged > 0, 5000), String(tagged));
  check('the bumped refresh got the mocked failure', await until(async () => failed > 0, 10000), String(failed));

  check('a data-tags-stale alert appears', await until(async () => (await stale.count()) === 1 && (await stale.isVisible()), 10000));
  check('"No tags yet." is absent while stale', await until(async () => (await p.getByText('No tags yet.', { exact: true }).count()) === 0, 5000));
  check('a neutral "Tags not refreshed." is shown instead', (await list.getByText('Tags not refreshed.', { exact: true }).count()) === 1);
  check('the "Tags not loaded" state is not shown', (await p.locator('[data-tags-error]').count()) === 0);
  const retry = stale.getByRole('button', { name: /Retry/ });
  check('the alert has a Retry button', (await retry.count()) === 1);

  failing = false;
  const before = served;
  await retry.click();
  check('the Retry click sends the read', await until(async () => served > before, 5000, 25), `served ${served}`);
  check('after Retry the stale alert is gone', await until(async () => (await stale.count()) === 0, 10000));
  check('after Retry "No tags yet." returns', await until(async () => (await empty.count()) === 1, 10000));
  check('after Retry "Tags not refreshed." is gone', (await list.getByText('Tags not refreshed.', { exact: true }).count()) === 0);
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
