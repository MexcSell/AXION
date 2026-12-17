// Evolution step 16 (S16-R9; exit check 2): the whole-step rehearsal's runner, for the test stack only. It is NEVER installed: evolve/install.sh removes it
// (and its test) from the Guard copy, and it refuses to start unless AXION_GUARD_ROOT is a new, empty scratch root (never /srv/axion-evolve or the trial
// base, checked as written and through every symlink) and REHEARSE_DATABASE_URL names an e2e database (axion_e2e or axion_e2e<N>).
// What it runs is the runner's own step tick (steps/tick.ts stepTick, both parts, as selfimprove.ts calls it): the publish of a draft, the owner's F1
// freeze of schema 2 rules, the plan (steps/plan.ts planTick, at most one action a tick) and the unphased requests (the owner's F6 `result` in process),
// with the real effects (effects.ts makeEffects) and the REAL mission CLI (server/src/cli/evolve-missions.ts, run locally with node and tsx against the e2e
// database instead of in the live image). The real batchStatus, selectPhase and runResult run too. Faked are only:
//  - the host: systemctl and systemd-run (a simulated build unit), docker (a list of trial containers) and the trial root's git clone (a directory); any
//    other program asked of the fake host throws (fail closed). Not through the fake host: F4 and F5, were one ever requested from the site, run in
//    process with their own read-only `git` of the scratch repo and `tmux ls`; this rehearsal requests neither;
//  - the build unit itself: it beats, writes its F2 start event, then (mode `ok`) a 9xx pool.json and its F2 end event and goes inactive; `die` goes
//    inactive after the start event with no end (a trial container left behind); `hold` beats until `systemctl stop`, then writes an end event that is
//    not ok (stopped) and goes inactive;
//  - the bench: bench-task-counts answers fixed counts for the pool's 9xx tasks, step-train-runs fixed 0/1 lists for the synthetic current set.
// The installed tree is synthetic too (<root>/tree: the pinned modules copied, a 9xx tasks.json as the current set), so no real bench file is read for a
// pool, a count or a selection. Each tick gets a fresh effects wrapper (the tick's quiet memo is per effects object), on a fixed cadence; the clock is real.
// So the quiet memo and the live cadence are NOT rehearsed here (tick.test.ts covers the memo).
// stdin takes fixed words: `unit ok|die|hold` (the next build unit's behaviour), `file outside-plan <n>` (files a phase the frozen plan of step <n> does not
// name, as the runner's CLI would, to show its refusal), `quit`. stdout: `rehearse: …` lines (fixed texts, the runner's own log lines, counts) and, at the
// end, one `rehearse: summary {…}` line of counts, with who filed the requests it moved (by class and function).
// Anti-gaming: fixture ids are 9xx only; nothing here prints a file's content, an id or a credential.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import type { Proc, ProcResult } from '../effects.ts';
import type { Exec } from '../workshop.ts';
import { makeEffects } from '../effects.ts';
import { runnerPaths } from '../config.ts';
import { parseTaskSet } from '../bench.ts';
import { buildPoolFile, PINNED } from './rules.ts';
import { installedCli, unitName } from './unit.ts';
import { stepTick } from './tick.ts';
import type { StepPoolBuild } from '../../../shared/contracts/src/evolve-steps.ts';

/** the fixed refusals (no value is ever quoted) */
export const REHEARSE_REFUSALS = {
  root: 'rehearse: refused: AXION_GUARD_ROOT must be set to an absolute scratch root (never /srv/axion-evolve or the trial base)',
  db: 'rehearse: refused: REHEARSE_DATABASE_URL must name an e2e database (axion_e2e or axion_e2e<N>)',
  used: 'rehearse: refused: AXION_GUARD_ROOT must be a new, empty scratch directory (or not exist yet)',
} as const;

const LIVE_ROOT = '/srv/axion-evolve';
const TRIAL_ROOT = '/var/lib/axion-trial';
const E2E_DB = /^axion_e2e\d*$/;
const within = (p: string, top: string): boolean => p === top || p.startsWith(`${top}/`);

