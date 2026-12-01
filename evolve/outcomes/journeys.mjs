// Step 6 (outcome metrics): the journeys the Guard's `axion-guard measure` runs against the two sandbox copies of the site.
// Guard-owned and protected (evolve/**): the candidate cannot change what is measured. It runs in the cached browsers image
// (`node /guard/journeys.mjs`, --read-only, no HOME, only /guard, /app and /tmp) and prints, as its LAST stdout line,
//   AXION-JOURNEYS-RESULT {"v":1,"runs":[{round, side, journey, ok, readyMs, failedRequests, consoleErrors}, …]}
// which `journeysFromStdout` (evolve/guard/measure.ts, the only parser) checks. Exit 0 = it ran (a failed journey is data);
// any other exit = an infrastructure error.
//
// Env: JOURNEY_TARGETS {base?, cand} (http://<container IP>:4190), JOURNEY_PLAN Side[][] (S6-R13: the order of each round),
// JOURNEY_ACCOUNT {name, password, dev} (the sandbox administrator; `dev` is the axion_dev cookie value), JOURNEY_CONTRACT (the
// path of the contract: evolve/outcomes/journey-contract.json).
//
// Every (round, side) gets a fresh browser context with the axion_dev cookie set before the first navigation, and every journey a fresh page in it (one page cannot take seven full loads on real Chromium). The journey named
// `sign-in` (required, with three `inputs`) signs in through the real sign-in form and is the first one; every other journey reuses that context's session. A
// journey touches the app only through its contract route and the `data-journey="<marker>"` attributes (S6-R12), the sign-in form
// included (the journey's `inputs`: name input, password input, submit button). No sleeps: every wait is waitForSelector, 20 s.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const RESULT_MARK = 'AXION-JOURNEYS-RESULT ';
/** the wait for any one marker or the sign-in form, in ms */
export const WAIT_MS = 20_000;
/** what one run may carry (MEASURE_BOUNDS in evolve/guard/measure-types.ts; the script cannot import it) */
export const SIGNATURE_MAX = 200;
export const SIGNATURES_PER_RUN = 10;
const MAX_ROUNDS = 10;
const MAX_LINE_BYTES = 400_000;
const FAILED_MAX = 100_000;
const MS_MAX = 3_600_000;
/** the name of the journey that signs in through the form */
export const SIGN_IN = 'sign-in';

/**
 * A console error as a stable signature: control characters, quoted literals, URL query strings and fragments, uuids, long hex
 * ids and every number are removed, so the same defect on both copies (other IP, other id, other count) reads the same. Bounded.
 */
export function signature(text) {
  let s = String(text ?? '');
  s = s.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  s = s.replace(/(https?:\/\/[^\s"'`?#]*)[?#][^\s"'`]*/g, '$1');
  s = s.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '<str>');
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<id>');
  s = s.replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/gi, '<id>');
  s = s.replace(/\d+/g, '#');
  s = s.replace(/\s+/g, ' ').trim();
  return s.slice(0, SIGNATURE_MAX);
}

/** The fresh contexts of a plan, in order: one per (round, side). Throws on a plan that is not 1..10 rounds of base/cand sides. */
export function planRuns(plan) {
  if (!Array.isArray(plan) || plan.length < 1 || plan.length > MAX_ROUNDS) throw new Error('journeys: the plan must hold 1..10 rounds');
  const out = [];
  plan.forEach((sides, i) => {
    if (!Array.isArray(sides) || sides.length < 1 || new Set(sides).size !== sides.length || !sides.every((s) => s === 'base' || s === 'cand')) {
      throw new Error(`journeys: plan round ${i + 1} must list each of base/cand at most once`);
    }
    for (const side of sides) out.push({ round: i + 1, side });
  });
  return out;
}

/**
 * What one contract journey does after its first navigation, in order: a journey with `inputs` (the sign-in form: name input,
 * password input, submit button, all found by marker) fills and submits them first; wait for `ready`; click the first `open`; wait for `then`;
 * post one message into `then` (else `ready`); wait for `sent` (the posted message rendered, never an answer).
 */
export function stepsOf(j) {
  const steps = j.inputs ? [{ form: [...j.inputs] }, { wait: j.ready }] : [{ wait: j.ready }];
  if (j.open) steps.push({ click: j.open });
  if (j.then) steps.push({ wait: j.then });
  if (j.post) steps.push({ post: j.then ?? j.ready });
  if (j.post && j.sent) steps.push({ sent: j.sent });
  return steps;
}

const whole = (n, max) => (Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0);
function cleanRun(r) {
  return {
    round: r.round, side: r.side, journey: r.journey, ok: r.ok === true,
    readyMs: r.readyMs === null || r.readyMs === undefined ? null : whole(r.readyMs, MS_MAX),
    failedRequests: whole(r.failedRequests, FAILED_MAX),
    consoleErrors: (Array.isArray(r.consoleErrors) ? r.consoleErrors : []).map((e) => String(e).slice(0, SIGNATURE_MAX)).slice(0, SIGNATURES_PER_RUN),
  };
}

/** The result line (no newline): exactly the JourneyRun keys, whole numbers, at most 10 signatures of 200 characters per run. */
export function resultLine(runs) {
  let clean = runs.map(cleanRun);
  let line = RESULT_MARK + JSON.stringify({ v: 1, runs: clean });
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) {
    clean = clean.map((r) => ({ ...r, consoleErrors: [] }));
    line = RESULT_MARK + JSON.stringify({ v: 1, runs: clean });
  }
  return line;
}

