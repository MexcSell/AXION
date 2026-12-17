// api mode, evolution step 16 (Task 10, S16-R9; exit check 2): the whole-step rehearsal on the test stack. Nothing is stubbed: the real e2e API and the
// real Steps tab, signed in as the owner (the first administrator of the throw-away e2e database). The runner is evolve/runner/steps/rehearse.ts, started
// here as a child process (the real step tick and plan, the real mission CLI against the same e2e database; a fake host, a fake build unit and fixed 9xx
// bench counts). What this script does: clicks on the site, GETs of the site's API, and fixed words on the rehearsal runner's stdin. One word picks the
// fake build unit's behaviour; one other (`file outside-plan`, step B only, after step A is done) on purpose has the runner side file a phased request
// through the mission CLI's step-file, because the site cannot file one, to show the plan refuses a phase its frozen plan does not name.
//  1. Step A (941): New step with a build pool and the five phases, Save; the runner publishes the design; Freeze (the runner freezes schema 2 rules);
//     the phase map advances build → batch A → batch B → select → report with no other action, the pool pin is version 2 by the runner, and the step
//     reaches ready (waiting on the owner's close, or the controller when the selection ships). Run F6 (the unphased `result`) is served in process.
//     Close ends it; the runner then removes its trial root.
//  2. Step B (942, without the report phase): the first build unit dies (forced): build failed with its fixed reason. A request for a phase outside the
//     frozen plan is refused with its fixed reason and leaves no failed mark. Retry with a unit that finishes: the build is done at attempt 2 and the
//     plan moves on by itself to ready; Close; the trial root goes. (A failure and its recovery use both of the step's two build starts of a day.)
//  3. Step C (943): its build unit is held; Abandon files the stop first, the build shows failed (stopped), Abandon again ends the step; the trial root goes.
//  4. Separation and hands-off: no 9xx fixture id on any page or in any step DTO; no event of the three steps by the controller, and every request the
//     runner moved was filed by the runner or the owner (the runner's count by class); no page error.
// Run: E2E_API_PORT=… E2E_WEB_PORT=… E2E_DATABASE_URL=<an axion_e2e* database> DATA_MODE=api ./scripts/api-e2e.sh host/api-evolve-step-rehearsal.mjs
// Host only (go-live 1 fix, 2026-12-15): it lives in web/scripts/host/ because the Guard runs every new direct child of web/scripts/ in its checks
// image, whose evolve/ is the installed copy, and install.sh never installs rehearse.ts (S16-R9): there the runner cannot start.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { signIn, settle, requireE2eDatabase } from '../_session.mjs';
import { resolveBase } from '../_base.mjs';

if (process.env.DATA_MODE !== 'api') { console.error('api-evolve-step-rehearsal: run it in api mode on the e2e stack (DATA_MODE=api ./scripts/api-e2e.sh …)'); process.exit(2); }
const dbUrl = requireE2eDatabase(); // throws unless an axion_e2e* database
const base = resolveBase();
if (/:(5190|5191)(\/|$)/.test(base)) { console.error('api-evolve-step-rehearsal: refused: the live ports'); process.exit(2); }

let bad = 0;
const check = (name, ok, extra = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); };
const until = async (f, ms = 10000, step = 250) => { const t0 = Date.now(); for (;;) { try { if (await f()) return true; } catch { /* retry */ } if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, step)); } };
const FIXTURE_IDS = /\bt9\d\d\b|\bM-9\d\d\b/;
const A = 941, B = 942, C = 943;
const PHASES = ['build', 'batchA', 'batchB', 'select', 'report'];

// ---- the rehearsal runner (a scratch root of its own; the e2e database) ----
const root = mkdtempSync(join(tmpdir(), 'axion-rehearsal-'));
const rehearse = fileURLToPath(new URL('../../../evolve/runner/steps/rehearse.ts', import.meta.url));
const runner = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', rehearse], {
  stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', AXION_GUARD_ROOT: root, REHEARSE_DATABASE_URL: dbUrl },
});
const lines = [];
let summary = null, exited = null;
createInterface({ input: runner.stdout }).on('line', (l) => { lines.push(l); if (process.env.REHEARSE_VERBOSE) console.log(`  · ${l}`); const m = /^rehearse: summary (\{.*\})$/.exec(l); if (m) summary = JSON.parse(m[1]); });
createInterface({ input: runner.stderr }).on('line', (l) => { lines.push(`stderr: ${l}`); });
runner.on('exit', (code) => { exited = code; });
const say = (w) => runner.stdin.write(`${w}\n`);
const saw = (re) => lines.some((l) => re.test(l));