/** the e2e database name of a URL, or null when it is none */
export function e2eDatabaseOf(url: string | undefined): string | null {
  if (typeof url !== 'string' || url === '') return null;
  try { const name = decodeURIComponent(new URL(url).pathname.replace(/^\//, '')); return E2E_DB.test(name) ? name : null; } catch { return null; }
}

/** the real path of p: its nearest existing ancestor resolved through every symlink (a bind mount or a link to the live root shows as what it is),
 *  then the rest of p; null when a part of p is a link that does not resolve (a dangling link could still lead anywhere) */
function realOf(p: string): string | null {
  let head = resolve(p);
  const rest: string[] = [];
  for (;;) {
    let exists = true;
    try { lstatSync(head); } catch { exists = false; }
    if (exists) { try { return join(realpathSync(head), ...rest); } catch { return null; } }
    const up = dirname(head);
    if (up === head) return resolve(p);
    rest.unshift(basename(head));
    head = up;
  }
}

/** null when the rehearsal may run with this environment, else the fixed refusal. The root is checked as written AND as its real path, against the
 *  forbidden roots as written and as their real paths; a root that already holds anything (a live root's state.json, secrets/, guard/, repo.git, or
 *  any file at all) is refused, so the rehearsal can never overwrite one. `forbidden` is for the tests (a temporary stand-in for the live root). */
export function rehearsalRefusal(env: Record<string, string | undefined>, forbidden: readonly string[] = [LIVE_ROOT, TRIAL_ROOT]): string | null {
  const raw = env.AXION_GUARD_ROOT?.trim();
  if (!raw || !isAbsolute(raw)) return REHEARSE_REFUSALS.root;
  const real = realOf(raw);
  if (real === null) return REHEARSE_REFUSALS.root;
  const roots = [resolve(raw), real];
  const tops = forbidden.flatMap((f) => [resolve(f), realOf(f) ?? resolve(f)]);
  if (roots.some((r) => r === '/' || tops.some((t) => within(r, t) || within(t, r)))) return REHEARSE_REFUSALS.root;
  let used = false;
  try { used = !statSync(real).isDirectory() || readdirSync(real).length > 0; } catch (e) { used = (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
  if (used) return REHEARSE_REFUSALS.used;
  if (e2eDatabaseOf(env.REHEARSE_DATABASE_URL) === null) return REHEARSE_REFUSALS.db;
  return null;
}

/**
 * The root the rehearsal runs in: the checked real path of AXION_GUARD_ROOT (every symlink resolved), or null when the environment is refused. Everything
 * after the check uses this path (final review, Task 10 minor), so a link that is changed after the check cannot move the rehearsal elsewhere.
 */
export function rehearsalRoot(env: Record<string, string | undefined>, forbidden: readonly string[] = [LIVE_ROOT, TRIAL_ROOT]): string | null {
  if (rehearsalRefusal(env, forbidden) !== null) return null;
  return realOf(env.AXION_GUARD_ROOT!.trim());
}

// ---- the 9xx fixtures ----

const CUR_BASE = 'c'.repeat(40);
/** the synthetic current set's version (the rehearsal's rules name it as select.currentSet) */
export const REHEARSE_CURRENT_SET = { version: 5, base: CUR_BASE } as const;
const POOL_SIZE = 40;
const poolIds = (): string[] => Array.from({ length: POOL_SIZE }, (_, i) => `t${901 + i}`);
const TRAIN_IDS = Array.from({ length: 16 }, (_, i) => `t${951 + i}`);
const HOLDOUT_IDS = Array.from({ length: 4 }, (_, i) => `t${971 + i}`);
const task = (id: string, split: 'train' | 'holdout') => {
  const judge = `server/test/synthetic-${id.slice(1)}.test.ts`;
  return { id, missions: [`M-${id.slice(1)}`], request: 'a synthetic request', revertPatch: 'a synthetic patch', judgeTests: [judge], judgeFiles: { [judge]: '// synthetic\n' }, hiddenTests: [], split };
};
/** the pool file a build of `base` writes (version 3, all train, 9xx ids) */
export const poolBytes = (base: string): Buffer => Buffer.from(`${JSON.stringify({ version: 3, benchBase: base, built: 'rehearsal', skipped: [], dropTests: [], tasks: poolIds().map((id) => task(id, 'train')) }, null, 1)}\n`);
const tasksJson = (): string => `${JSON.stringify({ version: REHEARSE_CURRENT_SET.version, benchBase: CUR_BASE, tasks: [...TRAIN_IDS.map((id) => task(id, 'train')), ...HOLDOUT_IDS.map((id) => task(id, 'holdout'))], skipped: [] }, null, 1)}\n`;

/** fixed batch counts by a task's place in the pool: always solved, never solved, or mid (batch B confirms the mid ones) */
function countsOf(ids: string[], batch: 'A' | 'B'): { taskId: string; solved: number; of: number }[] {
  return ids.flatMap((taskId, i) => {
    const kind = i % 4;
    if (batch === 'A') return [kind === 0 ? { taskId, solved: 6, of: 6 } : kind === 1 ? { taskId, solved: 0, of: 6 } : { taskId, solved: 4, of: 9 }];
    return kind >= 2 ? [{ taskId, solved: 3, of: 6 }] : [];
  });
}
/** fixed train runs of the current set: one 0/1 list a run over its train tasks */
const trainRuns = (n: number) => Array.from({ length: n }, (_, r) => ({ id: `rehearse-run-${r + 1}`, purpose: 'cycle', strategyVersion: 1, engineerSeconds: 600,
  solved: TRAIN_IDS.map((_, t) => ((t * 7 + r * 3) % 5 < 2 ? 1 : 0) as 0 | 1) }));

// ---- the run ----

type Mode = 'ok' | 'die' | 'hold';
const sleep = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const SERVER_DIR = fileURLToPath(new URL('../../../server', import.meta.url));
const WORKTREE = fileURLToPath(new URL('../../..', import.meta.url));
const TICK_MS = 600;
const CEILING_MS = 30 * 60_000;
const NO_EXEC: Exec = { async run() { throw new Error('rehearse: no Workshop in a rehearsal'); }, async sleep() {} };

async function main(): Promise<number> {
  const refusal = rehearsalRefusal(process.env);
  if (refusal) { console.error(refusal); return 2; }
  // the checked real path from here on, for this process's own paths and for every in-process default that reads AXION_GUARD_ROOT (plan, select, effects)
  const real = rehearsalRoot(process.env);
  if (real === null) { console.error(REHEARSE_REFUSALS.root); return 2; }
  process.env.AXION_GUARD_ROOT = real;
  const P = runnerPaths(process.env);
  const ROOT = P.root;
  const dbUrl = process.env.REHEARSE_DATABASE_URL!;
  const dbName = e2eDatabaseOf(dbUrl)!;
  const out = (s: string) => { process.stdout.write(`rehearse: ${s}\n`); };
  const failures: string[] = [];
  const fail = (s: string) => { failures.push(s); out(`fake failure: ${s}`); };

  // the scratch root, laid out as the runner's defaults read it (steps/, secrets/, state.json come from AXION_GUARD_ROOT in-process too)
  const TREE = join(ROOT, 'tree'), STEPS = join(ROOT, 'steps'), TRIAL = join(ROOT, 'trial'), LIVE = join(ROOT, 'live.git');
  for (const d of [ROOT, STEPS, TRIAL, join(LIVE, 'info')]) mkdirSync(d, { recursive: true, mode: 0o700 });
  mkdirSync(P.secretsDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(LIVE, 'info', 'attributes'), '* -export-ignore -export-subst\n');
  // the mission CLI's database: the e2e one by name (makeEffects writes it into the env file); no credential is ever written to disk
  writeFileSync(join(ROOT, 'state.json'), `${JSON.stringify({ active: 'blue', activeImage: 'rehearse-0', activeSha: CUR_BASE, previousImage: null, previousSha: null, database: dbName })}\n`);
  writeFileSync(join(P.secretsDir, 'live.env'), `DATABASE_URL=postgresql://rehearse.invalid/${dbName}\n`, { mode: 0o600 });
  writeFileSync(join(P.secretsDir, 'rehearse.env'), 'REHEARSE_TOKEN=Zq7Lm2Xp9Rk4Vt8Wn3Hd6Bc1\n', { mode: 0o600 });
  for (const p of PINNED) { mkdirSync(dirname(join(TREE, p)), { recursive: true }); copyFileSync(join(WORKTREE, p), join(TREE, p)); }
  writeFileSync(join(TREE, 'evolve', 'bench', 'tasks.json'), tasksJson());
  // both fixtures are checked as the runner reads them before anything runs
  parseTaskSet(JSON.parse(tasksJson()));
  const probe = poolBytes('e'.repeat(40));
  parseTaskSet(JSON.parse(probe.toString('utf8')));
  buildPoolFile({ source: 'build', build: { base: 'e'.repeat(40), missionFrom: 901, missionTo: 960, excludeCommitted: true, maxCandidates: 40 } } as StepPoolBuild,
    { raw: JSON.parse(probe.toString('utf8')), sha256: createHash('sha256').update(probe).digest('hex') });

  // ---- the fake host ----
  const units = new Map<string, 'active' | 'inactive'>();
  const stops = new Map<string, () => Promise<void>>();
  const containers = new Set<string>();
  const modes: Mode[] = [];
  const counts = { cli: {} as Record<string, number>, unitStarts: 0, unitStops: 0, ticks: 0, served: 0, published: 0 };
  const ok = (stdout = ''): ProcResult => ({ code: 0, stdout, stderr: '', truncated: false });

  /** who filed each request the runner moved (claimed, done or refused), from the CLI's own answer: `runner`, a user (an account id, `u-` and 12 hex: the owner's) or anyone else
   *  (a controller would be that); only counts by class and function leave this process, never an id */
  const requesters = new Map<string, { fn: string; by: 'runner' | 'user' | 'other' }>();
  const noteRequester = (stdout: string) => {
    try {
      const r = JSON.parse(stdout) as { ok?: boolean; id?: unknown; fn?: unknown; requestedBy?: unknown };
      if (r.ok !== true || typeof r.id !== 'string' || typeof r.fn !== 'string' || typeof r.requestedBy !== 'string') return;
      const by = r.requestedBy === 'runner' ? 'runner' : /^u-[0-9a-f]{12}$/.test(r.requestedBy) ? 'user' : 'other';
      requesters.set(r.id, { fn: r.fn, by });
    } catch { /* not an answer */ }
  };
  const requesterCounts = () => {
    const o: Record<string, Record<string, number>> = { runner: {}, user: {}, other: {} };
    for (const { fn, by } of requesters.values()) o[by]![fn] = (o[by]![fn] ?? 0) + 1;
    return o;
  };

  /** the mission CLI, locally: the e2e URL from this process's environment, checked against the env file's database name */
  const missionCli = (args: string[], input: string | undefined, envFile: string): Promise<ProcResult> => {
    let name: string | null = null;
    try { const m = /^DATABASE_URL=(.*)$/m.exec(readFileSync(envFile, 'utf8')); name = m ? e2eDatabaseOf(m[1]) : null; } catch { name = null; }
    if (name === null || name !== dbName || e2eDatabaseOf(dbUrl) !== dbName) throw new Error('rehearse: the mission CLI is asked for a database that is not the e2e one');
    counts.cli[args[0] ?? ''] = (counts.cli[args[0] ?? ''] ?? 0) + 1;
    return new Promise((done, reject) => {
      const c = spawn(process.execPath, ['--import', 'tsx', 'src/cli/evolve-missions.ts', ...args], { cwd: SERVER_DIR, stdio: ['pipe', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '/tmp', DATABASE_URL: dbUrl } });
      let stdout = '', stderr = '';
      const timer = setTimeout(() => { c.kill('SIGKILL'); reject(new Error('rehearse: the mission CLI timed out')); }, 120_000);
      c.stdout.on('data', (d) => { stdout += d; });
      c.stderr.on('data', (d) => { stderr += d; });
      c.on('error', (e) => { clearTimeout(timer); reject(e); });
      c.on('close', (code) => { clearTimeout(timer); if (args[0] === 'step-request' && code === 0) noteRequester(stdout); done({ code: code ?? 1, stdout, stderr: stderr.slice(-2000), truncated: false }); });
      c.stdin.end(input ?? '');
    });
  };

  const host: Proc = async (cmd, args, o = {}) => {
    const a = args.join(' ');
    if (cmd === 'docker' && args[0] === 'run') {
      const i = args.indexOf('src/cli/evolve-missions.ts'), e = args.indexOf('--env-file');
      if (i < 0 || e < 0) { fail('a docker run that is not the mission CLI'); throw new Error('rehearse: unexpected docker run'); }
      return missionCli(args.slice(i + 1), o.input, args[e + 1]!);
    }
    if (cmd === 'docker') {
      if (a === 'ps -a --format {{.Names}}') return ok([...containers].map((c) => `${c}\n`).join(''));
      if (a === 'images --format {{.Repository}}:{{.Tag}} {{.ID}}') return ok('');
      if (args[0] === 'rm') { if (containers.delete(args.at(-1)!)) out('fake docker: a trial container is removed'); return ok(); }
      if (args[0] === 'rmi') return ok();
    }
    if (cmd === 'systemctl' && a === 'list-units --state=active,activating,deactivating --plain --no-legend axion-step*-f2-*') {
      return ok([...units].filter(([, s]) => s === 'active').map(([u]) => `${u}.service loaded active running x\n`).join(''));
    }
    if (cmd === 'systemctl' && args[0] === 'is-active' && args.length === 2) return ok(`${units.get(args[1]!) ?? 'inactive'}\n`);
    if (cmd === 'systemctl' && args[0] === 'stop' && args.length === 2) {
      counts.unitStops++;
      const s = stops.get(args[1]!);
      if (s) await s();
      units.set(args[1]!, 'inactive');
      return ok();
    }
    if (cmd === 'systemd-run') {
      const m = /^--unit (axion-step(\d+)-f2-([1-3])) --collect --property=KillMode=mixed --property=TimeoutStopSec=300 --property=RuntimeMaxSec=86400 node \S+\/evolve\/runner\/cli\.ts step run F2 build --step (\d+) --attempt ([1-3])$/.exec(a);
      if (!m || m[2] !== m[4] || m[3] !== m[5]) { fail('a build unit with arguments other than the step and the attempt'); return { code: 1, stdout: '', stderr: '', truncated: false }; }
      counts.unitStarts++;
      units.set(m[1]!, 'active');
      void unit(Number(m[2]), Number(m[3]), modes.shift() ?? 'ok').catch(() => { fail('the simulated build unit stopped with an error'); units.set(m[1]!, 'inactive'); });
      return ok();
    }
    if (cmd === 'git' && args[0] === 'clone' && args[1] === '--bare' && args[2] === '--no-local' && args[3] === LIVE && args.length === 5 && within(resolve(args[4]!), TRIAL)) {
      mkdirSync(args[4]!, { recursive: true });
      return ok();
    }
    fail('a program the rehearsal does not fake');
    throw new Error('rehearse: an unexpected program');
  };

  const logs: string[] = [];
  const base = makeEffects({ paths: P, proc: host, exec: NO_EXEC, prefix: 'axion-rehearse', guardBin: join(ROOT, 'no-guard', 'axion-guard'), uidGid: '64999:64999', workerIds: '64999:64998',
    log: (s: string) => { if (logs.includes(s)) return; logs.push(s); if (logs.length > 8) logs.shift(); out(s); } });
  const fx: RunnerEffects = {
    ...base,
    missions: {
      ...base.missions,
      async benchTaskCounts(q) {
        if (!q.step) return { tasks: [], seconds: 0 };
        let ids: string[] = [];
        try { ids = (JSON.parse(readFileSync(join(STEPS, String(q.step.number), 'pool.json'), 'utf8')) as { tasks: { id: string }[] }).tasks.map((t) => t.id); } catch { ids = []; }
        return { tasks: countsOf(ids, q.step.batch), seconds: 0, secondsToday: 0, running: [] };
      },
      async stepTrainRuns(q) { return q.base === CUR_BASE ? trainRuns(q.n) : []; },
    },
  };

  /** the simulated build unit of step n, attempt k */
  async function unit(n: number, k: number, mode: Mode): Promise<void> {
    const name = unitName(n, k);
    const dir = join(STEPS, String(n));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const beat = () => { writeFileSync(join(dir, 'f2.heartbeat'), `${new Date().toISOString()}\n`, { mode: 0o600 }); };
    const ev = (summary: Record<string, number | boolean | string>) => fx.missions.stepEvent({ number: n, fn: 'F2', actor: 'runner', summary: { ...summary, attempt: k }, textMd: null });
    beat();
    out(`build unit of step ${n}, attempt ${k}: started (${mode})`);
    await sleep(1500);
    const s = await fx.missions.stepState();
    const rules = s.rules?.rules as { pool?: { source?: string; build?: { base?: string } } } | undefined;
    const b = rules?.pool?.source === 'build' ? rules.pool.build?.base : undefined;
    if (s.step?.number !== n || typeof b !== 'string') { fail('the build unit found no build pool'); units.set(name, 'inactive'); return; }
    await ev({ stage: 'start', candidates: POOL_SIZE + 4 });
    beat();
    if (mode === 'die') {
      containers.add(`axion-t${n}t-left`);
      units.set(name, 'inactive');
      out(`build unit of step ${n}, attempt ${k}: died without an end event`);
      return;
    }
    if (mode === 'hold') {
      const timer = setInterval(beat, 2000);
      await new Promise<void>((done) => {
        stops.set(name, async () => {
          clearInterval(timer);
          stops.delete(name);
          await ev({ stage: 'end', ok: false, qualified: 0, left: 0, cleanupOk: true, stopped: true });
          out(`build unit of step ${n}, attempt ${k}: stopped; its end event is written`);
          done();
        });
      });
      return;
    }
    await sleep(1500);
    const bytes = poolBytes(b);
    writeFileSync(join(dir, 'pool.json'), bytes, { mode: 0o600 });
    await ev({ stage: 'build', candidates: POOL_SIZE + 4, qualified: POOL_SIZE, notCandidate: 0 });
    await ev({ stage: 'end', ok: true, qualified: POOL_SIZE, left: 0, cleanupOk: true, stopped: false });
    units.set(name, 'inactive');
    out(`build unit of step ${n}, attempt ${k}: ended with its pool (${POOL_SIZE} tasks)`);
  }

  // ---- stdin: the fixed words ----
  let quit = false;
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const w = line.trim();
    let m: RegExpExecArray | null;
    if (w === 'quit') quit = true;
    else if ((m = /^unit (ok|die|hold)$/.exec(w))) { modes.push(m[1] as Mode); out(`the next build unit: ${m[1]}`); }
    else if ((m = /^file outside-plan ([1-9]\d{0,3})$/.exec(w))) {
      const n = Number(m[1]);
      void fx.missions.stepFile({ number: n, fn: 'F6', params: { kind: 'result', phase: 'report', attempt: 1 } })
        .then((r) => out(`filed outside-plan for step ${n}: ${r.ok ? (r.existed ? 'existed' : 'filed') : 'refused'}`), () => fail('the outside-plan request could not be filed'));
    } else if (w !== '') out('an unknown command is ignored');
  });
  rl.on('close', () => { quit = true; });

  out(`ready (root set up; the mission CLI runs against the e2e database; tick every ${TICK_MS} ms)`);
  const until = Date.now() + CEILING_MS;
  while (!quit && Date.now() < until) {
    counts.ticks++;
    // a fresh effects object each tick: the tick's quiet memo never holds the rehearsal back (the clock stays real)
    const r = await stepTick({ ...fx }, { steps: true, root: TREE, stepsDir: STEPS, plan: { proc: host, trialBase: TRIAL, liveRepo: LIVE, cli: installedCli() } });
    if (r === 'served') counts.served++;
    if (r === 'published') counts.published++;
    await sleep(TICK_MS);
  }
  for (const [name] of [...units].filter(([, s]) => s === 'active')) { const s = stops.get(name); if (s) await s(); units.set(name, 'inactive'); }
  out(`summary ${JSON.stringify({ ...counts, requesters: requesterCounts(), unitsActive: [...units.values()].filter((s) => s === 'active').length, containersLeft: containers.size, failures: failures.length, ceiling: Date.now() >= until })}`);
  return failures.length === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), () => { console.error('rehearse: stopped with an error (details withheld)'); process.exit(1); });
}