const sel = (marker) => `[data-journey="${marker}"]`;
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

function readEnv(env) {
  const json = (name) => {
    try { return JSON.parse(env[name] ?? ''); } catch { throw new Error(`journeys: ${name} is not valid JSON`); }
  };
  const targets = json('JOURNEY_TARGETS');
  const plan = json('JOURNEY_PLAN');
  const account = json('JOURNEY_ACCOUNT');
  if (typeof account?.name !== 'string' || typeof account.password !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(account.dev ?? '')) throw new Error('journeys: JOURNEY_ACCOUNT needs name, password and dev');
  if (!env.JOURNEY_CONTRACT) throw new Error('journeys: JOURNEY_CONTRACT is not set');
  const contract = JSON.parse(readFileSync(env.JOURNEY_CONTRACT, 'utf8'));
  if (contract?.version !== 1 || !Array.isArray(contract.journeys) || contract.journeys.length < 1) throw new Error('journeys: the contract is not a version 1 contract');
  const signIn = contract.journeys.find((j) => j.name === SIGN_IN);
  if (!Array.isArray(signIn?.inputs) || signIn.inputs.length !== 3) throw new Error(`journeys: the contract needs a ${SIGN_IN} journey with three inputs (name, password, submit)`);
  const contexts = planRuns(plan);
  for (const { side } of contexts) {
    if (typeof targets?.[side] !== 'string' || !/^http:\/\/[0-9.]+:\d+$/.test(targets[side].replace(/\/$/, ''))) throw new Error(`journeys: no target for ${side}`);
  }
  return { targets, contexts, account, journeys: contract.journeys };
}

/** Counters for one journey; its page's listeners write into this record. */
function newRecord(signIn) {
  return { signIn, failed: 0, errors: [] };
}

/** the sign-in form by its markers: [name input, password input, submit button] */
async function signInStep(page, [name, password, submit], account) {
  await page.waitForSelector(sel(name), { state: 'visible', timeout: WAIT_MS });
  await page.locator(sel(name)).first().fill(account.name, { timeout: WAIT_MS });
  await page.locator(sel(password)).first().fill(account.password, { timeout: WAIT_MS });
  await page.locator(sel(submit)).first().click({ timeout: WAIT_MS });
}

async function oneJourney(page, j, base, ctx, account) {
  const t0 = performance.now();
  let readyMs = null;
  let ok = true;
  try {
    await page.goto(base + j.route, { waitUntil: 'domcontentloaded', timeout: WAIT_MS });
    let nonce = '';
    for (const s of stepsOf(j)) {
      if (s.form) await signInStep(page, s.form, account);
      else if (s.wait) await page.waitForSelector(sel(s.wait), { state: 'visible', timeout: WAIT_MS });
      else if (s.click) await page.locator(sel(s.click)).first().click({ timeout: WAIT_MS });
      else if (s.post) {
        nonce = `journey ${ctx.round} ${ctx.side} ${Math.random().toString(16).slice(2, 10)}`;
        const box = page.locator(sel(s.post)).first();
        await box.fill(nonce, { timeout: WAIT_MS });
        await box.press('Enter', { timeout: WAIT_MS });
      } else if (s.sent) await page.waitForSelector(`${sel(s.sent)}:has-text("${nonce}")`, { state: 'visible', timeout: WAIT_MS });
    }
    readyMs = performance.now() - t0;
  } catch (e) {
    ok = false;
    log(`journey ${j.name} (${ctx.round} ${ctx.side}) failed: ${String(e?.message ?? e).split('\n')[0]}`);
  }
  return { ok, readyMs: ok ? readyMs : null };
}