const b = await chromium.launch();
const errors = [];
const seenText = [];
const dtos = [];
let ends = [];
try {
  const started = await until(async () => saw(/^rehearse: ready/), 30000);
  check('Runner: the rehearsal runner starts against the e2e database', started, lines.slice(-3).join(' | '));
  // nothing below can pass without the runner: stop here (the finally still cleans up and prints its last lines)
  if (!started) throw new Error(`api-evolve-step-rehearsal: the rehearsal runner did not start (${rehearse})`);

  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => { try { localStorage.setItem('axion.settings.v1', JSON.stringify({ state: { themeMode: 'dark', motion: 'reduced' }, version: 0 })); } catch { /* ignore */ } });
  await signIn(ctx, 'Luca');
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  const api = async (n) => { const r = await ctx.request.get(`${base}/api/v1/evolve/steps/${n}`); if (r.status() !== 200) return null; const j = await r.json(); dtos.push(j); return j; };
  const goto = async (path) => { await p.goto(base + path, { waitUntil: 'domcontentloaded' }); await settle(p); };
  const pickStep = async (n) => { await goto('/evolve?tab=steps'); await p.waitForSelector(`[data-step="${n}"]`, { timeout: 15000 }); await p.locator(`[data-step="${n}"]`).click(); await p.waitForSelector(`[data-step-head="${n}"]`, { timeout: 5000 }); };
  const act = (a) => p.locator(`[data-act="${a}"]`);
  const grab = async () => { seenText.push(await p.evaluate(() => document.body.innerText).catch(() => '')); };
  const phaseOf = (s, ph) => s?.phases?.find((x) => x.phase === ph);
  /** waits (through the API) until `f(step)` holds, re-reading the page every 8 s so the phase map is seen as it moves */
  const watch = async (n, f, ms) => { let last = 0; return until(async () => { const s = await api(n); if (Date.now() - last > 8000) { last = Date.now(); await pickStep(n).catch(() => {}); await grab(); } return s && f(s); }, ms, 1000); };

  /** the New step form: a build pool on 9xx missions, the current set the runner's synthetic tree holds */
  const newStep = async (n, title, leaveOut = []) => {
    await goto('/evolve?tab=steps');
    await p.waitForSelector('[data-new-step]', { timeout: 15000 });
    await p.locator('[data-new-step]').click();
    await p.locator('[data-step-form]').waitFor({ timeout: 5000 });
    await p.locator('[data-draft-number]').fill(String(n));
    await p.getByRole('radio', { name: 'Built from missions' }).click();
    await p.locator('[data-draft-title]').fill(title);
    await p.locator('[data-draft-goal]').fill('Rehearse the plan of a step on the test stack.');
    await p.locator('[data-draft-design]').fill('# Rehearsal\n\nThe plan advances itself: build, screening, selection and the result.');
    await p.locator('[data-rule="pool.build.base"]').fill('e'.repeat(40));
    await p.locator('[data-rule="pool.build.missionFrom"]').fill('901');
    await p.locator('[data-rule="pool.build.missionTo"]').fill('960');
    await p.locator('[data-rule="pool.build.maxCandidates"]').fill('40');
    await p.locator('[data-rule="select.currentSet.version"]').fill('5');
    await p.locator('[data-rule="select.currentSet.base"]').fill('c'.repeat(40));
    for (const ph of leaveOut) await p.locator(`[data-phase-toggle="${ph}"]`).click();
    const ok = await until(async () => !(await p.locator('[data-draft-save]').isDisabled()), 5000);
    if (!ok) return `the form stays invalid: ${await p.locator('[data-form-invalid]').innerText().catch(() => '')}`;
    await p.locator('[data-draft-save]').click();
    return (await until(async () => (await p.locator(`[data-step-head="${n}"]`).count()) === 1, 10000)) ? 'saved' : 'not saved';
  };
  /** the owner's Freeze once the runner published the design */
  const freeze = async (n) => {
    const published = await watch(n, (s) => s.designState === 'published' && s.waitingOn === 'owner-freeze', 60000);
    if (!published) return 'not published';
    await pickStep(n);
    if (await act('freeze').isDisabled()) return `Freeze is off: ${await act('freeze').getAttribute('title')}`;
    await act('freeze').click();
    await p.locator('[data-freeze-confirm]').click();
    return (await until(async () => (await p.locator('[data-freeze-pending]').count()) === 1 || (await api(n))?.state === 'frozen', 10000)) ? 'filed' : 'not filed';
  };
  const confirmAct = async (a) => { await act(a).click(); await p.locator(`[data-act-confirm="${a}"]`).click(); return until(async () => (await p.locator('.modal').count()) === 0, 10000); };

  // ---- 1. step A: draft → publish → freeze → every phase → ready ----
  check('A: the New step form saves a build-pool draft with the five phases', (await newStep(A, 'Rehearsal of a whole step')) === 'saved');
  const sA0 = await api(A);
  check('A: the draft waits for the runner (its design waits for the scrub); five phases to do', sA0?.state === 'draft' && sA0.designState === 'pending-scrub' && sA0.waitingOn === 'runner'
    && sA0.phases.length === 5 && sA0.phases.every((x) => x.state === 'todo' && x.at === undefined && x.reason === undefined), JSON.stringify(sA0?.phases?.[0]));
  check('A: the runner publishes the design and the owner freezes from the site (an F1 request)', (await freeze(A)) === 'filed');
  check('A: the runner\'s tick freezes the schema 2 rules as version 1 for the owner', await watch(A, (s) => s.state === 'frozen' && s.rules?.version >= 1 && s.rules.rules.schema === 2, 60000));
  const seen = new Map();
  const reached = await watch(A, (s) => {
    for (const x of s.phases) seen.set(`${x.phase}:${x.state}`, true);
    return s.events.some((e) => e.fn === 'plan' && e.summary.mark === 'ready');
  }, 240000);
  const sA = await api(A);
  check('A: the plan reaches ready with no action between the freeze and ready', reached, JSON.stringify(sA?.phases?.map((x) => `${x.phase}:${x.state}`)));
  check('A: every phase is done at attempt 1', PHASES.every((ph) => phaseOf(sA, ph)?.state === 'done' && phaseOf(sA, ph)?.attempt === 1));
  check('A: the build was seen running before it was done (the map moved by itself)', seen.has('build:running') && seen.has('build:done') && seen.has('report:done'));
  check('A: ready waits on the owner\'s close (or the controller when the selection ships)', sA?.waitingOn === 'owner-close' || sA?.waitingOn === 'controller', String(sA?.waitingOn));
  check('A: the pool pin is rules version 2, frozen by the runner, with the pool count (F1 pinned event)', sA?.rules?.version === 2 && sA.rules.frozenBy === 'runner'
    && sA.rules.rules.pool.poolCount === 40 && /^[0-9a-f]{64}$/.test(sA.rules.rules.pool.poolSha256) && sA.events.some((e) => e.fn === 'F1' && e.summary.pinned === true && e.summary.version === 2));
  const marks = (s) => s.events.filter((e) => e.fn === 'plan').map((e) => `${e.summary.phase} ${e.summary.attempt} ${e.summary.mark}`);
  const mA = marks(sA ?? { events: [] });
  check('A: the plan marks: start and done of each phase once, then ready once; start and done wait on the runner', PHASES.every((ph) => mA.filter((m) => m === `${ph} 1 start`).length === 1 && mA.filter((m) => m === `${ph} 1 done`).length === 1)
    && mA.filter((m) => m.endsWith(' ready')).length === 1 && sA.events.filter((e) => e.fn === 'plan' && e.summary.mark !== 'ready').every((e) => e.summary.waitingOn === 'runner'), mA.join(', '));
  const poolCount = sA?.rules?.rules?.pool?.poolCount;
  check('A: the (fake) build unit\'s F2 end event is served; the select event and the report\'s F6 result exist (attempt 1)', sA?.events.some((e) => e.fn === 'F2' && e.summary.stage === 'end' && e.summary.ok === true)
    && sA.events.some((e) => e.fn === 'F3' && e.summary.kind === 'select' && e.summary.attempt === 1 && e.summary.refused !== true) && sA.events.some((e) => e.fn === 'F6' && e.summary.kind === 'result' && e.summary.phase === 'report'));
  check('A: the plan\'s requests (F2 build, F3 select, F6 result) were filed by the runner and are done', ['F2', 'F3', 'F6'].every((fn) => sA?.requests.some((r) => r.fn === fn && r.state === 'done')));
  await pickStep(A);
  check('A (page): five nodes done; the strip says Ready and waits on the owner (close) or the controller; Close is on', await until(async () => (await p.locator('[data-phase-state="done"]').count()) === 5
    && /Ready/.test(await p.locator('[data-strip-now]').innerText()) && ['owner-close', 'controller'].includes(await p.locator('[data-strip-waiting]').getAttribute('data-strip-waiting')) && !(await act('close').isDisabled()), 15000));
  const buildDone = sA?.events.find((e) => e.fn === 'plan' && e.summary.phase === 'build' && e.summary.mark === 'done');
  check('A: the build\'s done mark carries the pin\'s pool count (the runner read it from the pool file)', Number.isInteger(poolCount) && poolCount > 0
    && Object.entries(buildDone?.summary ?? {}).some(([k, v]) => !['phase', 'attempt', 'mark', 'waitingOn'].includes(k) && v === poolCount));
  check('A (page): the build node shows the pin\'s pool count', Number.isInteger(poolCount) && new RegExp(`(^|\\D)${poolCount}(\\D|$)`).test(await p.locator('[data-phase="build"] [data-phase-count]').innerText()));
  await grab();

  // the owner's unphased F6 `result` (the tick runs it in process)
  const f6Before = sA.events.filter((e) => e.fn === 'F6' && e.summary.kind === 'result').length;
  await p.locator('[data-run="F6"]').click();
  check('A: Run F6 files the unphased result; the tick serves it in process (request done, a new F6 result event without a phase)', await watch(A, (s) => s.requests.some((r) => r.fn === 'F6' && r.state === 'done' && !sA.requests.some((o) => o.id === r.id))
    && s.events.filter((e) => e.fn === 'F6' && e.summary.kind === 'result').length === f6Before + 1 && s.events.some((e) => e.fn === 'F6' && e.summary.kind === 'result' && e.summary.phase === undefined), 60000));
  check('A: its trial root exists before the close', existsSync(join(root, 'trial', String(A))));
  await pickStep(A);
  check('A: Close ends the step (the owner, from the site)', (await confirmAct('close')) && await until(async () => (await api(A))?.state === 'closed', 10000));
  check('A: the runner removes the trial root of the closed step', await until(async () => !existsSync(join(root, 'trial', String(A))), 30000));

  // ---- 2. step B: a forced failure, a request outside the plan, Retry and the recovery ----
  check('B: the New step form saves a draft without the report phase', (await newStep(B, 'Rehearsal of a failure and its recovery', ['report'])) === 'saved');
  say('unit die');
  check('B: published and frozen from the site', (await freeze(B)) === 'filed' && await watch(B, (s) => s.state === 'frozen', 60000));
  check('B: the build unit that dies fails the build (attempt 1) with its fixed reason; the step waits on the owner (retry)', await watch(B, (s) => phaseOf(s, 'build')?.state === 'failed' && phaseOf(s, 'build')?.attempt === 1
    && phaseOf(s, 'build')?.reason === 'the build stopped without finishing' && s.waitingOn === 'owner-retry', 90000), JSON.stringify(phaseOf(await api(B), 'build')));
  check('B: the trial container the dead build left is removed before its failed mark (which counts 0 left)', saw(/fake docker: a trial container is removed/)
    && (await api(B)).events.some((e) => e.fn === 'plan' && e.summary.phase === 'build' && e.summary.mark === 'failed' && e.summary.left === 0));
  say(`file outside-plan ${B}`);
  check('B: a request for a phase outside the frozen plan is refused with its fixed reason', await watch(B, (s) => s.requests.some((r) => r.fn === 'F6' && r.state === 'refused' && r.reason === 'the phase is not in the frozen plan'), 30000));
  const sB1 = await api(B);
  check('B: … and it leaves no plan mark (no failed mark) for that phase; the build stays the failed phase', !sB1.events.some((e) => e.fn === 'plan' && e.summary.phase === 'report') && !sB1.phases.some((x) => x.phase === 'report') && phaseOf(sB1, 'build')?.state === 'failed');
  await pickStep(B);
  check('B (page): the build node is failed with its reason; Retry and Abandon are on', await until(async () => (await p.locator('[data-phase="build"]').getAttribute('data-phase-state')) === 'failed'
    && /stopped without finishing/.test(await p.locator('[data-phase="build"]').innerText()) && !(await act('retry').isDisabled()) && !(await act('abandon').isDisabled()), 10000));
  await grab();
  say('unit ok');
  check('B: Retry (the owner) files attempt 2 of the build', await confirmAct('retry'));
  const seenB = new Map();
  check('B: the retried build recovers: done at attempt 2, and the plan moves on to screening A by itself', await watch(B, (s) => {
    for (const x of s.phases) seenB.set(`${x.phase}:${x.state}:${x.attempt}`, true);
    return phaseOf(s, 'build')?.state === 'done' && phaseOf(s, 'build')?.attempt === 2 && ['running', 'done'].includes(phaseOf(s, 'batchA')?.state);
  }, 120000), JSON.stringify((await api(B))?.phases));
  check('B: attempt 2 of the build was seen running before it was done', seenB.has('build:running:2') && saw(/build unit of step 942, attempt 2: ended with its pool/));
  await pickStep(B);
  check('B (page): the build node is done at attempt 2 and screening A has started', await until(async () => (await p.locator('[data-phase="build"]').getAttribute('data-phase-state')) === 'done'
    && (await p.locator('[data-phase="build"]').getAttribute('data-attempt')) === '2' && /attempt 2/.test(await p.locator('[data-phase="build"]').innerText())
    && ['running', 'done'].includes(await p.locator('[data-phase="batchA"]').getAttribute('data-phase-state')), 15000));
  await grab();
  check('B: after the recovery the plan reaches ready by itself', await watch(B, (s) => s.events.some((e) => e.fn === 'plan' && e.summary.mark === 'ready'), 240000));
  const sB2 = await api(B);
  const mB = marks(sB2 ?? { events: [] });
  check('B: the marks: build start and failed at attempt 1, start and done at attempt 2; each later phase starts and is done once at attempt 1; ready once',
    ['build 1 start', 'build 1 failed', 'build 2 start', 'build 2 done'].every((m) => mB.filter((x) => x === m).length === 1)
    && ['batchA', 'batchB', 'select'].every((ph) => mB.filter((m) => m === `${ph} 1 start`).length === 1 && mB.filter((m) => m === `${ph} 1 done`).length === 1)
    && !mB.some((m) => m.startsWith('report ')) && mB.filter((m) => m.endsWith(' ready')).length === 1, mB.join(', '));
  check('B: the pool pin is version 2 with the same pool count; the phases of its plan are done', sB2?.rules?.version === 2 && sB2.rules.rules.pool.poolCount === poolCount
    && ['batchA', 'batchB', 'select'].every((ph) => phaseOf(sB2, ph)?.state === 'done') && phaseOf(sB2, 'build')?.state === 'done');
  check('B: its trial root exists before the close', existsSync(join(root, 'trial', String(B))));
  await pickStep(B);
  check('B: Close ends the recovered step', (await confirmAct('close')) && await until(async () => (await api(B))?.state === 'closed', 10000));
  check('B: the runner removes the trial root of the closed step', await until(async () => !existsSync(join(root, 'trial', String(B))), 30000));

  // ---- 3. step C: Abandon during the build ----
  check('C: the New step form saves a draft without the report phase', (await newStep(C, 'Rehearsal of an abandon', ['report'])) === 'saved');
  say('unit hold');
  check('C: published and frozen from the site', (await freeze(C)) === 'filed' && await watch(C, (s) => s.state === 'frozen', 60000));
  check('C: the build runs (its unit is held)', await watch(C, (s) => phaseOf(s, 'build')?.state === 'running' && phaseOf(s, 'build')?.attempt === 1 && s.waitingOn === 'runner', 60000)
    && await until(async () => saw(/build unit of step 943, attempt 1: started \(hold\)/), 30000));
  await pickStep(C);
  check('C (page): during the build Close is off and Stop build and Abandon are on', await until(async () => (await act('close').isDisabled()) && !(await act('stop').isDisabled()) && !(await act('abandon').isDisabled()), 10000));
  check('C: its trial root exists before the abandon', existsSync(join(root, 'trial', String(C))));
  await act('abandon').click();
  check('C: Abandon during the build asks to stop first', await until(async () => /files a stop first/.test(await p.locator('.modal').innerText()), 5000));
  await p.locator('[data-act-confirm="abandon"]').click();
  check('C: the first Abandon files the owner\'s stop; the runner stops the unit; the build shows failed (stopped by the owner)', await watch(C, (s) => phaseOf(s, 'build')?.state === 'failed' && phaseOf(s, 'build')?.attempt === 1
    && phaseOf(s, 'build')?.reason === 'stopped by the owner' && s.requests.some((r) => r.fn === 'stop' && r.state === 'done'), 60000));
  await pickStep(C);
  check('C: the second Abandon ends the step', await until(async () => !(await act('abandon').isDisabled()), 10000) && (await confirmAct('abandon')) && await until(async () => (await api(C))?.state === 'abandoned', 10000));
  check('C (page): the step shows Abandoned and every owner button is off', await until(async () => (await p.locator(`[data-step-head="${C}"] [data-step-state="abandoned"]`).count()) === 1
    && (await Promise.all(['freeze', 'retry', 'stop', 'close', 'abandon'].map(async (a) => (await act(a).count()) === 0 || (await act(a).isDisabled())))).every(Boolean), 10000));
  check('C: the runner removes the trial root of the abandoned step', await until(async () => !existsSync(join(root, 'trial', String(C))), 30000));
  await grab();
  ends = [await api(A), await api(B), await api(C)];

  // ---- 4. separation, the runner's own account ----
  const lists = await (await ctx.request.get(`${base}/api/v1/evolve/steps`)).json();
  dtos.push(lists);
  check('Separation: no 9xx fixture id in any step DTO the site served', !FIXTURE_IDS.test(JSON.stringify(dtos)), (FIXTURE_IDS.exec(JSON.stringify(dtos)) ?? [''])[0]);
  check('Separation: no 9xx fixture id in any page text seen', !FIXTURE_IDS.test(seenText.join('\n')));
  check('Separation: the step directories hold the pool (9xx ids stay there, root-only)', existsSync(join(root, 'steps', String(A), 'pool.json')) && FIXTURE_IDS.test(readFileSync(join(root, 'steps', String(A), 'pool.json'), 'utf8')));
  check('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} finally {
  await b.close().catch(() => {});
  say('quit');
  await until(async () => exited !== null, 30000);
  if (exited === null) runner.kill('SIGKILL');
  check('Runner: it ends with no fake failure, no unit active and no trial container left', summary !== null && summary.failures === 0 && summary.unitsActive === 0 && summary.containersLeft === 0 && exited === 0,
    JSON.stringify(summary));
  const by = summary?.requesters;
  const moved = by ? Object.values(by).flatMap((o) => Object.values(o)).reduce((a, n) => a + n, 0) : -1;
  const held = ends.length === 3 && ends.every(Boolean) ? ends.reduce((n, s) => n + s.requests.length, 0) : -2;
  check('Hands-off: no event of the three steps by the controller', ends.length === 3 && ends.every((s) => s && s.events.every((e) => e.actor !== 'controller')));
  const same = (a, b) => JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b).sort());
  check('Hands-off: every request the runner moved was filed by the runner or the owner, none by anyone else, as many as the three steps hold: the plan\'s own (three first builds, two selections, the report\'s result, the outside-plan one) by the runner; the three freezes, the retry, the stop and Run F6 by the owner',
    !!by && Object.keys(by.other).length === 0 && moved === held && same(by.runner, { F2: 3, F3: 2, F6: 2 }) && same(by.user, { F1: 3, F2: 1, F6: 1, stop: 1 }),
    JSON.stringify({ requesters: by, moved, held }));
  if (summary) console.log(`  runner: ${summary.ticks} ticks, ${summary.served} served, ${summary.published} published, ${summary.unitStarts} unit starts, ${summary.unitStops} unit stops, mission CLI calls ${JSON.stringify(summary.cli)}`);
  if (bad > 0 || process.env.REHEARSE_VERBOSE) for (const l of lines.slice(-40)) console.log(`  · ${l}`);
  rmSync(root, { recursive: true, force: true });
}
console.log(bad === 0 ? 'ALL PASS' : `${bad} FAILED`);
process.exit(bad === 0 ? 0 : 1);
