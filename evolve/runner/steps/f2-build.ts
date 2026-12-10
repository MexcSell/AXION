// Evolution step 15, F2 (S15-R4), the build: `axion-evolve step run F2 build --base <40-hex> --missions <M-a..M-b|M-x,M-y,...> [--version 2|3 [--old-sets <v1>,<v2>]]`.
// Run by the controller (root, in tmux) outside runner ticks; it never takes runner.lock. It runs build-tasks.ts, as a child process, on a trial Guard
// (AXION_GUARD_ROOT=/var/lib/axion-trial/<n>, AXION_GUARD_PREFIX=axion-t<n>t; build-tasks.ts itself refuses a root under /srv/axion-evolve and the
// live prefix, S4-R29). The request texts come from the mission CLI (stepRequestsText) and are scanned for secrets and emails before anything is
// written. Everything it writes goes to the step's directory (mode 700, files 0600). The child's output goes to <out>/build.log, never to the runner's
// log or to an event. Events carry counts only (S15-R9). The trial images and containers are removed at the end, whatever happened.
// Anti-gaming: no id, text, check name or per-task result in any output, event or error text; skip reasons are counted in fixed buckets.
//
// build-tasks.ts takes --version only with --from-went-live (and --qualified-out and --old-sets only with --version 3), never with --missions. So with
// --version 2|3 F2 hands it a went-live file and a history file of its own making (<out>/went-live.jsonl, <out>/history.jsonl: the candidates after the
// revert and injected filter, 0600), and build-tasks.ts then applies its own selection (the builder's floor, VERSION_FLOOR; the fixed CANDIDATES are added; v2 also caps the
// set at its default --max 20). The range stays binding: F2 refuses (usage, exit 2) a --version run with a mission below the floor, only the candidates'
// request texts are handed over, and the counts take only the skips of F2's own candidates.

import { spawn } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerEffects } from '../loop.ts';
import { secretForms } from '../gates.ts';
import { KNOWN_INJECTED_MISSIONS } from '../selfimprove.ts';
import { VERSION_FLOOR } from '../../bench/build-tasks.ts';
import { scrubSummary, stepScrubber } from './scrub.ts';
import type { StepSummary } from '../../../shared/contracts/src/evolve-steps.ts';

