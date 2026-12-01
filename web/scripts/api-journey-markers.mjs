// api mode, evolution step 6 (Task 2): every `data-journey` marker of the Guard's journey contract exists in the real app.
// evolve/outcomes/journeys.mjs measures the site only through the contract's routes and these markers (S6-R12), so a change that
// renames or removes one would turn every journey red. This script walks the contract the way the journeys do (stepsOf, the
// same function): it opens each route as the signed-in administrator, waits for each marker to become visible, clicks the first
// `open` element, and for the chat journey posts one message and waits for it to render as `chat-sent`.
// Reads ../../evolve/outcomes/journey-contract.json (the checks image carries the Guard's evolve/ copy). The seeded DEMO missions are
// hidden by the web client, so the script creates its own mission (_mission.mjs). The sign-in journey itself (the real form) is not
// submitted here: the session comes from the API; its input markers are checked signed out, its ready marker signed in.
// Run: ./scripts/api-e2e.sh api-journey-markers.mjs  (the base URL comes from _base.mjs; DATA_MODE=api is set here)
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolveBase } from './_base.mjs';
import { newMission } from './_mission.mjs';
import { stepsOf } from '../../evolve/outcomes/journeys.mjs';
// _session.mjs reads DATA_MODE when it loads: this script is always an api-mode script, run by name or as a full command
process.env.DATA_MODE = 'api';
const { signIn, settle } = await import('./_session.mjs');
const base = resolveBase();
const contract = JSON.parse(readFileSync(new URL('../../evolve/outcomes/journey-contract.json', import.meta.url), 'utf8'));
const WAIT = 20000;
const sel = (m) => `[data-journey="${m}"]`;
const b = await chromium.launch();
let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const errors = [];
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
// the sign-in page's markers (a journey's `inputs`) exist only while signed out: checked in a context with no session, before sign-in
// (nothing is submitted, so no account is registered)
const out = await b.newContext({ viewport: { width: 1440, height: 900 } });
await out.addInitScript(() => { try { localStorage.setItem('axion.data-mode', 'api'); } catch { /* ignore */ } });
const outPage = await out.newPage();
await signIn(ctx, 'Luca');
const p = await ctx.newPage();
p.on('pageerror', (e) => errors.push(e.message));

try {
  for (const j of contract.journeys.filter((x) => Array.isArray(x.inputs))) {
    await outPage.goto(base + j.route, { waitUntil: 'domcontentloaded' });
    for (const m of j.inputs) {
      try { await outPage.waitForSelector(sel(m), { state: 'visible', timeout: WAIT }); check(`${j.name}: signed out, ${j.route} shows the input ${m}`, true); }
      catch (e) { check(`${j.name}: signed out, ${j.route} shows the input ${m}`, false, String(e.message ?? e).split('\n')[0]); }
    }
  }
  await out.close();
  check('the contract has journeys', Array.isArray(contract.journeys) && contract.journeys.length >= 1, String(contract.journeys?.length));
  await p.goto(base + '/overview', { waitUntil: 'domcontentloaded' });
  await settle(p);
  const mission = await newMission(p, base, 'journey-markers');
  check('a mission of this script exists (its row and detail are the missions journey)', !!mission, String(mission));

  for (const j of contract.journeys) {
    try {
      await p.goto(base + j.route, { waitUntil: 'domcontentloaded' });
      await settle(p);
      let nonce = '';
      for (const s of stepsOf(j)) {
        if (s.form) continue; // the sign-in form's markers were checked above, signed out
        if (s.wait) {
          await p.waitForSelector(sel(s.wait), { state: 'visible', timeout: WAIT });
          check(`${j.name}: ${j.route} shows ${s.wait}`, true);
        } else if (s.click) {
          const n = await p.locator(sel(s.click)).count();
          check(`${j.name}: ${s.click} is there to click`, n >= 1, String(n));
          await p.locator(sel(s.click)).first().click({ timeout: WAIT });
        } else if (s.post) {
          nonce = `marker check ${Date.now().toString(16)}`;
          const box = p.locator(sel(s.post)).first();
          await box.fill(nonce, { timeout: WAIT });
          await box.press('Enter', { timeout: WAIT });
        } else if (s.sent) {
          await p.waitForSelector(`${sel(s.sent)}:has-text("${nonce}")`, { state: 'visible', timeout: WAIT });
          check(`${j.name}: the posted message renders as ${s.sent}`, true);
        }
      }
    } catch (e) { check(`${j.name}: every step ran`, false, String(e.message ?? e).split('\n')[0]); }
  }
  check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));
} catch (e) { check('script ran to the end', false, String(e.stack ?? e).split('\n').slice(0, 3).join(' | ')); }
await b.close();
console.log(bad ? `FAILED: ${bad}` : 'all checks passed');
process.exit(bad ? 1 : 0);
