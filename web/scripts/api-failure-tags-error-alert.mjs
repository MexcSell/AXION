// api mode: the Tag a failure dialog (DL-78) never shows a failed load as an empty list. When the failure-tags GET answers
// with a 500, the tag list has no 'No tags yet.' and shows 'Tags not loaded.' in role=alert; when the failure-modes counts
// GET answers with a 500, the counts error is in role=alert; while the tags are being read, 'Reading the tags…' is in role=status.
// Run: ./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-failure-tags-error-alert.mjs"  (the base URL comes from _base.mjs)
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

// answer the GET requests matching re with a 500 (after delayMs); returns a release function
const gate = async (re, delayMs = 0) => {
  const h = async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'internal', message: 'mocked failure' } }) }).catch(() => {});
  };
  await p.route(re, h);
  return async () => { await p.unroute(re, h).catch(() => {}); };
};
const texts = (scope, role) => scope.locator(`[role=${role}]`).evaluateAll((els) => els.map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim()));
const live = async (name, scope, role, re, ms = 15000) => {
  let seen = [];
  const ok = await until(async () => { seen = await texts(scope, role); return seen.some((t) => re.test(t)); }, ms);
  check(name, ok, ok ? '' : `saw: ${seen.join(' | ').slice(0, 160)}`);
};
const TAGS = /\/api\/v1\/failure-tags\?/;
const COUNTS = /\/api\/v1\/company\/failure-modes(\?|$)/;
const open = async () => {
  await p.goto(base + '/', { waitUntil: 'domcontentloaded' }); await settle(p);
  await until(async () => p.evaluate(() => !!window.__axion?.openDialog));
  await p.evaluate(() => window.__axion.closeAll());
  await p.evaluate(() => window.__axion.openDialog('failure-tag', { subjectKind: 'task', subjectId: 'T-ALERT-CHECK' }));
};
const list = () => p.locator('[data-tag-list]');

try {
  // (a) the tags GET is slow: the loading text is in role=status
  let rel = await gate(TAGS, 4000);
  await open();
  await live('Tag list: "Reading the tags…" is in role=status', list(), 'status', /Reading the tags/, 3500);
  await rel();

  // (b) the tags GET fails: no 'No tags yet.', and 'not loaded' is in role=alert
  rel = await gate(TAGS);
  await open();
  await live('Tag list: "Tags not loaded" is in role=alert', list(), 'alert', /not loaded/i);
  const txt = ((await list().textContent()) || '').replace(/\s+/g, ' ');
  check('Tag list: a failed load does not say "No tags yet."', !/No tags yet\./.test(txt), txt.slice(0, 120));
  await rel();

  // (c) the counts GET fails: the counts error is in role=alert
  rel = await gate(COUNTS);
  await open();
  check('Counts: the failed load shows the error state', await until(async () => (await p.locator('[data-failure-counts="error"]').count()) > 0, 15000));
  await live('Counts: the error is in role=alert', p.locator('[data-failure-counts]'), 'alert', /\S/);
  await rel();

  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