const MISSION_RE = /^M-\d{1,6}$/;
const MAX_MISSIONS = 2000;
/** build-tasks.ts's selectCandidates drops every went-live mission below this number (its default `from`) */
const MIN_SECRET = 12;
/** the credential markers the gates look for, and the shapes of a token; matched without regard to case */
const MARKERS = ['sk-ant-', 'CLAUDE_CODE_OAUTH', '-----BEGIN'];
const TOKEN_SHAPES = [/\bsk-[A-Za-z0-9_-]{16,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /\bAKIA[0-9A-Z]{16}\b/, /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/];
/** an address has an alphabetic TLD: a version pin (pkg@18.2.0, pkg@5.1) is no address */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/;
const BUILD_FAILED = 'the build did not finish (see build.log in the step directory)';

/**
 * Secret and email hits in `texts` (a count per kind, never a text): a text counts once per kind. A secret hit is any form of a secret value
 * (length 12 or more, as the gates read them), a credential marker or a token-shaped string.
 */
export function scanTexts(texts: Record<string, string>, secrets: string[]): { secretHits: number; emailHits: number } {
  const forms = [...new Set(secrets.map((s) => s.trim()).filter((s) => s.length >= MIN_SECRET))].flatMap((v) => secretForms(v));
  let secretHits = 0, emailHits = 0;
  for (const text of Object.values(texts)) {
    const lower = text.toLowerCase();
    if (forms.some((f) => text.includes(f) || lower.includes(f.toLowerCase())) || MARKERS.some((m) => lower.includes(m.toLowerCase())) || TOKEN_SHAPES.some((r) => r.test(text))) secretHits++;
    if (EMAIL.test(text)) emailHits++;
  }
  return { secretHits, emailHits };
}

/** where the trial Guard lives, its docker prefix and the step's directory */
export function trialPaths(n: number): { root: string; prefix: string; out: string } {
  return { root: `/var/lib/axion-trial/${n}`, prefix: `axion-t${n}t`, out: `/srv/axion-evolve/steps/${n}` };
}

/** `docker <args>`: the exit code and stdout (stderr is dropped) */
export type Docker = (args: string[]) => Promise<{ code: number; stdout: string }>;
/** a child: the program, its argv, env and cwd; its stdout and stderr go to the file `log` (mode 0600); the exit code */
export type Spawner = (cmd: string, args: string[], o: { env: Record<string, string>; cwd: string; log: string; onKill: (kill: () => void) => void }) => Promise<number>;
/** where SIGINT and SIGTERM come from (the process; a test passes its own) */
export type Signals = { on(sig: 'SIGINT' | 'SIGTERM', fn: () => void): void; off(sig: 'SIGINT' | 'SIGTERM', fn: () => void): void };

/** everything a test replaces: the defaults are the real thing */
export type F2Deps = { uid?: () => number; spawn?: Spawner; docker?: Docker; trialRoot?: string; outDir?: string; installedRoot?: string; signals?: Signals; afterStaleLock?: () => void };

const defaultDocker: Docker = (args) => new Promise((done) => {
  const c = spawn('docker', args, { stdio: ['ignore', 'pipe', 'ignore'] });
  let stdout = '';
  c.stdout.on('data', (b: Buffer) => { stdout += b.toString('utf8'); });
  c.on('error', () => done({ code: 127, stdout: '' }));
  c.on('close', (code) => done({ code: code ?? 1, stdout }));
});

const defaultSpawn: Spawner = (cmd, args, o) => new Promise((done) => {
  const fd = openSync(o.log, 'a', 0o600);
  chmodSync(o.log, 0o600);
  const c = spawn(cmd, args, { env: o.env, cwd: o.cwd, stdio: ['ignore', fd, fd] });
  let timer: NodeJS.Timeout | undefined;
  const end = (code: number) => { clearTimeout(timer); try { closeSync(fd); } catch { /* closed already */ } done(code); };
  // SIGTERM to the child, SIGKILL when it is still there after 10 s
  o.onKill(() => { c.kill('SIGTERM'); timer = setTimeout(() => { c.kill('SIGKILL'); }, 10_000); timer.unref(); });
  c.on('error', () => end(1));
  c.on('close', (code) => end(code ?? 1));
});

/** what is left under the prefix after a removal; `ok` is false when a list failed (nothing is then known) or anything is left */
export type CleanupResult = { images: number; containers: number; imagesLeft: number; containersLeft: number; ok: boolean };

/**
 * Removes the docker containers and then the images whose names start with `prefix` (a trial prefix `axion-t<n>t`: any other prefix throws, so the
 * live Guard's `axion-…` names can never match). Containers `docker rm -f -v`, images `docker rmi -f` (an untagged image of the prefix by its id); the
 * counts are of the removals that succeeded. It then lists again: `containersLeft` and `imagesLeft` are what still carries the prefix, and a failed
 * list (before or after) makes `ok` false.
 */
export async function cleanupTrial(fx: RunnerEffects, prefix: string, docker: Docker = defaultDocker): Promise<CleanupResult> {
  void fx;
  if (!/^axion-t\d{1,4}t$/.test(prefix)) throw new Error('cleanupTrial: not a trial prefix');
  /** the matching entries: [name, ref to remove it by]; null when the list failed */
  const list = async (kind: 'containers' | 'images'): Promise<[string, string][] | null> => {
    const r = await docker(kind === 'containers' ? ['ps', '-a', '--format', '{{.Names}}'] : ['images', '--format', '{{.Repository}}:{{.Tag}} {{.ID}}']);
    if (r.code !== 0) return null;
    const out = new Map<string, string>();
    for (const l of r.stdout.split('\n')) {
      const [name, id] = l.trim().split(/\s+/);
      if (!name?.startsWith(prefix)) continue;
      out.set(name, kind === 'images' && name.endsWith(':<none>') && id ? id : name);
    }
    return [...out];
  };
  const sweep = async (kind: 'containers' | 'images'): Promise<{ removed: number; ok: boolean }> => {
    const before = await list(kind);
    if (before === null) return { removed: 0, ok: false };
    let removed = 0;
    for (const [name, ref] of before) if ((await docker(kind === 'containers' ? ['rm', '-f', '-v', ref] : ['rmi', ...(ref === name ? ['-f'] : []), ref])).code === 0) removed++;
    const after = await list(kind);
    return { removed, ok: after !== null && after.length === 0 };
  };
  const after = async (kind: 'containers' | 'images'): Promise<number> => (await list(kind))?.length ?? 0;
  const c = await sweep('containers');
  const i = await sweep('images');
  return { containers: c.removed, images: i.removed, containersLeft: await after('containers'), imagesLeft: await after('images'), ok: c.ok && i.ok };
}

type Parsed = { base: string; missions: string[]; version?: 2 | 3; oldSets?: string[] };

/** `--base <40-hex> --missions <M-a..M-b|M-x,M-y> [--version 2|3 [--old-sets a,b]]`, each at most once; the parse, or the text of the problem */
function parseArgs(args: string[]): Parsed | string {
  const [sub, ...rest] = args;
  if (sub !== 'build') return 'F2 takes `build` first';
  const o: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i];
    if (!k?.startsWith('--') || !['base', 'missions', 'version', 'old-sets'].includes(k.slice(2)) || k.slice(2) in o || rest[i + 1] === undefined) return 'unknown, repeated or incomplete option';
    o[k.slice(2)] = rest[i + 1];
  }
  if (o.base === undefined || !/^[0-9a-f]{40}$/.test(o.base)) return '--base must be a full 40-hex commit id';
  if (o.missions === undefined) return '--missions is required';
  let missions: string[];
  const range = /^(M-\d{1,6})\.\.(M-\d{1,6})$/.exec(o.missions);
  if (range) {
    const a = Number(range[1].slice(2)), b = Number(range[2].slice(2));
    if (a > b || b - a + 1 > MAX_MISSIONS) return `--missions: a range runs upward and covers at most ${MAX_MISSIONS} missions`;
    missions = Array.from({ length: b - a + 1 }, (_, i) => `M-${a + i}`);
  } else {
    missions = o.missions.split(',');
    if (missions.length > MAX_MISSIONS || !missions.every((m) => MISSION_RE.test(m))) return '--missions takes M-a..M-b or M-x,M-y,... (M-<1 to 6 digits>)';
    missions = [...new Set(missions)];
  }
  if (o.version === undefined) return o['old-sets'] === undefined ? { base: o.base, missions } : '--old-sets belongs to --version 3';
  if (o.version !== '3' && o.version !== '2') return '--version takes 2 or 3';
  if (o.version === '2') return o['old-sets'] === undefined ? { base: o.base, missions, version: 2 } : '--old-sets belongs to --version 3';
  const oldSets = (o['old-sets'] ?? '').split(',');
  if (oldSets.length !== 2 || oldSets.some((p) => !isAbsolute(p) || p.includes('\0'))) return '--version 3 needs --old-sets <v1 file>,<v2 file> (two absolute paths)';
  return { base: o.base, missions, version: 3, oldSets };
}