/** The page's listeners write into the one record they were attached with, so a late event of a closed page never lands in the next journey. */
function attachListeners(page, rec, origin) {
  page.on('response', (r) => {
    try { if (new URL(r.url()).origin === origin && r.status() >= 400 && !(rec.signIn && r.status() === 401)) rec.failed++; } catch { /* a response without a URL */ }
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (rec.signIn && /Failed to load resource.*\b401\b/.test(text)) return; // the probe before sign-in
    rec.errors.push(signature(text));
  });
  page.on('pageerror', (e) => rec.errors.push(signature(e?.message ?? e)));
}

/**
 * One (round, side): one browser context (the session and axion_dev cookies live there) and a FRESH page per journey. A page that
 * loads six full pages in a row runs out of resources on real Chromium (net::ERR_INSUFFICIENT_RESOURCES on the 7th), so each
 * journey gets its own page and the page is closed, and awaited, before the next journey opens its own. The close happens after the
 * journey's record is taken, so closing is never a failure or a console error of any journey.
 */
async function contextRuns(browser, ctx, targets, account, journeys) {
  const base = targets[ctx.side].replace(/\/$/, '');
  const origin = new URL(base).origin;
  const runs = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    await context.addCookies([{ name: 'axion_dev', value: account.dev, url: base }]);
    // the sign-in journey first; a failed sign-in fails the rest of this context at once
    const ordered = [...journeys.filter((j) => j.name === SIGN_IN), ...journeys.filter((j) => j.name !== SIGN_IN)];
    let signedIn = false;
    for (const j of ordered) {
      const rec = newRecord(j.name === SIGN_IN);
      let r;
      // signing in failed: nothing else can work in this context, and each wait would cost 20 s
      if (j.name !== SIGN_IN && !signedIn) r = { ok: false, readyMs: null };
      else {
        const page = await context.newPage();
        attachListeners(page, rec, origin);
        try {
          r = await oneJourney(page, j, base, ctx, account);
        } finally {
          const closed = { failed: rec.failed, errors: [...new Set(rec.errors)] };
          await page.close().catch(() => {});
          // what the close itself raised (if anything) is not part of the journey
          rec.failed = closed.failed;
          rec.errors = closed.errors;
        }
      }
      if (j.name === SIGN_IN && r.ok) signedIn = true;
      runs.push({ round: ctx.round, side: ctx.side, journey: j.name, ok: r.ok, readyMs: r.readyMs, failedRequests: rec.failed, consoleErrors: [...new Set(rec.errors)] });
    }
  } finally {
    await context.close().catch(() => {});
  }
  return runs;
}

/** `deps.chromium` is for the unit test (a fake browser); the Guard's run loads Playwright from the cached image. */
export async function main(env = process.env, deps = {}) {
  // Chromium wants a HOME and the container has none (--read-only; /tmp is the one writable place)
  if (!env.HOME) process.env.HOME = '/tmp';
  const { targets, contexts, account, journeys } = readEnv(env);
  const chromium = deps.chromium ?? createRequire('/app/web/package.json')('playwright').chromium;
  const browser = await chromium.launch();
  const runs = [];
  try {
    for (const ctx of contexts) runs.push(...await contextRuns(browser, ctx, targets, account, journeys));
  } finally {
    await browser.close().catch(() => {});
  }
  return runs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((runs) => {
    process.stdout.write(resultLine(runs) + '\n', () => process.exit(0));
  }, (e) => {
    log(`journeys: ${String(e?.stack ?? e).slice(0, 2000)}`);
    process.exit(1);
  });
}