/** build-tasks' historyFacts: `injected` true or a non-empty string */
const isInjected = (v: unknown): boolean => v === true || (typeof v === 'string' && v !== '');

const installedRoot = (): string => fileURLToPath(new URL('../../..', import.meta.url));

/** the fixed buckets a skip reason is counted in (the text itself is never kept: it names missions and tests) */
const SKIP_BUCKETS: [string, RegExp][] = [
  ['skipNoCommit', /^no commit /], ['skipMerge', /^a merge commit/], ['skipNoRequest', /^no request text/], ['skipTestOnly', /^no product files/],
  ['skipNoOwnTest', /^no test file of its own/], ['skipRevert', /^the revert does not apply/], ['skipJudgeFails', /^every judge test fails/],
  ['skipCredential', /^a credential marker/], ['skipLeftOut', /^left out/],
];

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

/** counts from the outputs and the child's stdout line; numbers only */
function countsOf(out: string, version: 2 | 3 | undefined, candidates: ReadonlySet<string>): Record<string, number> {
  const set = readJson(join(out, 'tasks.json')) as { tasks?: unknown[]; skipped?: { why?: unknown }[] } | null;
  const qual = readJson(join(out, 'qualified.json')) as { qualifying?: unknown[] } | null;
  const tasks = Array.isArray(set?.tasks) ? set.tasks.length : 0;
  const s: Record<string, number> = { tasks, qualified: version === 3 && Array.isArray(qual?.qualifying) ? qual.qualifying.length : tasks };
  const names = [...SKIP_BUCKETS.map(([k]) => k), 'skipOther'];
  const buckets: Record<string, number> = {};
  let skipped = 0;
  for (const x of Array.isArray(set?.skipped) ? set.skipped : []) {
    // only F2's own candidates count (build-tasks adds its fixed CANDIDATES in --version mode)
    if (typeof (x as { mission?: unknown })?.mission !== 'string' || !candidates.has((x as { mission: string }).mission)) continue;
    skipped++;
    const why = typeof x?.why === 'string' ? x.why : '';
    const b = SKIP_BUCKETS.find(([, re]) => re.test(why))?.[0] ?? 'skipOther';
    buckets[b] = (buckets[b] ?? 0) + 1;
  }
  s.skipped = skipped;
  for (const k of names) s[k] = buckets[k] ?? 0;
  // the child's own stdout line ({"out":…,"hard":<n>}): the hard count only, and only as a number
  let hard = 0;
  try {
    const line = readFileSync(join(out, 'build.log'), 'utf8').split('\n').reverse().find((l) => l.startsWith('{"out":'));
    const h = line ? (JSON.parse(line) as { hard?: unknown }).hard : undefined;
    hard = typeof h === 'number' && Number.isFinite(h) ? h : Array.isArray(h) ? h.length : 0;
  } catch { /* no line: 0 */ }
  s.hard = hard;
  return s;
}

/** `run`'s body with its effects injectable (tests); `run` is this with the real ones */
export async function runF2(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void, deps: F2Deps = {}): Promise<number> {
  const usage = (why: string): number => { err(`axion-evolve step run F2: ${why}`); err('usage: axion-evolve step run F2 build --base <40-hex> --missions <M-a..M-b|M-x,M-y,...> [--version 2|3 [--old-sets <v1 file>,<v2 file>]]'); return 2; };
  const p = parseArgs(args);
  if (typeof p === 'string') return usage(p);
  if (p.version !== undefined && p.missions.some((m) => Number(m.slice(2)) < VERSION_FLOOR)) return usage('with --version the missions start at the builder\'s floor (build-tasks drops the earlier ones)');
  const refuse = (why: string): number => { err(`axion-evolve step run F2 build: refused (${why})`); return 1; };
  if ((deps.uid ?? (() => process.getuid?.() ?? -1))() !== 0) return refuse('it runs as root only: the trial Guard and the step directory belong to root');
  let st;
  try { st = await fx.missions.stepState(); } catch { err('axion-evolve step run F2 build: the step state cannot be read; nothing changed'); return 1; }
  if (st.step === null || st.step.state !== 'frozen') return refuse('there is no frozen step; the build runs only after the freeze');
  const n = st.step.number;
  const tp = trialPaths(n);
  const trialRoot = deps.trialRoot ?? tp.root, outDir = deps.outDir ?? tp.out;
  const tree = deps.installedRoot ?? installedRoot();
  const buildTasks = join(tree, 'evolve', 'bench', 'build-tasks.ts'), guardCli = join(tree, 'evolve', 'guard', 'cli.ts');
  if (!existsSync(buildTasks) || !existsSync(guardCli)) return refuse('the installed tree has no build-tasks.ts or no Guard CLI');
  if (!existsSync(join(trialRoot, 'repo.git'))) return refuse('the trial Guard is not set up: its repository is missing');
  let secrets: string[];
  try { secrets = await fx.secrets(); } catch { secrets = []; }
  if (secrets.length === 0) return refuse('the secrets (secrets/*.env) cannot be read, so nothing could be scanned');

  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  /** one event: counts only; text and summary pass the step scrubber (built now: the outputs may exist by now); a failure here is no reason to stop */
  const emit = async (summary: Record<string, number | boolean | string>, text: string): Promise<void> => {
    let sum: StepSummary | null = null, textMd: string | null = null;
    try {
      const scrub = stepScrubber(tree, dirname(outDir));
      sum = scrubSummary(summary, scrub);
      textMd = scrub(text);
    } catch { sum = null; }
    if (sum === null) { err('axion-evolve step run F2 build: an event was not written (the step scrubber could not be applied)'); return; }
    try {
      const r = await fx.missions.stepEvent({ number: n, fn: 'F2', actor: 'controller', summary: sum, textMd });
      if (!r.ok) err(`axion-evolve step run F2 build: an event was refused (${r.refusal.error})`);
    } catch { err('axion-evolve step run F2 build: an event could not be written'); }
  };

  // one F2 per step: <out>/f2.lock (O_EXCL, the pid in it; stale when that pid is dead). Not runner.lock (I7).
  const lock = join(outDir, 'f2.lock');
  const take = (): boolean => { try { writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }); return true; } catch { return false; } };
  if (!take()) {
    let pid = NaN;
    try { pid = Number(readFileSync(lock, 'utf8').trim()); } catch { /* gone, or unreadable: not stale */ }
    let dead = false;
    if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); } catch (e) { dead = (e as NodeJS.ErrnoException).code === 'ESRCH'; } }
    if (!dead) return refuse('another F2 run holds this step (its f2.lock exists)');
    // unlink only the lock that was seen dead (a run that took it over meanwhile has its own pid in it); the loser of the create below refuses
    let again = NaN;
    try { again = Number(readFileSync(lock, 'utf8').trim()); } catch { /* gone */ }
    if (again === pid) { try { unlinkSync(lock); } catch { /* the other run removed it */ } }
    deps.afterStaleLock?.();
    if (!take()) return refuse('another F2 run holds this step (its f2.lock exists)');
  }
  const go = async (): Promise<number> => {
  // the candidates: the missions asked for whose change went live, minus the injected demos and the reverts (the runner's own record and history)
  const wentLive = new Map<string, string>();
  for (const m of p.missions) {
    let c: string | null;
    try { c = await fx.wentLive(m); } catch { err('axion-evolve step run F2 build: the went-live record cannot be read; nothing changed'); return 1; }
    if (c) wentLive.set(m, c);
  }
  let history;
  try { history = await fx.readHistory(); } catch { err('axion-evolve step run F2 build: the runner history cannot be read; nothing changed'); return 1; }
  const excludedSet = new Set<string>(KNOWN_INJECTED_MISSIONS);
  for (const h of history) if (typeof h.mission === 'string' && (isInjected((h as { injected?: unknown }).injected) || h.origin === 'revert' || (h.revertOf && typeof h.revertOf === 'object'))) excludedSet.add(h.mission);
  const live = [...wentLive.keys()];
  const candidates = live.filter((m) => !excludedSet.has(m));
  await emit({ stage: 'start', requested: p.missions.length, wentLive: live.length, excluded: live.length - candidates.length, candidates: candidates.length, version: p.version ?? 0 },
    `F2 build started: ${candidates.length} candidates of ${p.missions.length} missions asked for.`);
  if (candidates.length === 0) { err('axion-evolve step run F2 build: no candidate (no asked-for mission went live without being a revert or a demo)'); return 1; }

  let texts: Record<string, string>;
  try { texts = await fx.missions.stepRequestsText({ missions: candidates }); } catch { err('axion-evolve step run F2 build: the request texts cannot be read; nothing changed'); return 1; }
  const have = candidates.filter((m) => Object.hasOwn(texts, m));
  const kept: Record<string, string> = {};
  for (const m of have) kept[m] = texts[m];
  const scan = scanTexts(kept, secrets);
  if (scan.secretHits > 0 || scan.emailHits > 0) {
    await emit({ stage: 'scan', texts: have.length, secretHits: scan.secretHits, emailHits: scan.emailHits }, `F2 build stopped: the request texts hold ${scan.secretHits} secret hits and ${scan.emailHits} email hits; nothing was built.`);
    err(`axion-evolve step run F2 build: stopped, the request texts hold ${scan.secretHits} secret hit(s) and ${scan.emailHits} email hit(s) (counts only); nothing was written or built`);
    return 1;
  }
  const requests = join(outDir, 'requests.json');
  writeFileSync(requests, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
  chmodSync(requests, 0o600);

  const argv = [buildTasks, '--repo', join(trialRoot, 'repo.git'), '--base', p.base, '--requests', requests, '--out', join(outDir, 'tasks.json'), '--guard-cli', guardCli];
  if (p.version === undefined) argv.push('--missions', have.join(','));
  else {
    // build-tasks.ts takes --version only with --from-went-live: its input files are the candidates' went-live lines and history lines (ids and fixed fields only)
    const wl = join(outDir, 'went-live.jsonl'), hi = join(outDir, 'history.jsonl');
    writeFileSync(wl, have.map((m) => `${JSON.stringify({ mission: m, commit: wentLive.get(m) })}\n`).join(''), { mode: 0o600 });
    writeFileSync(hi, history.filter((h) => typeof h.mission === 'string' && have.includes(h.mission)).map((h) => `${JSON.stringify({ mission: h.mission, event: h.event, attempt: h.attempt, outcome: h.outcome })}\n`).join(''), { mode: 0o600 });
    chmodSync(wl, 0o600); chmodSync(hi, 0o600);
    argv.push('--from-went-live', wl, '--history', hi, '--version', String(p.version));
    if (p.version === 3) argv.push('--old-sets', p.oldSets!.join(','), '--qualified-out', join(outDir, 'qualified.json'));
  }
  // the candidates, in the shape the step scrubber reads, so they are in its union even when the build fails (S15-R9)
  const cand = join(outDir, 'candidates.json');
  writeFileSync(cand, `${JSON.stringify({ tasks: [], skipped: candidates.map((m) => ({ mission: m })) })}\n`, { mode: 0o600 });
  chmodSync(cand, 0o600);
  const log = join(outDir, 'build.log');
  writeFileSync(log, '', { mode: 0o600 });
  chmodSync(log, 0o600);

  const cleanup = async (): Promise<CleanupResult> => {
    try { return await cleanupTrial(fx, tp.prefix, deps.docker); } catch { return { images: 0, containers: 0, imagesLeft: 0, containersLeft: 0, ok: false }; }
  };
  // Ctrl-C or a kill: the first signal is remembered and the child is stopped; the one `finally` below then cleans up once, and the run returns 130 or 143.
  // A second signal does nothing. The handler itself never cleans.
  const sigs: Signals = deps.signals ?? process;
  let stopping = 0, killChild: (() => void) | null = null;
  const onSignal = (code: number) => () => { if (stopping) return; stopping = code; killChild?.(); };
  const onInt = onSignal(130), onTerm = onSignal(143);
  sigs.on('SIGINT', onInt);
  sigs.on('SIGTERM', onTerm);
  const release = (): void => { sigs.off('SIGINT', onInt); sigs.off('SIGTERM', onTerm); };
  // a run that was killed left its containers and images: remove them first, and stop when that cannot be done
  const pre = await cleanup();
  if (!pre.ok) {
    release();
    await emit({ stage: 'cleanup', phase: 'before', images: pre.images, containers: pre.containers, imagesLeft: pre.imagesLeft, containersLeft: pre.containersLeft, cleanupOk: false }, 'F2 build stopped: the trial images and containers could not be cleared before the build.');
    err('axion-evolve step run F2 build: refused (the trial images and containers cannot be cleared first; counts are in the event)');
    return 1;
  }

  let cleaned: CleanupResult = { images: 0, containers: 0, imagesLeft: 0, containersLeft: 0, ok: false }, ok = false;
  try {
    // the child's environment: ours without any AXION_GUARD_* (a live override must not reach the trial Guard), plus the two F2 sets
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('AXION_GUARD_')) env[k] = v;
    env.AXION_GUARD_ROOT = trialRoot;
    env.AXION_GUARD_PREFIX = tp.prefix;
    const code = stopping ? null : await (deps.spawn ?? defaultSpawn)(process.execPath, argv, { env, cwd: tree, log, onKill: (k) => { killChild = k; if (stopping) k(); } });
    for (const f of ['tasks.json', 'qualified.json']) { try { chmodSync(join(outDir, f), 0o600); } catch { /* not written */ } }
    if (code === null) {
      /* a signal came before the build started: nothing was built */
    } else if (code !== 0) {
      await emit({ stage: 'build', exitCode: code, candidates: have.length }, BUILD_FAILED);
      err(`axion-evolve step run F2 build: ${BUILD_FAILED}`);
    } else {
      // the outputs and the log are scanned before anything reads them (S15-R4); a hit stops here with a count
      const files: Record<string, string> = {};
      for (const f of ['tasks.json', 'qualified.json', 'build.log']) { try { files[f] = readFileSync(join(outDir, f), 'utf8'); } catch { /* not written (qualified.json only with --version 3) */ } }
      const sets = { ...files };
      delete sets['build.log'];
      // secrets in the outputs and the log, emails in the task files (the log may quote a commit subject)
      const outScan = { secretHits: scanTexts(files, secrets).secretHits, emailHits: scanTexts(sets, secrets).emailHits };
      if (outScan.secretHits > 0 || outScan.emailHits > 0) {
        await emit({ stage: 'build', exitCode: 0, outputSecretHits: outScan.secretHits, outputEmailHits: outScan.emailHits }, `F2 build stopped: the outputs hold ${outScan.secretHits} secret hits and ${outScan.emailHits} email hits.`);
        err(`axion-evolve step run F2 build: stopped, the outputs hold ${outScan.secretHits} secret hit(s) and ${outScan.emailHits} email hit(s) (counts only)`);
      } else {
        const c = countsOf(outDir, p.version, new Set(candidates));
        await emit({ stage: 'build', exitCode: 0, candidates: have.length, ...c }, `F2 build done: ${have.length} candidates, ${c.qualified} qualified, ${c.hard} hard, ${c.skipped} skipped.`);
        out(`F2 build done: ${have.length} candidates, ${c.qualified} qualified, ${c.hard} hard, ${c.skipped} skipped; the outputs are in ${outDir}`);
        ok = true;
      }
    }
  } catch { err('axion-evolve step run F2 build: the build could not be run'); } finally {
    cleaned = await cleanup();
    await emit({ stage: 'cleanup', phase: 'after', images: cleaned.images, containers: cleaned.containers, imagesLeft: cleaned.imagesLeft, containersLeft: cleaned.containersLeft, cleanupOk: cleaned.ok },
      `F2 build cleanup: ${cleaned.images} images and ${cleaned.containers} containers removed; ${cleaned.imagesLeft} images and ${cleaned.containersLeft} containers left.`);
    if (!cleaned.ok) err('axion-evolve step run F2 build: the trial images or containers could not be fully removed (counts are in the event)');
    release();
  }
  return stopping || (ok && cleaned.ok ? 0 : 1);
  };
  try { return await go(); } finally { try { unlinkSync(lock); } catch { /* gone */ } }
}

export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number> {
  return runF2(fx, args, out, err);
}
