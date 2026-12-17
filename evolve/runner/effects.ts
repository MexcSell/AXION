// The runner's real effects (evolution step 2): files under the root, git in the Guard's bare repository, the Workshop
// (workshop.ts), the typecheck container, the mission CLI in the live image, and the Guard's CLI. Argument arrays only,
// never a shell string; no secret is ever an argument (the Workshop token travels only in its root-only --env-file).
//
// The commit (plan Global Constraints): the Workshop gets an exported tree without .git. The runner builds the commit
// with git plumbing in the Guard's repository with a temporary index AND a scratch object directory
// (<change>/a<n>/{index,objects}, the repository's objects as alternates), hooks and fsmonitor off, no system/global
// config (so no filter, textconv, external diff or excludes from anywhere but repo.git), `add -A -f` (the exact tree, an
// ignored file too). Nothing enters repo.git before the secret gate passed (importObjects); a secret hit deletes the
// change directory and with it every object the engineer's tree produced. No push to GitHub, ever.

import { spawn } from 'node:child_process';
import { appendFile, chmod, copyFile, lstat, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { closeSync, constants as fsConstants, existsSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { acquireLock, currentBootId } from '../guard/effects.ts';
import { Busy } from '../guard/deploy.ts';
import { readState } from '../guard/state.ts';
import { envFileValue } from '../guard/effects-util.ts';
import { assertSha, isPlainRef, MAIN_REF, parseNameStatusZ } from '../guard/effects-git.ts';
import { isCanonicalPath } from '../guard/classify.ts';
import { SAFE_PATH } from './gates.ts';
import { LOG_OPTS } from '../guard/effects-docker.ts';
import { resolveRunAs } from '../guard/effects-util.ts';
import { realHost } from '../guard/host.ts';
import type { Host } from '../guard/host.ts';
import { realExec, runAttacker, runEngineer, runIdea, runJudge, runProposer, runReviewer, runStepReviewer, WORKSHOP_DEFAULTS } from './workshop.ts';
import { ATTACK_REF_PREFIX, isAttackPath } from './attack.ts';
import type { Exec, WorkshopConfig } from './workshop.ts';
import type { IdeaInfo, Mission } from './prompts.ts';
import type { CliConfig, CliSignals, CliStrategy, DeployAnswer, GuardResult, GuardStep, HistoryEntry, MissionCli, RunnerEffects, WriteResult } from './loop.ts';
import type { ChurnEntry } from './churn.ts';
import { IDEAS, QUOTA } from './config.ts';
import { SIGNAL_BOUNDS } from './signals.ts';
import { validRequest } from './revert.ts';
import { CAPS, CLI_ENV_DIR, CONTAINER_PREFIXES, DB_USER, WORKER_USER, GUARD_BIN, GUARD_LOG_DIR, WORKER_PREFIXES, HISTORY_KEEP, MAX_DIFF_BYTES, OUTCOMES_KEEP, REF_PREFIX, SOCKET_DIR, TIMING, changeRefOf } from './config.ts';
import type { RunnerPaths } from './config.ts';
import { parseTestEnd, PROOF_REF_PREFIX, VACUOUS_SCRIPT, vacuousPath } from './proof.ts';
import type { GuardTestAnswer } from './proof.ts';
import { BENCH_DIR, BENCH_DROP_PATHS, BENCH_PURPOSES, RUN_ID_RE, TASK_ID_RE } from './bench.ts';
import { isScriptTestName, isServerTestPath, isTestPath } from '../guard/test-run.ts';
import type { BenchCli, BenchPurpose, BenchRunRow, CliStrategyRow } from './bench.ts';
import { proposerDrops, scrubber } from './selfimprove.ts';
import type { EvidenceMission, SelfImproveCli } from './selfimprove.ts';
import type { PopulationCli, PopulationMember } from './oneoff.ts';
import { checkStepSummary, parseStepRules, STEP_ACTOR_NAMES, STEP_ATTEMPTS, STEP_DESIGN_STATE_NAMES, STEP_EVENT_FN_NAMES, STEP_EVENTS_MAX, STEP_PHASES, STEP_REQUEST_FN_NAMES, STEP_REQUEST_STATE_NAMES, STEP_STATE_NAMES } from './stepcli.ts';
import type { StepCli, StepClaimedRequest, StepEventRow, StepPendingRequest, StepPlanRequest, StepStateAnswer } from './stepcli.ts';
import type { AnyStepRules, StepPhase, StepRequestFn } from '../../shared/contracts/src/evolve-steps.ts'; // types only: shared/ is not installed with the runner
import { parseMeasureEnd } from './outcome.ts';
import type { OutcomeRecord } from './outcome.ts';
import type { MeasureAnswer } from './outcome-tick.ts';

export type ProcResult = { code: number; stdout: string; stderr: string; truncated: boolean };
export type ProcOpts = {
  input?: string;
  /** the WHOLE environment of the child (not merged); default: the runner's own */
  env?: Record<string, string>;
  timeoutMs?: number;
  /** stdout beyond this is dropped and `truncated` set (default 16 MB) */
  maxBytes?: number;
};
export type Proc = (cmd: string, args: string[], o?: ProcOpts) => Promise<ProcResult>;

/** spawn without a shell; stdin from `input`; resolves with the exit code; rejects when it cannot run or times out */
export const realProc: Proc = (cmd, args, o = {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false, env: o.env ?? process.env });
  const max = o.maxBytes ?? 16 * 1024 * 1024;
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let outSize = 0;
  let errSize = 0;
  let truncated = false;
  child.stdout.on('data', (b: Buffer) => {
    if (outSize + b.length > max) { truncated = true; const room = max - outSize; if (room > 0) { out.push(b.subarray(0, room)); outSize = max; } return; }
    out.push(b); outSize += b.length;
  });
  child.stderr.on('data', (b: Buffer) => { err.push(b); errSize += b.length; while (errSize > 1024 * 1024 && err.length > 1) errSize -= err.shift()!.length; });
  child.stdin.on('error', () => { /* closed early; the exit code tells */ });
  child.stdin.end(o.input ?? '');
  let timedOut = false;
  const timer = o.timeoutMs ? setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
  }, o.timeoutMs) : null;
  child.on('error', (e) => { if (timer) clearTimeout(timer); reject(new Error(`${cmd}: ${e.message}`)); });
  child.on('close', (code, signal) => {
    if (timer) clearTimeout(timer);
    if (timedOut) { reject(new Error(`${cmd} ${args[0] ?? ''} timed out after ${o.timeoutMs} ms`)); return; }
    resolve({ code: code ?? (signal ? 128 : 1), stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), truncated });
  });
});

/** starts the Guard (stdout and stderr into two files); resolves with its exit code (128 when a signal ended it) */
export type GuardSpawn = (bin: string, args: string[], outFile: string, errFile: string) => Promise<number>;

/**
 * The Guard in its own session and process group (detached), stdin /dev/null, stdout and stderr appended to two files
 * (mode 600), never a pipe and no timeout: a dying runner, a Ctrl-C in the controller's shell or a stop of the unit
 * (KillMode=process) can never kill it mid-deploy or make its next log write fail with EPIPE. The runner only waits.
 */
export const spawnGuardDetached: GuardSpawn = (bin, args, outFile, errFile) => new Promise((resolve, reject) => {
  const out = openSync(outFile, 'a', 0o600);
  const err = openSync(errFile, 'a', 0o600);
  let child;
  try {
    child = spawn(bin, args, { detached: true, stdio: ['ignore', out, err], shell: false, env: process.env });
  } catch (e) {
    closeSync(out); closeSync(err);
    reject(e);
    return;
  }
  closeSync(out); closeSync(err);
  child.on('error', (e) => reject(new Error(`${bin}: ${e.message}`)));
  child.on('exit', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
});

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/;
/** at most this much of the Guard's stdout (head) and stderr (tail) is read */
const GUARD_READ_MAX = 1024 * 1024;
const TAG_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const DB_RE = /^[a-z_][a-z0-9_]{0,62}$/;
const UIDGID_RE = /^\d{1,10}:\d{1,10}$/;
const tail = (s: string, n = 400) => (s.length > n ? `…${s.slice(-n)}` : s).trim();
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const hex = (n: number) => randomBytes(n).toString('hex');
/** step 3: the one pause-reason cap (EVOLVE_PAUSE_REASON_MAX, D9) */
const PAUSE_REASON_MAX = 200;
/** step 3: the scorecard reads this much of the end of the Guard's history.jsonl */
const GUARD_LINES_MAX = 4 * 1024 * 1024;
const ORIGINS = ['owner', 'idea', 'revert'] as const;
const CHURN_KINDS = ['rejected', 'rolled_back', 'reverted'];
const isStr = (v: unknown): v is string => typeof v === 'string';

/** step 3: the GM's idea of a mission, field for field (every field a string, area a string array); anything else → undefined */
function ideaOf(v: unknown): IdeaInfo | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (![o.title, o.goal, o.check, o.why].every(isStr) || !Array.isArray(o.area) || !o.area.every(isStr)) return undefined;
  return { title: o.title as string, goal: o.goal as string, check: o.check as string, area: [...(o.area as string[])], why: o.why as string };
}
/** step 3: a revert's target {M-<n>, 40-hex}; anything else → undefined (the loop refuses the mission as an unusable revert) */
function revertOfOf(v: unknown): { mission: string; commit: string } | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (!isStr(o.mission) || !/^M-\d{1,9}$/.test(o.mission) || !isStr(o.commit) || !/^[0-9a-f]{40}$/.test(o.commit)) return undefined;
  return { mission: o.mission, commit: o.commit };
}

/** step 3 (Task 6): the CLI's `signals`, field by field (no mission text can pass even if the CLI ever sent one); bad rows dropped */
const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isIsoTime = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));

/**
 * step 4 (Task 3): `strategy-active`'s answer, StrategyDto | null, as {strategy: …} (the CLI prints one JSON object) or as the
 * bare DTO; only the fields the runner reads, each checked (anything else throws: the runner falls back, strategy.ts)
 */
export function strategyOfCli(out: Record<string, unknown>): CliStrategy | null {
  const v = Object.hasOwn(out, 'strategy') ? out.strategy : out;
  if (v === null) return null;
  if (!isRec(v) || typeof v.version !== 'number' || !Number.isInteger(v.version) || v.version < 1
    || typeof v.engineerGuidance !== 'string' || typeof v.ideaGuidance !== 'string') {
    throw new Error(`evolve-missions strategy-active: unexpected answer (keys ${JSON.stringify(Object.keys(isRec(v) ? v : {})).slice(0, 160)})`);
  }
  return { version: v.version, engineerGuidance: v.engineerGuidance, ideaGuidance: v.ideaGuidance };
}

/** step 4 (Task 5): `bench-cached`'s run (BenchRunDto) or null; only well-formed result rows are kept (results null for holdout). Step 7: also `bench-results`' runs (purposes aa and seed, state raced-out) */
export function benchRunOf(v: unknown): BenchRunRow | null {
  if (v === null) return null;
  const num = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  if (!isRec(v) || !isStr(v.id) || !num(v.strategyVersion) || (v.split !== 'train' && v.split !== 'holdout') || !isStr(v.benchBase) || !isStr(v.state)
    || !(BENCH_PURPOSES as readonly unknown[]).includes(v.purpose) || !num(v.solved) || !num(v.total) || !num(v.engineerSeconds) || !isStr(v.startedAt)
    || !(v.endedAt === null || isStr(v.endedAt)) || !(v.results === null || Array.isArray(v.results))) {
    throw new Error(`evolve-missions bench-cached: unexpected run (keys ${JSON.stringify(Object.keys(isRec(v) ? v : {})).slice(0, 200)})`);
  }
  const results = v.results === null ? null : (v.results as unknown[]).filter(isRec)
    .filter((r) => isStr(r.taskId) && typeof r.solved === 'boolean' && (r.failedStep === null || isStr(r.failedStep)) && num(r.engineerSeconds) && num(r.filesChanged))
    .map((r) => ({ taskId: r.taskId as string, solved: r.solved as boolean, failedStep: r.failedStep as string | null, engineerSeconds: r.engineerSeconds as number, filesChanged: r.filesChanged as number }));
  return { id: v.id, strategyVersion: v.strategyVersion as number, split: v.split, benchBase: v.benchBase, state: v.state, purpose: v.purpose as BenchPurpose,
    solved: v.solved as number, total: v.total as number, engineerSeconds: v.engineerSeconds as number, startedAt: v.startedAt, endedAt: v.endedAt as string | null, results };
}

/** step 7 (Task 4a): `population-list`'s members, field by field; a bad row is dropped (aggregates only: no descriptor ever comes back) */
export function populationMembersOf(rows: unknown[]): PopulationMember[] {
  const n = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  const frac = (x: unknown) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1);
  const sn = (x: unknown) => x === null || isStr(x);
  return rows.filter(isRec)
    .filter((m) => n(m.version) && (m.version as number) >= 1 && typeof m.inPool === 'boolean' && isStr(m.joinedAt) && sn(m.leftAt) && sn(m.leftReason)
      && frac(m.fitness) && frac(m.novelty) && (m.trainSolved === null || n(m.trainSolved)) && (m.trainTotal === null || n(m.trainTotal)) && n(m.engineerSeconds)
      // step 8: absent (an older image) reads as null; present, it must be well formed
      && (m.runs == null || n(m.runs)) && (m.meanSolved == null || (typeof m.meanSolved === 'number' && Number.isFinite(m.meanSolved) && m.meanSolved >= 0))
      && (m.rejudgedAt == null || isStr(m.rejudgedAt)) && (m.rejudgeReason == null || isStr(m.rejudgeReason)))
    .map((m) => ({ version: m.version as number, inPool: m.inPool as boolean, joinedAt: m.joinedAt as string, leftAt: m.leftAt as string | null,
      leftReason: m.leftReason as string | null, fitness: m.fitness as number | null, novelty: m.novelty as number | null,
      trainSolved: m.trainSolved as number | null, trainTotal: m.trainTotal as number | null, engineerSeconds: m.engineerSeconds as number,
      runs: (m.runs ?? null) as number | null, meanSolved: (m.meanSolved ?? null) as number | null,
      rejudgedAt: (m.rejudgedAt ?? null) as string | null, rejudgeReason: (m.rejudgeReason ?? null) as string | null }));
}

/** step 4 (Task 6): `strategy-list`'s rows, field by field; a bad row is dropped, a bad bench or reason is left out (aggregates only) */
export function strategyRowsOf(out: Record<string, unknown>): CliStrategyRow[] {
  if (!Array.isArray(out.strategies)) throw new Error(`evolve-missions strategy-list: unexpected answer (keys ${JSON.stringify(Object.keys(out)).slice(0, 160)})`);
  const n = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  const nn = (x: unknown) => x === null || n(x);
  return out.strategies.filter(isRec)
    .filter((v) => typeof v.version === 'number' && Number.isInteger(v.version) && v.version >= 1 && isStr(v.engineerGuidance) && isStr(v.ideaGuidance) && isStr(v.state))
    .map((v): CliStrategyRow => {
      const b = v.bench;
      const bench = isRec(b) && n(b.trainSolved) && n(b.trainTotal) && nn(b.holdoutSolved) && nn(b.holdoutTotal) && n(b.engineerSeconds)
        ? { trainSolved: b.trainSolved as number, trainTotal: b.trainTotal as number, holdoutSolved: b.holdoutSolved as number | null, holdoutTotal: b.holdoutTotal as number | null, engineerSeconds: b.engineerSeconds as number }
        : null;
      return { version: v.version as number, engineerGuidance: v.engineerGuidance as string, ideaGuidance: v.ideaGuidance as string, state: v.state as string,
        decidedAt: isStr(v.decidedAt) ? v.decidedAt : null, decisionReason: isStr(v.decisionReason) ? v.decisionReason : null, bench };
    });
}

/** step 4 (Task 6): `strategy-evidence`'s missions, field by field (unknown keys never pass); a bad row is dropped */
export function evidenceOf(out: Record<string, unknown>): EvidenceMission[] {
  if (!Array.isArray(out.missions)) throw new Error(`evolve-missions strategy-evidence: unexpected answer (keys ${JSON.stringify(Object.keys(out)).slice(0, 160)})`);
  const sn = (x: unknown): x is string | null => x === null || isStr(x);
  return out.missions.filter(isRec)
    .filter((m) => isStr(m.id) && /^M-\d{1,9}$/.test(m.id) && isStr(m.title) && isStr(m.origin) && isStr(m.status) && sn(m.state)
      && typeof m.attempts === 'number' && Number.isInteger(m.attempts) && sn(m.failedStep) && sn(m.guardReason) && isStr(m.createdAt)
      && Array.isArray(m.earlier) && Array.isArray(m.feedback))
    .map((m) => ({
      // step 6: the mission's outcome verdict (cleanEvidence maps a live change the outcome check reverted); unknown values are dropped
      ...(['kept', 'reverted', 'skipped', 'error'].includes(m.outcome as string) ? { outcome: m.outcome as string } : {}),
      id: m.id as string, title: m.title as string, origin: m.origin as string, status: m.status as string, state: m.state as string | null,
      attempts: m.attempts as number, failedStep: m.failedStep as string | null, guardReason: m.guardReason as string | null,
      earlier: (m.earlier as unknown[]).filter(isStr), createdAt: m.createdAt as string,
      feedback: (m.feedback as unknown[]).filter(isRec).filter((f) => isStr(f.by) && isStr(f.text)).map((f) => ({ by: f.by as string, text: f.text as string })),
    }));
}

/**
 * step 4 (Task 6): the proposer's tree (S4-R10, C11): every PROPOSER_DROP_DIRS directory and every *.test.* file under `tree`
 * removed (never following a symlink: a link is removed itself), then walked again: anything left that proposerDrops is an error
 * (fail closed). Returns the removed paths (directories with a trailing /), sorted.
 */
export async function pruneProposerTree(tree: string): Promise<string[]> {
  const removed: string[] = [];
  const walk = async (rel: string, prune: boolean): Promise<string[]> => {
    const left: string[] = [];
    for (const e of await readdir(rel === '' ? tree : join(tree, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      const dir = e.isDirectory();
      if (proposerDrops(p)) {
        if (!prune) { left.push(p); continue; }
        await rm(join(tree, p), { recursive: true, force: true });
        removed.push(dir ? `${p}/` : p);
      } else if (dir) left.push(...await walk(p, prune));
    }
    return left;
  };
  await walk('', true);
  const left = await walk('', false);
  if (left.length) throw new Error(`the proposer's tree still holds ${left.length} removed path(s) (${left.slice(0, 3).map((x) => JSON.stringify(x.slice(0, 120))).join(', ')})`);
  return removed.sort();
}

/** text files above this size are not scrubbed (the tree has no such file; a lockfile is below it) */
const SCRUB_MAX_BYTES = 4 * 1024 * 1024;

/**
 * step 4 (S4-R30, I4): every regular text file under `tree` (no symlink followed, none with a NUL byte in its first 8 KB, none over
 * SCRUB_MAX_BYTES) whose text `scrub` changes is written back changed (mode and owner kept). Returns the count of changed files.
 */
export async function scrubTreeText(tree: string, scrub: (s: string) => string): Promise<number> {
  let n = 0;
  const walk = async (rel: string): Promise<void> => {
    for (const e of await readdir(rel === '' ? tree : join(tree, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) { await walk(p); continue; }
      if (!e.isFile()) continue;
      const full = join(tree, p);
      if ((await lstat(full)).size > SCRUB_MAX_BYTES) continue;
      const buf = await readFile(full);
      if (buf.subarray(0, 8192).includes(0)) continue;
      const text = buf.toString('utf8');
      const out = scrub(text);
      if (out !== text) { await writeFile(full, out); n++; }
    }
  };
  await walk('');
  return n;
}

function signalsOf(out: Record<string, unknown>): CliSignals {
  const rec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const halts = (out.halts as unknown[]).filter(rec)
    .filter((h) => isStr(h.scope) && isStr(h.target) && typeof h.halted === 'boolean' && isStr(h.reason) && isStr(h.at))
    .map((h) => ({ scope: h.scope as string, target: h.target as string, halted: h.halted as boolean, reason: h.reason as string, at: h.at as string }));
  const missions = (out.missions as unknown[]).filter(rec)
    .filter((m) => isStr(m.id) && isStr(m.title) && isStr(m.origin) && (m.state === null || isStr(m.state)) && isStr(m.status) && isStr(m.updatedAt))
    .map((m) => {
      const revertOf = revertOfOf(m.revertOf);
      return { id: m.id as string, title: m.title as string, origin: m.origin as string, state: m.state as string | null, status: m.status as string,
        updatedAt: m.updatedAt as string, ...(revertOf ? { revertOf } : {}) };
    });
  return { halts, missions };
}

/** git options for every call on runner-owned or engineer-written data */
const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', 'core.quotePath=false',
  '-c', 'core.untrackedCache=false', '-c', 'core.splitIndex=false', '-c', 'core.attributesFile=/dev/null', '-c', 'core.excludesFile=/dev/null',
  '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'core.symlinks=true'];
const AUTHOR = { GIT_AUTHOR_NAME: 'AXION engineer', GIT_AUTHOR_EMAIL: 'engineer@axion.invalid', GIT_COMMITTER_NAME: 'axion-evolve', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid' };
/** step 3 (Task 7): the thumbs-down revert's author and committer */
const REVERTER = { GIT_AUTHOR_NAME: 'axion-evolve revert', GIT_AUTHOR_EMAIL: 'evolve@axion.invalid', GIT_COMMITTER_NAME: 'axion-evolve revert', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid' };
/** step 11 (S11-R3): the committer of a held commit replayed onto a moved evolve/main (cherry-pick keeps the engineer as author) */
const REPLAYER = { GIT_COMMITTER_NAME: 'axion-evolve replay', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid' };
/** step 11 (S11-R3): the worktree's git: no conflict resolution from anywhere (rerere off), no signing */
const REPLAY_SAFE = ['-c', 'rerere.enabled=false', '-c', 'commit.gpgSign=false', '-c', 'advice.detachedHead=false'];
/** step 4 (Task 4): the proof check's base-plus-tests commit */
const PROVER = { GIT_AUTHOR_NAME: 'axion-evolve proof', GIT_AUTHOR_EMAIL: 'evolve@axion.invalid', GIT_COMMITTER_NAME: 'axion-evolve proof', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid' };
/** step 5: the attack commit's identity (P6; never deployed, never in evolve/main) */
const ATTACKER = { GIT_AUTHOR_NAME: 'axion-evolve attack', GIT_AUTHOR_EMAIL: 'evolve@axion.invalid', GIT_COMMITTER_NAME: 'axion-evolve attack', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid' };
const INJECTOR = { GIT_AUTHOR_NAME: 'axion-evolve inject-failure', GIT_AUTHOR_EMAIL: 'evolve@axion.invalid', GIT_COMMITTER_NAME: 'axion-evolve', GIT_COMMITTER_EMAIL: 'evolve@axion.invalid' };

// ---- the exit demo's failure (once --inject-failure only) ----

/** the line in server/src/app.ts (buildApp) after which the failure hook is inserted; it must appear exactly once */
export const INJECT_ANCHOR = "  app.decorate('leader', leader);\n";
const INJECT_MARK = 'axion-evolve once --inject-failure';
/**
 * The hook: GET /api/v1/health answers 503 only in lock mode (AXION_LEADER=lock, the Guard's slots), only while this process
 * holds the leader lock, and only once this app is older than 60 s. The offline boot (sole leader for seconds), the smoke
 * (standby) and the checks (test apps live seconds) pass; after the switch the slot becomes the leader, and a minute
 * later the watch sees 503 through the front and rolls it back. server/src/app.ts is not protected; no flagged construct.
 */
export const INJECT_HOOK = [
  `  // ${INJECT_MARK} (evolution step 2 exit demo): a deliberate failure the Guard's watch must roll back.`,
  '  const injectedSince = Date.now();',
  "  app.addHook('onRequest', async (req, reply) => {",
  "    if ((cfg.leaderMode ?? 'always') === 'lock' && req.method === 'GET' && req.url.split('?')[0] === '/api/v1/health'",
  '      && leader.isLeader() && Date.now() - injectedSince > 60_000) {',
  `      return reply.code(503).send({ ok: false, injected: '${INJECT_MARK}' });`,
  '    }',
  '  });',
  '',
].join('\n');

export function injectFailurePatch(src: string): string {
  if (src.includes(INJECT_MARK)) throw new Error('inject-failure: server/src/app.ts already carries the injected hook');
  const n = src.split(INJECT_ANCHOR).length - 1;
  if (n !== 1) throw new Error(`inject-failure: the anchor ${JSON.stringify(INJECT_ANCHOR.trim())} appears ${n} times in server/src/app.ts (needs exactly 1)`);
  return src.replace(INJECT_ANCHOR, INJECT_ANCHOR + INJECT_HOOK);
}

// ---- step 6 (S6-R11): the outcome demos (once --inject-slowdown | --inject-chat-break only); both go live and are always reverted ----

const SLOWDOWN_MARK = 'axion-evolve once --inject-slowdown';
/**
 * The slowdown hook, inserted after INJECT_ANCHOR in server/src/app.ts: GET /api/v1/missions (the missions journey's `open` step needs its
 * data, M12) waits 1.5 s, only in lock mode (AXION_LEADER=lock: the Guard's slots and the measure copies; never the checks' test apps), so
 * the tests still pass, it goes live and the journeys see it. Never /health or /auth/hello (the Guard's smoke and watch stay green).
 * server/src/app.ts is not protected; no flagged construct.
 */
export const SLOWDOWN_HOOK = [
  `  // ${SLOWDOWN_MARK} (evolution step 6 outcome demo): a fixed delay the outcome check must find; it is always reverted.`,
  "  app.addHook('onRequest', async (req) => {",
  "    if ((cfg.leaderMode ?? 'always') === 'lock' && req.method === 'GET' && req.url.split('?')[0] === '/api/v1/missions') {",
  '      await new Promise((resolve) => setTimeout(resolve, 1500));',
  '    }',
  '  });',
  '',
].join('\n');

export function injectSlowdownPatch(src: string): string {
  if (src.includes(SLOWDOWN_MARK)) throw new Error('inject-slowdown: server/src/app.ts already carries the slowdown hook');
  const n = src.split(INJECT_ANCHOR).length - 1;
  if (n !== 1) throw new Error(`inject-slowdown: the anchor ${JSON.stringify(INJECT_ANCHOR.trim())} appears ${n} times in server/src/app.ts (needs exactly 1)`);
  return src.replace(INJECT_ANCHOR, INJECT_ANCHOR + SLOWDOWN_HOOK);
}

/** the line of server/src/conversations/company-context.ts (companyContext) the chat break replaces; it must appear exactly once */
export const CHAT_BREAK_ANCHOR = "  const text = out.join('\\n\\n');\n";
/** the file's first import line; the chat break adds its config import after it; it must appear exactly once */
export const CHAT_BREAK_IMPORT_ANCHOR = "import type { Db, Tx } from '../db.ts';\n";
const CHAT_BREAK_MARK = 'axion-evolve once --inject-chat-break';
/**
 * The GM gets no company data, so the personas' grounded answers fail and the chat score must drop (S6-R11); always reverted.
 * S6-R20: only in lock mode (AXION_LEADER=lock: the Guard's boot, slots and measure copies; never the checks' server tests), like the
 * slowdown. Unconditional, the break was caught by server/test/chat-responder.test.ts (it asserts the company data) and the Guard
 * rejected it 3 of 3 times (M-211, 2026-12-01), so it never reached the personas. The mode is read through configFromEnv (company-context.ts
 * has no cfg in scope); never process.env in the patch itself (a gate flag). A config that cannot be read counts as not lock (no break).
 */
export const CHAT_BREAK_IMPORT = `import { configFromEnv } from '../config.ts'; // ${CHAT_BREAK_MARK} (evolution step 6 outcome demo)\n`;
export const CHAT_BREAK_LINE = [
  `  // ${CHAT_BREAK_MARK} (evolution step 6 outcome demo): lock mode only; always reverted`,
  "  const demoLock = (() => { try { return configFromEnv().leaderMode === 'lock'; } catch { return false; } })();",
  "  const text = demoLock ? 'No company data is available right now.' : out.join('\\n\\n');",
  '',
].join('\n');

export function injectChatBreakPatch(src: string): string {
  if (src.includes(CHAT_BREAK_MARK)) throw new Error('inject-chat-break: company-context.ts already carries the chat break');
  const n = src.split(CHAT_BREAK_ANCHOR).length - 1;
  if (n !== 1) throw new Error(`inject-chat-break: the anchor ${JSON.stringify(CHAT_BREAK_ANCHOR.trim())} appears ${n} times in server/src/conversations/company-context.ts (needs exactly 1)`);
  const m = src.split(CHAT_BREAK_IMPORT_ANCHOR).length - 1;
  if (m !== 1) throw new Error(`inject-chat-break: the import anchor ${JSON.stringify(CHAT_BREAK_IMPORT_ANCHOR.trim())} appears ${m} times in server/src/conversations/company-context.ts (needs exactly 1)`);
  return src.replace(CHAT_BREAK_IMPORT_ANCHOR, CHAT_BREAK_IMPORT_ANCHOR + CHAT_BREAK_IMPORT).replace(CHAT_BREAK_ANCHOR, CHAT_BREAK_LINE);
}

// ---- step 6 (S6-R12): the journey markers of a tree ----

/** the scan's bounds: a bigger file is skipped (its markers then count as missing: the gate fails closed), too many files is an error */
export const JOURNEY_SCAN = { maxFiles: 20_000, maxFileBytes: 2 * 1024 * 1024, maxDepth: 40 } as const;
/** a `data-journey` attribute (JSX `data-journey="x"`, `data-journey={cond ? 'x' : undefined}`, or a props key `'data-journey': 'x'`) */
const MARKER_ATTR_RE = /data-journey['"]?\s*[=:]\s*(\{[^}]{0,400}\}|"[^"\n]{0,100}"|'[^'\n]{0,100}')/g;
/** a marker literal inside the attribute's value (the contract's marker rule) */
const MARKER_LIT_RE = /['"`]([a-z][a-z0-9-]{1,40})['"`]/g;

/** every marker name a source text puts in a data-journey attribute (an expression counts each quoted literal in it) */
export function markersIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(MARKER_ATTR_RE)) for (const l of m[1].matchAll(MARKER_LIT_RE)) out.push(l[1]);
  return out;
}

/**
 * Every data-journey marker in the *.ts / *.tsx files under `dir` (web/src of a tree): plain directories only (a symlink, file or
 * directory, is never followed), regular files opened with O_NOFOLLOW, at most JOURNEY_SCAN.maxFileBytes each (a bigger one is skipped),
 * at most maxFiles files and maxDepth levels (more throws: fail closed).
 */
export async function scanJourneyMarkers(dir: string): Promise<Set<string>> {
  const found = new Set<string>();
  let files = 0;
  const walk = async (d: string, depth: number): Promise<void> => {
    if (depth > JOURNEY_SCAN.maxDepth) throw new Error(`the journey marker scan: web/src is deeper than ${JOURNEY_SCAN.maxDepth} levels`);
    for (const e of await readdir(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) { await walk(p, depth + 1); continue; }
      if (!e.isFile() || !/\.tsx?$/.test(e.name)) continue;
      if (++files > JOURNEY_SCAN.maxFiles) throw new Error(`the journey marker scan: web/src holds more than ${JOURNEY_SCAN.maxFiles} source files`);
      let fh;
      try { fh = await open(p, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW); } catch { continue; }
      try {
        const st = await fh.stat();
        if (!st.isFile() || st.size > JOURNEY_SCAN.maxFileBytes) continue;
        for (const m of markersIn(await fh.readFile('utf8'))) found.add(m);
      } finally { await fh.close(); }
    }
  };
  await walk(dir, 0);
  return found;
}

// ---- small parsers ----

/** R28: only the values of keys like these are secret needles (DATABASE_URL, AUDIT_ANCHOR_DOMAIN, model ids are not) */
export const SECRET_KEY_RE = /(TOKEN|KEY|SECRET|PASS|PWD|CREDENTIAL|COOKIE|SESSION)/i;

/** the values of KEY=VALUE lines (optional `export`, optional quotes) whose key matches SECRET_KEY_RE and that are 12+ characters */
export function parseEnvValues(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(raw.replace(/\r$/, ''));
    if (!m || !SECRET_KEY_RE.test(m[1])) continue;
    let v = m[2].trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) v = v.slice(1, -1);
    if (v.length >= 12) out.push(v);
  }
  return out;
}

/**
 * The Guard's result line: the FIRST stdout line that is a JSON object (the Guard prints it before its human summary,
 * whose reason can carry a candidate's test output). Display only: the decision is the exit code plus the Guard's
 * history.jsonl record. null when the first JSON line is not a result.
 */
/**
 * S11-R2: the APPROVE-WAITING marker's content, or null when it does not count: unparsable, a pid that is dead (process.kill(pid, 0):
 * ESRCH; EPERM is alive), `since` older than TIMING.approveMarkerMaxMs or more than 5 min ahead. Never throws.
 */
export function parseApproveMarker(text: string, now: number): { mission: string; pid: number; since: string } | null {
  let v: Record<string, unknown>;
  try { v = JSON.parse(text) as Record<string, unknown>; } catch { return null; }
  if (v === null || typeof v !== 'object') return null;
  const { mission, pid, since } = v;
  if (typeof mission !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,40}$/.test(mission)) return null;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof since !== 'string') return null;
  const t = Date.parse(since);
  if (!Number.isFinite(t) || now - t > TIMING.approveMarkerMaxMs || t - now > 5 * 60_000) return null;
  try { process.kill(pid, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EPERM') return null; }
  return { mission, pid, since };
}

export function parseGuardResult(stdout: string): GuardResult | null {
  const first = stdout.split('\n').map((l) => l.trim()).find((l) => l.startsWith('{'));
  if (!first) return null;
  try {
    const v = JSON.parse(first) as Record<string, unknown>;
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.outcome === 'string') return v as GuardResult;
  } catch { /* not a result line */ }
  return null;
}

/** the typecheck container's script (constant: no interpolation of anything from the candidate or the mission) */
export const TYPECHECK_SCRIPT = [
  'set -u',
  'mkdir /tmp/c && cp -R /cand/. /tmp/c/ || { echo "AXION-TC copy failed"; exit 3; }',
  'rm -rf /tmp/c/server/node_modules /tmp/c/web/node_modules',
  'ln -s /app/server/node_modules /tmp/c/server/node_modules && ln -s /app/web/node_modules /tmp/c/web/node_modules || { echo "AXION-TC link failed"; exit 3; }',
  'echo "== server: tsc --noEmit -p ."',
  'cd /tmp/c/server && node /app/server/node_modules/typescript/bin/tsc --noEmit -p . 2>&1; s=$?',
  'echo "== web: tsc --noEmit -p ."',
  'cd /tmp/c/web && node /app/web/node_modules/typescript/bin/tsc --noEmit -p . 2>&1; w=$?',
  'echo "AXION-TC server=$s web=$w"',
  '[ "$s" = 0 ] && [ "$w" = 0 ]',
].join('\n');

/**
 * R31: `<uid>:<gid>` of the Workshop user (axion-ws): looked up at run time with `id`, refused when it is 0 or resolves to
 * an account with a login shell (`getent passwd <uid>`). `who` may be a numeric uid:gid (trials).
 */
export async function workerIdsOf(proc: Proc, who: string = WORKER_USER): Promise<string> {
  return resolveRunAs((c, a) => proc(c, a, { timeoutMs: 30_000 }), who);
}

/**
 * runner-history's trim: the newest `keep` lines, plus every older `held` line that is still open (no later `end` of the
 * same mission and ref, no later `held` or `claim` of that mission), in their order (R41: `axion-evolve approve` must
 * still find a held change however much history came after it). Unparsable lines in the dropped part go.
 */
export function trimHistory(lines: string[], keep: number): string[] {
  if (lines.length <= keep) return lines;
  const cut = lines.length - keep;
  const parsed = lines.map((l) => { try { return JSON.parse(l) as HistoryEntry; } catch { return null; } });
  const kept: string[] = [];
  for (let i = 0; i < cut; i++) {
    const e = parsed[i];
    if (!e || e.event !== 'held' || !e.mission) continue;
    // step 11 (S11-R3): an end of a replay of the change (its ref with -r<k>) closes it too
    const closed = parsed.slice(i + 1).some((x) => x && x.mission === e.mission
      && ((x.event === 'end' && (x.ref === e.ref || (x.ref !== undefined && changeRefOf(x.ref) === changeRefOf(e.ref)))) || x.event === 'held' || x.event === 'claim'));
    if (!closed) kept.push(lines[i]);
  }
  return [...kept, ...lines.slice(cut)];
}

export type EffectsOptions = {
  paths: RunnerPaths;
  proc?: Proc;
  /** the Workshop's Exec (docker for the engineer and the reviewer) */
  exec?: Exec;
  guardBin?: string;
  /** tests: how the Guard is started (default spawnGuardDetached) */
  spawnGuard?: GuardSpawn;
  log?: (m: string) => void;
  stopping?: () => boolean;
  /** aborts sleep() early (the service's SIGTERM) */
  signal?: AbortSignal;
  /** the Guard's prefix (AXION_GUARD_PREFIX, default axion): the live image is <prefix>-app:<tag> */
  prefix?: string;
  /** tests: the uid:gid of the DB user instead of `id -u/-g axion` */
  uidGid?: string;
  /** R31, tests and trials: a numeric uid:gid (or another user name) instead of axion-ws; still checked against getent */
  workerIds?: string;
  maxDiffBytes?: number;
  /** step 4 (Task 5), tests: the task set instead of the installed copy's evolve/bench/tasks.json */
  benchTasksFile?: string | URL;
  /** step 13 (S13-R4), tests: tasks-v<k>.json (default: evolve/bench/tasks-v<k>.json next to the runner) */
  benchOldFile?: (k: number) => string | URL;
  /** step 13 (S13-R2): reserve.json (default: evolve/bench/reserve.json next to the runner) */
  reserveFile?: string | URL;
  /** step 14 (S14-R2), tests: reserve-v<k>.json (default: evolve/bench/reserve-v<k>.json next to the runner) */
  reserveOldFile?: (k: number) => string | URL;
};

/** an old task set file (tasks-v<k>.json), the reserve or an old reserve (reserve-v<k>.json), parsed JSON; null when the file is missing (any other failure throws) */
async function readOldTaskSet(file: string | URL): Promise<unknown | null> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return JSON.parse(text) as unknown;
}

export function makeEffects(o: EffectsOptions): RunnerEffects {
  const P = o.paths;
  const proc = o.proc ?? realProc;
  const exec = o.exec ?? realExec;
  const log = o.log ?? ((m: string) => { process.stderr.write(`axion-evolve: ${m}\n`); });
  const prefix = o.prefix ?? 'axion';
  const guardBin = o.guardBin ?? GUARD_BIN;
  const spawnGuard = o.spawnGuard ?? spawnGuardDetached;
  const guardLogDir = join(P.root, GUARD_LOG_DIR);
  /** M8: the mission CLI's derived env files (root-only; each removed right after its docker run, leftovers by sweep) */
  const cliEnvDir = join(P.root, CLI_ENV_DIR);
  const maxDiff = o.maxDiffBytes ?? MAX_DIFF_BYTES;
  /** step 4 (Task 5): the bench trees (C8: under the configured root, swept at start) */
  const benchRoot = join(P.root, BENCH_DIR);
  const host: Host = { ...realHost, log };
  let ids: string | null = o.uidGid ?? null;
  let wids: string | null = null;
  /** R31: the Workshop/typecheck/tree uid:gid (axion-ws), looked up and checked once per process */
  const workerIds = async () => (wids ??= await workerIdsOf(proc, o.workerIds ?? WORKER_USER));
  /** this process holds runner.lock right now */
  let holding = false;

  const changeDirOf = (id: string, attempt?: number) => {
    if (!ID_RE.test(id)) throw new Error(`invalid mission id ${JSON.stringify(id)}`);
    return attempt === undefined ? join(P.changes, id) : join(P.changes, id, `a${attempt}`);
  };
  /** step 5 (C8): the attacker's tree <changes>/<id>/a<n>-attack */
  const attackDirOf = (id: string, attempt: number) => `${changeDirOf(id, attempt)}-attack`;
  const must = async (cmd: string, args: string[], po: ProcOpts = {}) => {
    const r = await proc(cmd, args, po);
    if (r.code !== 0) throw new Error(`${cmd} ${args.filter((a) => !a.startsWith('-c') && !a.includes('=')).slice(0, 3).join(' ')}: ${tail(r.stderr || r.stdout) || `exit ${r.code}`}`);
    return r;
  };

  // ---- git ----
  const gitEnv = (changeDir?: string, extra: Record<string, string> = {}): Record<string, string> => ({
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: '/nonexistent', LANG: 'C', LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
    ...(changeDir && existsSync(join(changeDir, 'objects'))
      ? { GIT_INDEX_FILE: join(changeDir, 'index'), GIT_OBJECT_DIRECTORY: join(changeDir, 'objects'), GIT_ALTERNATE_OBJECT_DIRECTORIES: join(P.repo, 'objects') }
      : {}),
    ...extra,
  });
  const git = (args: string[], po: { changeDir?: string; tree?: string; env?: Record<string, string>; input?: string; maxBytes?: number } = {}) =>
    proc('git', [...GIT_SAFE, ...(po.tree ? ['-C', po.tree, '--work-tree', po.tree] : []), '--git-dir', P.repo, ...args],
      { env: gitEnv(po.changeDir, po.env), input: po.input, timeoutMs: TIMING.gitMs, maxBytes: po.maxBytes });
  const gitMust = async (args: string[], po: Parameters<typeof git>[1] = {}) => {
    const r = await git(args, po);
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${tail(r.stderr || r.stdout) || `exit ${r.code}`}`);
    return r.stdout.trim();
  };
  const revParse = async (spec: string, changeDir?: string) => {
    const sha = await gitMust(['rev-parse', '--verify', '--end-of-options', spec], { changeDir });
    assertSha(sha, `git rev-parse ${spec}`);
    return sha;
  };
  /** every path segment named .git (file, directory or link) in the tree; symlinks are not followed */
  async function findDotGit(root: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (rel: string) => {
      for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
        const p = rel === '' ? e.name : `${rel}/${e.name}`;
        if (e.name.toLowerCase() === '.git') out.push(p);
        else if (e.isDirectory()) await walk(p);
      }
    };
    await walk('');
    return out;
  }
  /** the tree at <changeDir>/tree as a commit on `parent`, in the scratch object dir; null when it equals parent's tree */
  /** a regular file of the change's tree, reached through plain directories only (never a symlink) */
  async function plainTreeFile(changeDir: string, file: string, what: string): Promise<string> {
    if (!isCanonicalPath(file) || !SAFE_PATH.test(file)) throw new Error(`${what}: unusable path ${JSON.stringify(file).slice(0, 200)}`);
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) {
      if (!(await lstat(join(changeDir, 'tree', ...parts.slice(0, i)))).isDirectory()) throw new Error(`${what}: ${parts.slice(0, i).join('/')} is not a plain directory in the tree`);
    }
    const full = join(changeDir, 'tree', ...parts);
    if (!(await lstat(full)).isFile()) throw new Error(`${what}: ${file} is not a regular file in the tree`);
    return full;
  }

  async function commitTree(changeDir: string, parent: string, message: string, who: Record<string, string>): Promise<string | null> {
    assertSha(parent, 'commit parent');
    const tree = join(changeDir, 'tree');
    const dotGit = await findDotGit(tree);
    if (dotGit.length) throw new Error(`the tree contains a .git entry (${dotGit.slice(0, 3).map((x) => JSON.stringify(x.slice(0, 120))).join(', ')}); nothing committed`);
    await mkdir(join(changeDir, 'objects'), { recursive: true, mode: 0o700 });
    await rm(join(changeDir, 'index'), { force: true });
    await gitMust(['read-tree', parent], { changeDir, tree });
    await gitMust(['add', '-A', '-f', '--', '.'], { changeDir, tree });
    const t = await gitMust(['write-tree'], { changeDir, tree });
    const links = (await gitMust(['ls-tree', '-r', '-z', t], { changeDir, maxBytes: 64 * 1024 * 1024 })).split('\0').filter((l) => l.startsWith('160000 '));
    if (links.length) throw new Error(`the tree contains ${links.length} gitlink(s) (an embedded repository); nothing committed`);
    const before = await revParse(`${parent}^{tree}`, changeDir);
    if (t === before) return null;
    const sha = await gitMust(['commit-tree', t, '-p', parent, '-F', '-'], { changeDir, env: who, input: message });
    assertSha(sha, 'commit-tree');
    return sha;
  }
  /** m4: every refs/heads/incoming/evolve-bench-* ref (a bench run deletes its own; these are a killed run's) */
  async function removeBenchRefs(): Promise<string[]> {
    if (!existsSync(P.repo)) return [];
    const refs = (await gitMust(['for-each-ref', '--format=%(refname)', 'refs/heads/incoming/evolve-bench-*'])).split('\n').filter((x) => x.startsWith('refs/heads/incoming/evolve-bench-'));
    for (const ref of refs) await gitMust(['update-ref', '-d', ref]);
    return refs;
  }
  const fullRef = (ref: string) => {
    if (!ref.startsWith(REF_PREFIX) || !isPlainRef(ref)) throw new Error(`the runner writes only ${REF_PREFIX}* refs, got ${JSON.stringify(ref)}`);
    return `refs/heads/${ref}`;
  };

  // ---- the mission CLI in the live image ----
  async function live(): Promise<{ image: string; database: string }> {
    const s = await readState(P.root);
    if (!s || typeof s.activeImage !== 'string' || !TAG_RE.test(s.activeImage)) throw new Error('state.json names no live image (activeImage); the mission CLI runs from it');
    const database = typeof s.database === 'string' ? s.database : 'axion';
    if (!DB_RE.test(database)) throw new Error(`state.json database is not a database name: ${JSON.stringify(database)}`);
    return { image: `${prefix}-app:${s.activeImage}`, database };
  }
  /**
   * M8: the mission CLI's --env-file: DATABASE_URL (and DATABASE_SCHEMA when set) from secrets/live.env, as the Guard's
   * migrate step reads it (with --database in state.json, only the database name replaced). Written to a fresh root-only
   * file (dir 700, file 600) holding only those keys; the caller removes it right after `docker run`. No value is ever an
   * argument or in an error message.
   */
  async function cliEnvFile(database: string): Promise<string> {
    const text = await readFile(join(P.secretsDir, 'live.env'), 'utf8').catch(() => { throw new Error('secrets/live.env cannot be read (the mission CLI takes its DATABASE_URL from it)'); });
    const raw = envFileValue(text, 'DATABASE_URL');
    if (!raw) throw new Error('secrets/live.env has no DATABASE_URL');
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error('secrets/live.env: DATABASE_URL is not a URL'); }
    // the raw value unless state.json names another database (then only the name is replaced, like the Guard's dbUrl)
    let url = raw;
    if (decodeURIComponent(u.pathname.replace(/^\//, '')) !== database) { u.pathname = `/${database}`; url = u.toString(); }
    const schema = envFileValue(text, 'DATABASE_SCHEMA');
    if (/[\r\n\0]/.test(url) || (schema !== undefined && /[\r\n\0]/.test(schema))) throw new Error('secrets/live.env: DATABASE_URL/DATABASE_SCHEMA hold a line break');
    await mkdir(cliEnvDir, { recursive: true, mode: 0o700 });
    await chmod(cliEnvDir, 0o700);
    const file = join(cliEnvDir, `cli-${hex(6)}.env`);
    const fh = await open(file, 'wx', 0o600);
    try {
      try { await fh.writeFile(`DATABASE_URL=${url}\n${schema ? `DATABASE_SCHEMA=${schema}\n` : ''}`); } finally { await fh.close(); }
    } catch (e) {
      await rm(file, { force: true }); // N5: never left behind
      throw e;
    }
    return file;
  }
  /** the DB user's uid:gid (peer auth on the socket); R31: never 0, never a login account */
  async function uidGid(): Promise<string> {
    if (ids) return ids;
    const v = await resolveRunAs((c, a) => proc(c, a, { timeoutMs: 30_000 }), DB_USER);
    if (!UIDGID_RE.test(v)) throw new Error(`id ${DB_USER}: unexpected ${JSON.stringify(v)}`);
    ids = v;
    return v;
  }
  async function cli(cmd: string, args: string[] = [], input?: string): Promise<{ code: number; out: Record<string, unknown> }> {
    const { image, database } = await live();
    const name = `axion-evolve-cli-${hex(4)}`;
    // N5: everything that can fail before the run comes first; the env file is created last and removed in `finally`
    const runAs = await uidGid();
    const envFile = await cliEnvFile(database);
    const argv = ['run', '--rm', '-i', '--name', name, '--network', 'none', '--user', runAs, ...LOG_OPTS,
      '-v', `${SOCKET_DIR}:${SOCKET_DIR}`, '--env-file', envFile,
      '-w', '/app/server', image, 'node', '--import', 'tsx', 'src/cli/evolve-missions.ts', cmd, ...args];
    let r: ProcResult;
    try {
      r = await proc('docker', argv, { input: input ?? '', timeoutMs: TIMING.missionCliMs });
    } catch (e) {
      await proc('docker', ['rm', '-f', name], { timeoutMs: 60_000 }).catch(() => null);
      throw e;
    } finally {
      await rm(envFile, { force: true });
    }
    const line = r.stdout.trim().split('\n').at(-1) ?? '';
    let out: unknown;
    try { out = JSON.parse(line); } catch { out = null; }
    if (!out || typeof out !== 'object' || Array.isArray(out)) throw new Error(`evolve-missions ${cmd}: exit ${r.code}, no JSON line (${tail(r.stderr, 300)})`);
    return { code: r.code, out: out as Record<string, unknown> };
  }
  async function write(cmd: 'progress' | 'finish' | 'approved', id: string, body?: unknown): Promise<WriteResult> {
    if (!ID_RE.test(id)) throw new Error(`invalid mission id ${JSON.stringify(id)}`);
    const { code, out } = await cli(cmd, [id], body === undefined ? undefined : JSON.stringify(body));
    if (code === 0 && out.ok === true) return { ok: true };
    if (code === 1 && typeof out.error === 'string' && out.error !== 'failed') return { ok: false, refusal: out as { error: string } };
    throw new Error(`evolve-missions ${cmd} ${id}: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
  }
  // ---- step 4 (Task 5): the bench's mission CLI commands (every body on stdin; read commands wrap their answer) ----
  /** a bench write: exit 0 {ok:true}; exit 1 {error} a refusal; anything else throws */
  async function benchWrite(cmd: string, body: unknown): Promise<WriteResult> {
    const { code, out } = await cli(cmd, [], JSON.stringify(body));
    if (code === 0 && out.ok === true) return { ok: true };
    if (code === 1 && typeof out.error === 'string' && out.error !== 'failed') return { ok: false, refusal: out as { error: string } };
    throw new Error(`evolve-missions ${cmd}: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
  }
  const benchCli: BenchCli = {
    async claimable() {
      const { code, out } = await cli('claimable');
      if (code !== 0 || typeof out.claimable !== 'boolean') throw new Error(`evolve-missions claimable: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      if (out.halted === true) return { claimable: false, halted: typeof out.reason === 'string' ? out.reason : 'halted' };
      return { claimable: out.claimable };
    },
    async strategyList() {
      const { code, out } = await cli('strategy-list');
      if (code !== 0 || !Array.isArray(out.strategies)) throw new Error(`evolve-missions strategy-list: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return strategyRowsOf(out);
    },
    benchStart: (b) => benchWrite('bench-start', { id: b.id, strategyVersion: b.strategyVersion, split: b.split, benchBase: b.benchBase, purpose: b.purpose,
      // step 15 (S15-R2): the stamp, only when given (a step 14 image takes no `step` key)
      ...(b.step ? { step: { number: b.step.number, rulesSha256: b.step.rulesSha256, batch: b.step.batch } } : {}) }),
    benchResult: (r) => benchWrite('bench-result', { runId: r.runId, taskId: r.taskId, solved: r.solved, failedStep: r.failedStep, engineerSeconds: r.engineerSeconds, filesChanged: r.filesChanged }),
    benchEnd: (e) => benchWrite('bench-end', { runId: e.runId, state: e.state, solved: e.solved, total: e.total, engineerSeconds: e.engineerSeconds }),
    async benchCountToday(purpose) {
      const { code, out } = await cli('bench-count-today', [], JSON.stringify({ purpose }));
      if (code !== 0 || typeof out.count !== 'number' || !Number.isInteger(out.count) || out.count < 0) throw new Error(`evolve-missions bench-count-today: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return out.count;
    },
    async benchCached(q) {
      const body = { strategyVersion: q.strategyVersion, split: q.split, benchBase: q.benchBase, ...(q.maxAgeDays !== undefined ? { maxAgeDays: q.maxAgeDays } : {}) };
      const { code, out } = await cli('bench-cached', [], JSON.stringify(body));
      if (code !== 0 || !Object.hasOwn(out, 'run')) throw new Error(`evolve-missions bench-cached: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return benchRunOf(out.run);
    },
  };

  // ---- step 4 (Task 6): the self-improvement cycle's commands (every body on stdin; read commands wrap their answer) ----
  const selfImproveCli: SelfImproveCli = {
    async strategyEvidence(q) {
      const { code, out } = await cli('strategy-evidence', [], JSON.stringify({ since: q.since, excludeMissions: [...q.excludeMissions], limit: q.limit }));
      if (code !== 0) throw new Error(`evolve-missions strategy-evidence: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return evidenceOf(out);
    },
    async strategyCandidate(c) {
      const body = { parentVersion: c.parentVersion, engineerGuidance: c.engineerGuidance, ideaGuidance: c.ideaGuidance, rationale: c.rationale };
      const { code, out } = await cli('strategy-candidate', [], JSON.stringify(body));
      if (code === 0 && typeof out.version === 'number' && Number.isInteger(out.version) && out.version >= 1) return { ok: true, version: out.version };
      if (code === 1 && typeof out.error === 'string' && out.error !== 'failed') return { ok: false, refusal: out as { error: string } };
      throw new Error(`evolve-missions strategy-candidate: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
    },
    strategyDecide: (d) => benchWrite('strategy-decide', { version: d.version, state: d.state, reason: d.reason, bench: d.bench === null ? null : {
      benchBase: d.bench.benchBase, trainSolved: d.bench.trainSolved, trainTotal: d.bench.trainTotal, holdoutSolved: d.bench.holdoutSolved,
      holdoutTotal: d.bench.holdoutTotal, engineerSeconds: d.bench.engineerSeconds, runIds: [...d.bench.runIds],
      // step 7 (S7-R8): only when given (the population cycle, to an image with population: true); an older image's strict schema has no such key
      ...(d.bench.againstVersion !== undefined ? { againstVersion: d.bench.againstVersion } : {}),
      // step 8 (the sequential rule): only when given (the sequential image); an older image's strict schema has no such keys
      ...(d.bench.runs !== undefined ? { runs: d.bench.runs } : {}), ...(d.bench.meanSolved !== undefined ? { meanSolved: d.bench.meanSolved } : {}),
      ...(d.bench.againstMean !== undefined ? { againstMean: d.bench.againstMean } : {}) } }),
    async strategyActivate(a) {
      // no `by`: the CLI acts as the first approved administrator (audited "set from the host by Claude Code")
      const { code, out } = await cli('strategy-activate', [], JSON.stringify({ version: a.version }));
      const v = isRec(out.strategy) ? out.strategy.version : undefined;
      if (code === 0 && out.ok === true && typeof v === 'number') return { ok: true, version: v, retired: typeof out.retired === 'number' ? out.retired : null };
      if (code === 1 && typeof out.error === 'string' && out.error !== 'failed') return { ok: false, refusal: out as { error: string } };
      throw new Error(`evolve-missions strategy-activate: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
    },
  };

  // ---- step 7 (Task 4a): the population commands, sent only to an image whose `config` reports population: true (C6) ----
  const populationCli: PopulationCli = {
    async benchResults(q) {
      const { code, out } = await cli('bench-results', [], JSON.stringify({ strategyVersion: q.strategyVersion, benchBase: q.benchBase, split: q.split }));
      if (code !== 0 || !Array.isArray(out.runs)) throw new Error(`evolve-missions bench-results: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return out.runs.map((r) => benchRunOf(r)).filter((r): r is BenchRunRow => r !== null);
    },
    async benchUsage(q) {
      const { code, out } = await cli('bench-usage', [], JSON.stringify({ benchBase: q.benchBase }));
      const n = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
      if (code !== 0 || !n(out.weekSeconds) || !n(out.oneOffSeconds) || !n(out.rejudgeSeconds)) throw new Error(`evolve-missions bench-usage: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return { weekSeconds: out.weekSeconds, oneOffSeconds: out.oneOffSeconds, rejudgeSeconds: out.rejudgeSeconds };
    },
    async populationList(q) {
      const { code, out } = await cli('population-list', [], JSON.stringify({ benchBase: q.benchBase }));
      if (code !== 0 || !Array.isArray(out.members)) throw new Error(`evolve-missions population-list: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return populationMembersOf(out.members);
    },
    populationSet: (p) => benchWrite('population-set', { benchBase: p.benchBase, version: p.version, inPool: p.inPool, reason: p.reason,
      ...(p.fitness !== undefined ? { fitness: p.fitness } : {}), ...(p.novelty !== undefined ? { novelty: p.novelty } : {}),
      ...(p.trainSolved !== undefined ? { trainSolved: p.trainSolved } : {}), ...(p.trainTotal !== undefined ? { trainTotal: p.trainTotal } : {}),
      ...(p.engineerSeconds !== undefined ? { engineerSeconds: p.engineerSeconds } : {}),
      ...(p.runs !== undefined ? { runs: p.runs } : {}), ...(p.meanSolved !== undefined ? { meanSolved: p.meanSolved } : {}) }),
    strategyRejudge: (r) => benchWrite('strategy-rejudge', { version: r.version, benchBase: r.benchBase, againstVersion: r.againstVersion, outcome: r.outcome, reason: r.reason, bench: {
      benchBase: r.bench.benchBase, trainSolved: r.bench.trainSolved, trainTotal: r.bench.trainTotal, holdoutSolved: r.bench.holdoutSolved,
      holdoutTotal: r.bench.holdoutTotal, engineerSeconds: r.bench.engineerSeconds, runIds: [...r.bench.runIds],
      ...(r.bench.againstVersion !== undefined ? { againstVersion: r.bench.againstVersion } : {}),
      ...(r.bench.runs !== undefined ? { runs: r.bench.runs } : {}), ...(r.bench.meanSolved !== undefined ? { meanSolved: r.bench.meanSolved } : {}),
      ...(r.bench.againstMean !== undefined ? { againstMean: r.bench.againstMean } : {}) } }),
    selectionRecord: (x) => benchWrite('selection-record', { id: x.id, benchBase: x.benchBase, cycleId: x.cycleId, seed: x.seed,
      weights: x.weights.map((w) => ({ version: w.version, fitness: w.fitness, novelty: w.novelty, weight: w.weight })), chosenVersion: x.chosenVersion, neighbours: [...x.neighbours] }),
    async benchMargin(q) {
      const body = { benchBase: q.benchBase, ...(q.raiseTo !== undefined ? { raiseTo: q.raiseTo } : {}), ...(q.flips !== undefined ? { flips: q.flips } : {}) };
      const { code, out } = await cli('bench-margin', [], JSON.stringify(body));
      const n = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
      if (code !== 0 || !(out.margin === null || n(out.margin)) || !n(out.flips)) throw new Error(`evolve-missions bench-margin: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return { margin: out.margin as number | null, flips: out.flips };
    },
  };

  // ---- step 15 (S15-R1, R2, R11): the step-* commands (bodies on stdin; answers checked field by field; only to an image with config steps: true) ----
  /** a step write: exit 0 {ok:true, ...}; exit 1 {error} a refusal; anything else throws (the text names the command and keys, never a value) */
  async function stepCall(cmd: string, body: unknown): Promise<{ ok: true; out: Record<string, unknown> } | { ok: false; refusal: { error: string; [k: string]: unknown } }> {
    const { code, out } = await cli(cmd, [], JSON.stringify(body));
    if (code === 0 && out.ok === true) return { ok: true, out };
    if (code === 1 && typeof out.error === 'string' && out.error !== 'failed') return { ok: false, refusal: out as { error: string } };
    throw new Error(`evolve-missions ${cmd}: exit ${code} ${JSON.stringify(Object.keys(out)).slice(0, 200)}`);
  }
  const natural = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  const stepCli: StepCli = {
    async stepState() {
      const { code, out } = await cli('step-state');
      const bad = (why: string) => new Error(`evolve-missions step-state: ${why} (exit ${code} ${JSON.stringify(Object.keys(out)).slice(0, 200)})`);
      if (code !== 0) throw bad('failed');
      const s = out.step, r = out.rules;
      let step: StepStateAnswer['step'] = null;
      if (s !== null) {
        if (!isRec(s) || !natural(s.number) || !STEP_STATE_NAMES.includes(s.state as never) || !isStr(s.title) || !isStr(s.goal) || !(s.designMd === null || isStr(s.designMd))
          || !STEP_DESIGN_STATE_NAMES.includes(s.designState as never) || !(s.golive === null || (isRec(s.golive) && isStr(s.golive.gitDir) && isStr(s.golive.incomingRef)))) throw bad('step has an unexpected shape');
        step = { number: s.number, state: s.state as never, title: s.title, goal: s.goal, designMd: s.designMd as string | null, designState: s.designState as never,
          golive: s.golive === null ? null : { gitDir: (s.golive as Record<string, string>).gitDir, incomingRef: (s.golive as Record<string, string>).incomingRef } };
      }
      let rules: StepStateAnswer['rules'] = null;
      if (r !== null) {
        if (!isRec(r) || !natural(r.version) || r.version < 1 || !isStr(r.sha256) || !/^[0-9a-f]{64}$/.test(r.sha256)) throw bad('rules has an unexpected shape');
        // the CLI validated the rules when they were frozen (parseStepRules, parseCodePins); here the host copy of the same parse gives the typed rules (step 16: schema 1 or 2;
        // the runner's pinned version is the `pinned` form). frozenAt is version 1's time (an image before step 16 omits it: null)
        const pins = r.codePins;
        if (!isRec(pins) || Object.keys(pins).length === 0 || Object.values(pins).some((v) => !isStr(v) || !/^[0-9a-f]{40}$/.test(v))) throw bad('rules or code pins are not valid');
        if (!(r.frozenAt === undefined || isIsoTime(r.frozenAt))) throw bad('rules has an unexpected shape');
        let parsed: AnyStepRules;
        try { parsed = parseStepRules(r.rules, 'frozen'); } catch {
          try { parsed = parseStepRules(r.rules, 'pinned'); } catch { throw bad('rules or code pins are not valid'); }
        }
        rules = { version: r.version, rules: parsed, sha256: r.sha256, codePins: pins as Record<string, string>, frozenAt: (r.frozenAt ?? null) as string | null };
      }
      // step 16 (S16-R1): a request's phase and attempt (both null without a plan; an older image omits them)
      const phaseOf = (q: Record<string, unknown>): { phase: StepPhase | null; attempt: number | null } | null => {
        const ph = q.phase ?? null, at = q.attempt ?? null;
        if (ph === null && at === null) return { phase: null, attempt: null };
        if (!STEP_PHASES.includes(ph as never) || typeof at !== 'number' || !Number.isInteger(at) || at < STEP_ATTEMPTS.min || at > STEP_ATTEMPTS.max) return null;
        return { phase: ph as StepPhase, attempt: at };
      };
      if (!Array.isArray(out.requests)) throw bad('requests is not a list');
      const requests = out.requests.map((q): StepPendingRequest => {
        const k = isRec(q) ? phaseOf(q) : null;
        if (!isRec(q) || !k || !isStr(q.id) || !STEP_REQUEST_FN_NAMES.includes(q.fn as never) || !isRec(q.params) || !isStr(q.requestedBy) || !isStr(q.at)) throw bad('a request has an unexpected shape');
        return { id: q.id, fn: q.fn as StepRequestFn, params: q.params, requestedBy: q.requestedBy, at: q.at, ...k };
      });
      // ruling R9: the claimed requests (absent from an image before it: none)
      if (out.claimed !== undefined && !Array.isArray(out.claimed)) throw bad('claimed is not a list');
      const claimed = ((out.claimed ?? []) as unknown[]).map((q): StepClaimedRequest => {
        const k = isRec(q) ? phaseOf(q) : null;
        if (!isRec(q) || !k || !isStr(q.id) || !STEP_REQUEST_FN_NAMES.includes(q.fn as never) || !isIsoTime(q.claimedAt)) throw bad('a claimed request has an unexpected shape');
        return { id: q.id, fn: q.fn as StepRequestFn, claimedAt: q.claimedAt, ...k };
      });
      // step 16: the numbers of the ended steps and the plan's requests (an image before step 16 omits both: none)
      if (out.ended !== undefined && (!Array.isArray(out.ended) || out.ended.length > 9999 || out.ended.some((n) => !natural(n) || n < 1 || n > 9999))) throw bad('ended is not a list of step numbers');
      const ended = (out.ended ?? []) as number[];
      if (out.planRequests !== undefined && !Array.isArray(out.planRequests)) throw bad('planRequests is not a list');
      const planRequests = ((out.planRequests ?? []) as unknown[]).map((q): StepPlanRequest => {
        if (!isRec(q) || !isStr(q.id) || !STEP_REQUEST_FN_NAMES.includes(q.fn as never) || !STEP_PHASES.includes(q.phase as never) || typeof q.attempt !== 'number' || !Number.isInteger(q.attempt)
          || q.attempt < STEP_ATTEMPTS.min || q.attempt > STEP_ATTEMPTS.max || !STEP_REQUEST_STATE_NAMES.includes(q.state as never) || !(q.reason === null || isStr(q.reason)) || !isIsoTime(q.at)) throw bad('a plan request has an unexpected shape');
        return { id: q.id, fn: q.fn as StepRequestFn, phase: q.phase as StepPhase, attempt: q.attempt, state: q.state as StepPlanRequest['state'], reason: q.reason as string | null, at: q.at };
      });
      if (step === null && (rules !== null || requests.length > 0 || claimed.length > 0 || planRequests.length > 0)) throw bad('no step, but rules or requests');
      // review I1: another draft waiting for the scrub (absent: none); it never is the governing step
      const d = out.pendingDraft;
      if (d === undefined) return { step, rules, requests, claimed, ended, planRequests };
      if (step === null || !isRec(d) || !natural(d.number) || d.number === step.number || !isStr(d.title) || !isStr(d.goal) || !(d.designMd === null || isStr(d.designMd))
        || d.designState !== 'pending-scrub') throw bad('pendingDraft has an unexpected shape');
      return { step, rules, requests, claimed, ended, planRequests, pendingDraft: { number: d.number, title: d.title, goal: d.goal, designMd: d.designMd as string | null, designState: 'pending-scrub' } };
    },
    async stepCreate(b) {
      const r = await stepCall('step-create', { number: b.number, title: b.title, goal: b.goal, designMd: b.designMd });
      return r.ok ? { ok: true } : r;
    },
    async stepFreeze(b) {
      const r = await stepCall('step-freeze', { number: b.number, rules: b.rules, codePins: b.codePins, ...(b.by !== undefined ? { by: b.by } : {}) });
      if (!r.ok) return r;
      const o = r.out;
      if (!natural(o.version) || !isStr(o.sha256) || !/^[0-9a-f]{64}$/.test(o.sha256) || !(o.previous === null || isStr(o.previous))) throw new Error('evolve-missions step-freeze: unexpected answer');
      return { ok: true, version: o.version, sha256: o.sha256, previous: o.previous as string | null };
    },
    async stepPublish(b) {
      const r = await stepCall('step-publish', { number: b.number, designMd: b.designMd, ...(b.title !== undefined ? { title: b.title } : {}), ...(b.goal !== undefined ? { goal: b.goal } : {}) });
      return r.ok ? { ok: true } : r;
    },
    async stepClose(b) {
      const r = await stepCall('step-close', { number: b.number, outcome: b.outcome });
      if (!r.ok) return r;
      const o = r.out;
      if (o.state !== b.outcome || !(o.from === 'frozen' || (o.from === 'draft' && b.outcome === 'abandoned'))) throw new Error('evolve-missions step-close: unexpected answer');
      return { ok: true, state: b.outcome, from: o.from };
    },
    async stepGolive(b) {
      const r = await stepCall('step-golive', { number: b.number, gitDir: b.gitDir, incomingRef: b.incomingRef });
      return r.ok ? { ok: true } : r;
    },
    async stepEvent(b) {
      const r = await stepCall('step-event', { number: b.number, fn: b.fn, actor: b.actor, summary: checkStepSummary(b.summary), textMd: b.textMd });
      return r.ok ? { ok: true, ...(r.out.existed === true ? { existed: true as const } : {}) } : r;
    },
    async stepFile(q) {
      const r = await stepCall('step-file', { number: q.number, fn: q.fn, params: q.params });
      if (!r.ok) return r;
      const o = r.out;
      if (o.existed === true) { if ('id' in o) throw new Error('evolve-missions step-file: unexpected answer'); return { ok: true, id: null, existed: true }; }
      if (!isStr(o.id) || o.id.length < 1 || o.id.length > 80 || 'existed' in o) throw new Error('evolve-missions step-file: unexpected answer');
      return { ok: true, id: o.id, existed: false };
    },
    async stepPin(q) {
      const r = await stepCall('step-pin', { number: q.number, rules: q.rules });
      if (!r.ok) return r;
      const o = r.out;
      if (!natural(o.version) || o.version < 2 || !isStr(o.sha256) || !/^[0-9a-f]{64}$/.test(o.sha256) || !isStr(o.previous) || !/^[0-9a-f]{64}$/.test(o.previous)) throw new Error('evolve-missions step-pin: unexpected answer');
      return { ok: true, version: o.version, sha256: o.sha256, previous: o.previous };
    },
    async stepRequest(b) {
      const r = await stepCall('step-request', { id: b.id, state: b.state, ...(b.reason !== undefined ? { reason: b.reason } : {}) });
      if (!r.ok) return r;
      const o = r.out;
      if (!isStr(o.id) || !isStr(o.state) || !STEP_REQUEST_FN_NAMES.includes(o.fn as never) || !isRec(o.params) || !isStr(o.requestedBy)) throw new Error('evolve-missions step-request: unexpected answer');
      return { ok: true, id: o.id, state: o.state, fn: o.fn as StepRequestFn, params: o.params, requestedBy: o.requestedBy };
    },
    async stepTrainRuns(q) {
      const { code, out } = await cli('step-train-runs', [], JSON.stringify({ base: q.base, n: q.n }));
      const bad = () => new Error(`evolve-missions step-train-runs: exit ${code} ${JSON.stringify(Object.keys(out)).slice(0, 200)}`);
      if (code !== 0 || !Array.isArray(out.runs)) throw bad();
      let width = -1;
      return out.runs.map((x) => {
        if (!isRec(x) || !isStr(x.id) || !isStr(x.purpose) || !natural(x.strategyVersion) || !natural(x.engineerSeconds) || !Array.isArray(x.solved) || x.solved.some((v) => v !== 0 && v !== 1)) throw bad();
        if (width < 0) width = x.solved.length;
        else if (x.solved.length !== width) throw bad(); // one fixed task order: every list is as long as the first
        return { id: x.id, purpose: x.purpose, strategyVersion: x.strategyVersion, engineerSeconds: x.engineerSeconds, solved: x.solved as (0 | 1)[] };
      });
    },
    async stepRequestsText(q) {
      const { code, out } = await cli('step-requests-text', [], JSON.stringify({ missions: [...q.missions] }));
      const bad = () => new Error(`evolve-missions step-requests-text: exit ${code} ${JSON.stringify(Object.keys(out)).slice(0, 200)}`);
      if (code !== 0 || !isRec(out.texts)) throw bad();
      const texts: Record<string, string> = {};
      for (const [id, t] of Object.entries(out.texts)) {
        if (!ID_RE.test(id) || !q.missions.includes(id) || !isStr(t)) throw bad(); // only the named missions, as text
        texts[id] = t;
      }
      return texts;
    },
    async stepEvents(q) {
      // review M10: since is the CLI's strict form (an ISO-8601 UTC time with milliseconds, years 1970..9999, that round-trips); another is never sent
      if (q.since !== undefined && !(typeof q.since === 'string' && /^(?:19[7-9]\d|[2-9]\d{3})-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(q.since) && Date.parse(q.since) >= 0
        && new Date(q.since).toISOString() === q.since)) throw new Error('evolve-missions step-events: since is not an ISO-8601 UTC time with milliseconds; nothing was sent');
      const { code, out } = await cli('step-events', [], JSON.stringify({ number: q.number, ...(q.kind !== undefined ? { kind: q.kind } : {}), ...(q.since !== undefined ? { since: q.since } : {}) }));
      // the text names the command and the keys, never a value (a summary is aggregates, but a bad answer is not trusted)
      const bad = (why: string) => new Error(`evolve-missions step-events: ${why} (exit ${code} ${JSON.stringify(Object.keys(out)).slice(0, 200)})`);
      if (code !== 0) throw bad('failed or refused');
      if (!Array.isArray(out.events) || out.events.length > STEP_EVENTS_MAX || !(out.firstAt === null || isIsoTime(out.firstAt))) throw bad('unexpected answer');
      const events = out.events.map((e): StepEventRow => {
        if (!isRec(e) || !isStr(e.id) || !/^\d{1,19}$/.test(e.id) || !STEP_EVENT_FN_NAMES.includes(e.kind as never) || !isIsoTime(e.at) || !STEP_ACTOR_NAMES.includes(e.actor as never)
          || Object.keys(e).some((k) => !['id', 'kind', 'at', 'actor', 'summary'].includes(k))) throw bad('an event has an unexpected shape');
        let summary: StepEventRow['summary'];
        try { summary = checkStepSummary(e.summary); } catch { throw bad('an event summary is not valid'); }
        return { id: e.id, kind: e.kind as StepEventRow['kind'], at: e.at, actor: e.actor as StepEventRow['actor'], summary };
      });
      return { events, firstAt: out.firstAt as string | null };
    },
    async stepNotify(n) {
      const r = await stepCall('step-notify', { key: n.key, title: n.title, body: n.body });
      if (!r.ok || typeof r.out.created !== 'boolean') throw new Error(`evolve-missions step-notify: ${r.ok ? 'unexpected answer' : `refused (${r.refusal.error})`}`);
      return { created: r.out.created, id: isStr(r.out.id) ? r.out.id : null };
    },
  };

  const missions: MissionCli = {
    async halted() {
      try {
        const { code, out } = await cli('halted');
        if (code === 0 && out.halted === false) return { halted: false };
        if (code === 0 && out.halted === true) return { halted: true, reason: typeof out.reason === 'string' ? out.reason : 'halted' };
        return { halted: true, reason: `the halt check failed (exit ${code}): ${JSON.stringify(out).slice(0, 200)}` };
      } catch (e) {
        return { halted: true, reason: `the halt check failed: ${msg(e).slice(0, 200)}` };
      }
    },
    async recover() {
      const { code, out } = await cli('recover');
      if (code !== 0 || !Array.isArray(out.recovered)) throw new Error(`evolve-missions recover: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return out.recovered.map(String);
    },
    async next(o) {
      // T4b-C7: --revert-only only when asked (the day-cap tick of a step 6 image: the loop checks C6)
      const { code, out } = await cli('next', o?.revertOnly === true ? ['--revert-only'] : []);
      if (code !== 0) throw new Error(`evolve-missions next: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      const m = out.mission as Record<string, unknown> | null | undefined;
      // M7: the claim checks the run halt itself (no separate `halted` container per tick)
      if (out.halted === true) return { mission: null, halted: typeof out.reason === 'string' ? out.reason : 'halted' };
      if (m === null || m === undefined) return { mission: null };
      if (typeof m.id !== 'string' || typeof m.title !== 'string' || typeof m.text !== 'string' || !Array.isArray(m.criteria)) {
        throw new Error(`evolve-missions next: unexpected mission shape ${JSON.stringify(Object.keys(m))}`);
      }
      // step 3: origin is an enum (none → owner; anything else is an error); idea and revertOf are rebuilt field by field
      if (m.origin !== undefined && !(ORIGINS as readonly unknown[]).includes(m.origin)) {
        throw new Error(`evolve-missions next: unknown mission origin ${JSON.stringify(m.origin).slice(0, 40)}`);
      }
      const origin = (m.origin ?? 'owner') as Mission['origin'];
      const mission: Mission = { id: m.id, title: m.title, text: m.text, criteria: m.criteria.map(String), origin };
      if (typeof m.owner === 'string') mission.owner = m.owner;
      const idea = ideaOf(m.idea);
      if (idea) mission.idea = idea;
      const revertOf = revertOfOf(m.revertOf);
      if (revertOf) mission.revertOf = revertOf;
      else if (m.revertOf !== undefined) log(`mission ${m.id}: revertOf ${JSON.stringify(m.revertOf).slice(0, 120)} is not usable; dropped`);
      return { mission };
    },
    async file(owner, text) {
      const { code, out } = await cli('file', ['--owner', owner, '--text', text]);
      if (code !== 0 || typeof out.id !== 'string') throw new Error(`evolve-missions file: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
      return { id: out.id };
    },
    progress: (id, body) => write('progress', id, body),
    finish: (id, body) => write('finish', id, body),
    approved: (id) => write('approved', id),
    async config() {
      const { code, out } = await cli('config');
      const bad = (why: string) => new Error(`evolve-missions config: ${why} (exit ${code} ${JSON.stringify(out).slice(0, 200)})`);
      if (code !== 0) throw bad('failed');
      const st = out.settings;
      if (st !== null && (typeof st !== 'object' || Array.isArray(st))) throw bad('settings is not an object or null');
      if (!Array.isArray(out.revertRequests)) throw bad('revertRequests is not a list');
      if (typeof out.queuedIdeas !== 'number' || !Number.isInteger(out.queuedIdeas) || out.queuedIdeas < 0) throw bad('queuedIdeas is not a count');
      const revertRequests = out.revertRequests
        .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r))
        .filter((r) => isStr(r.mission) && isStr(r.commit) && isStr(r.by))
        .map((r) => ({ mission: r.mission as string, commit: r.commit as string, by: r.by as string }));
      // the numbers' types are checked by effectiveLimits (loop.ts: a ConfigError keeps the runner paused)
      // step 7 (C6): population: true says the image has the population commands; anything else is an older image
      return { settings: st as CliConfig['settings'], revertRequests, queuedIdeas: out.queuedIdeas, ...(out.population === true ? { population: true } : {}),
        // step 8: sequential: true says the image takes repeat/rejudge runs, runs/means and strategy-rejudge
        ...(out.sequential === true ? { sequential: true } : {}),
        // step 13 (S13-R2): screening: true says the image has bench-task-counts
        ...(out.screening === true ? { screening: true } : {}),
        // step 15 (S15-R1): steps: true says the image has the step-* commands and the stamp of bench-start
        ...(out.steps === true ? { steps: true } : {}) };
    },
    async benchTaskCounts(q) {
      // step 15: the step filter only when asked (without it the body is step 13's)
      const { code, out } = await cli('bench-task-counts', [], JSON.stringify({ benchBase: q.benchBase, purpose: q.purpose,
        ...(q.step ? { step: { number: q.step.number, batch: q.step.batch, includeUnstamped: q.step.includeUnstamped } } : {}) }));
      const n = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
      const bad = () => new Error(`evolve-missions bench-task-counts: exit ${code} ${JSON.stringify(Object.keys(out)).slice(0, 200)}`);
      if (code !== 0 || !Array.isArray(out.tasks) || !n(out.seconds) || (q.step !== undefined && (!n(out.secondsToday) || !Array.isArray(out.running)))) throw bad();
      const seen = new Set<string>();
      const tasks = out.tasks.map((t): { taskId: string; solved: number; of: number } => {
        if (!isRec(t) || !isStr(t.taskId) || !TASK_ID_RE.test(t.taskId) || !n(t.solved) || !n(t.of) || t.solved > t.of) throw bad();
        // a repeated task id would double-count in the screening step's sums (the text names no id)
        if (seen.has(t.taskId)) throw new Error('evolve-missions bench-task-counts: a task id is repeated');
        seen.add(t.taskId);
        return { taskId: t.taskId, solved: t.solved, of: t.of };
      });
      if (!q.step) return { tasks, seconds: out.seconds };
      // step 15: the step's running runs (a run id, an ISO start, counts; never a task id)
      const running = (out.running as unknown[]).map((r) => {
        if (!isRec(r) || !isStr(r.id) || !RUN_ID_RE.test(r.id) || !isStr(r.startedAt) || !Number.isFinite(Date.parse(r.startedAt)) || !n(r.seconds) || !n(r.solved) || !n(r.total) || r.solved > r.total) throw bad();
        return { id: r.id, startedAt: r.startedAt, seconds: r.seconds, solved: r.solved, total: r.total };
      });
      return { tasks, seconds: out.seconds, secondsToday: out.secondsToday as number, running };
    },
    async sync(p) {
      const { code, out } = await cli('sync', [], JSON.stringify(p));
      if (code !== 0 || out.ok !== true) throw new Error(`evolve-missions sync: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
      log(`sync: ${JSON.stringify(out)}`);
    },
    async settingsPause(reason) {
      // the reason on stdin (never argv), ≤ 200; no --by: the CLI acts as the first approved administrator
      const r = reason.replace(/\s+/g, ' ').trim();
      const body = { reason: (r === '' ? 'paused from the host' : r).slice(0, PAUSE_REASON_MAX) };
      const { code, out } = await cli('settings-pause', [], JSON.stringify(body));
      if (code !== 0 || out.ok !== true) throw new Error(`evolve-missions settings-pause: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
    },
    async settingsResume() {
      const { code, out } = await cli('settings-resume');
      if (code !== 0 || out.ok !== true) throw new Error(`evolve-missions settings-resume: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
    },
    async signals() {
      const { code, out } = await cli('signals');
      if (code !== 0 || !Array.isArray(out.halts) || !Array.isArray(out.missions)) throw new Error(`evolve-missions signals: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return signalsOf(out);
    },
    async fileIdea(idea) {
      // the idea on stdin only (never argv); the CLI validates it (IDEA_LIMITS) and sets origin 'idea' itself
      const body = { title: idea.title, goal: idea.goal, check: idea.check, area: [...idea.area], why: idea.why };
      const { code, out } = await cli('file', ['--origin', 'idea'], JSON.stringify(body));
      if (code === 0 && typeof out.id === 'string' && ID_RE.test(out.id)) return { id: out.id };
      // S3-R12 (m2): staffing_unfinished names the mission that now exists (`next` cannot claim it until its staffing finishes);
      // the error carries that id, so the idea line says which mission it is
      const left = out.error === 'staffing_unfinished' && typeof out.id === 'string' && ID_RE.test(out.id) ? out.id : null;
      const what = left ? `staffing_unfinished (mission ${left}) ` : `exit ${code} `;
      throw Object.assign(new Error(`evolve-missions file --origin idea: ${what}${JSON.stringify(out).slice(0, 300)}`), left ? { mission: left } : {});
    },
    async fileRevert(r) {
      let argv: string[];
      if ('bySystem' in r) {
        // step 6 (S6-R14): the outcome check's revert; checked here too (argv values: never an option, never a revision expression)
        if (r.bySystem !== 'evolve-outcome' || !/^M-\d{1,9}$/.test(r.mission) || !/^[0-9a-f]{40}$/.test(r.commit)
          || (r.why !== undefined && !['broken', 'slower', 'console', 'chat', 'demo'].includes(r.why))) {
          throw new Error(`evolve-missions file --origin revert --by-system: not a valid revert request ${JSON.stringify(r).slice(0, 160)}`);
        }
        argv = ['--origin', 'revert', '--of', r.mission, '--commit', r.commit, '--by-system', r.bySystem, ...(r.why !== undefined ? ['--why', r.why] : [])];
      } else {
        // M10: checked again here (argv values: never an option, never a revision expression)
        if (!validRequest(r)) {
          throw new Error(`evolve-missions file --origin revert: not a valid revert request ${JSON.stringify(r).slice(0, 160)}`);
        }
        argv = ['--origin', 'revert', '--of', r.mission, '--commit', r.commit, '--by', r.by];
      }
      const { code, out } = await cli('file', argv);
      if (code === 0 && typeof out.id === 'string' && ID_RE.test(out.id)) return { id: out.id };
      if (code === 1 && out.error === 'revert_exists' && typeof out.id === 'string' && ID_RE.test(out.id)) return { exists: out.id };
      // staffing_unfinished (the mission exists, its staffing did not finish: `next` never claims it), not_live, …
      const what = typeof out.error === 'string' ? `${out.error}${typeof out.id === 'string' ? ` (mission ${out.id.slice(0, 40)})` : ''}` : `exit ${code}`;
      throw new Error(`evolve-missions file --origin revert: ${what} ${JSON.stringify(out).slice(0, 200)}`);
    },
    async settingsSet(patch) {
      // the patch on stdin; no --by: the CLI acts as the first approved administrator (audited "set from the host by Claude Code")
      // step 4 (Task 6): selfImproveEnabled too (`axion-evolve self-improve --on|--off`); nothing else ever reaches the patch
      // step 5 (C1): attackerEnabled too (`axion-evolve attacker --on|--off`, the brake)
      // step 6: outcomeEnabled (`axion-evolve outcomes --on|--off`, the brake) and chatCheckEnabled (`chat-check --on|--off`)
      const body = { ...(typeof patch.ideasEnabled === 'boolean' ? { ideasEnabled: patch.ideasEnabled } : {}),
        ...(typeof patch.selfImproveEnabled === 'boolean' ? { selfImproveEnabled: patch.selfImproveEnabled } : {}),
        ...(typeof patch.attackerEnabled === 'boolean' ? { attackerEnabled: patch.attackerEnabled } : {}),
        ...(typeof patch.outcomeEnabled === 'boolean' ? { outcomeEnabled: patch.outcomeEnabled } : {}),
        ...(typeof patch.chatCheckEnabled === 'boolean' ? { chatCheckEnabled: patch.chatCheckEnabled } : {}) };
      if (Object.keys(body).length === 0) throw new Error('evolve-missions settings-set: an empty patch (nothing to set)');
      const { code, out } = await cli('settings-set', [], JSON.stringify(body));
      if (code !== 0 || out.ok !== true) throw new Error(`evolve-missions settings-set: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
    },    async strategyActive() {
      const { code, out } = await cli('strategy-active');
      // an older live image (after a revert) has no such command: exit 2 usage; the runner then uses the seed text (strategy.ts)
      if (code === 2 && out.error === 'usage') throw Object.assign(new Error('evolve-missions strategy-active: this mission CLI does not know the command'), { unsupported: true });
      if (code !== 0) throw new Error(`evolve-missions strategy-active: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return strategyOfCli(out);
    },
    async strategySeed(g) {
      // the guidance on stdin only (never argv); the CLI writes v1 active only when no strategy exists
      const body = { engineerGuidance: g.engineerGuidance, ideaGuidance: g.ideaGuidance };
      const { code, out } = await cli('strategy-seed', [], JSON.stringify(body));
      if (code !== 0 || out.ok !== true || typeof out.seeded !== 'boolean') throw new Error(`evolve-missions strategy-seed: exit ${code} ${JSON.stringify(out).slice(0, 200)}`);
      return out.seeded;
    },
    // ---- step 6 (Task 5's contract): the outcome record of a live change and the chat alert (bodies on stdin only) ----
    async recordOutcome(id, body) {
      if (!ID_RE.test(id)) throw new Error(`invalid mission id ${JSON.stringify(id)}`);
      const { code, out } = await cli('outcome', [id], JSON.stringify({ commit: body.commit, outcome: body.outcome }));
      if (code === 0 && out.ok === true) return { ok: true };
      if (code === 1 && typeof out.error === 'string' && out.error !== 'failed') return { ok: false, refusal: out as { error: string } };
      throw new Error(`evolve-missions outcome ${id}: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
    },
    async chatAlert(a) {
      const { code, out } = await cli('chat-alert', [], JSON.stringify({ at: a.at, score: a.score, failed: a.failed }));
      if (code !== 0 || out.ok !== true || typeof out.created !== 'boolean') throw new Error(`evolve-missions chat-alert: exit ${code} ${JSON.stringify(out).slice(0, 300)}`);
      return { created: out.created, id: typeof out.id === 'string' ? out.id : null };
    },
    ...benchCli,
    ...selfImproveCli,
    ...populationCli,
    ...stepCli,
  };

  async function readSecrets(): Promise<string[]> {
    const files = (await readdir(P.secretsDir)).filter((f) => f.endsWith('.env')).sort();
    const vals = new Set<string>();
    for (const f of files) for (const v of parseEnvValues(await readFile(join(P.secretsDir, f), 'utf8'))) vals.add(v);
    return [...vals];
  }
  async function workshopCfg(): Promise<WorkshopConfig> {
    const commit = (await readFile(P.guardCommitFile, 'utf8')).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${P.guardCommitFile} holds no commit sha`);
    const secrets = await readSecrets();
    // the caps come from config.ts (single source), not from the Workshop's defaults; CAPS.engineerMs is only the ceiling:
    // each engineer run gets its effective cap (capMs) from the loop (step 9: with engineerMinutes 0 the run says noEngineerLimit and
    // the Workshop clamps to the 4 h hang guard instead, S9-R4b)
    return { ...WORKSHOP_DEFAULTS, engineerCapMs: CAPS.engineerMs, reviewerCapMs: CAPS.reviewerMs, ideaCapMs: IDEAS.ideaMs, judgeCapMs: IDEAS.judgeMs,
      envFile: P.workshopEnv, image: `axion-workshop:${commit.slice(0, 12)}`, secrets, user: await workerIds() };
  }

  async function readFrom(file: string, offset: number): Promise<{ text: string; size: number }> {
    let fh;
    try { fh = await open(file, 'r'); } catch { return { text: '', size: offset }; }
    try {
      const { size } = await fh.stat();
      if (size <= offset) return { text: '', size: Math.min(size, offset) };
      const buf = Buffer.alloc(size - offset);
      await fh.read(buf, 0, buf.length, offset);
      return { text: buf.toString('utf8'), size };
    } finally { await fh.close(); }
  }
  /** at most `max` bytes of a file, from its start or its end; '' when it cannot be read */
  async function readPart(file: string, from: 'head' | 'tail', max: number): Promise<string> {
    let fh;
    try { fh = await open(file, 'r'); } catch { return ''; }
    try {
      const { size } = await fh.stat();
      const n = Math.min(size, max);
      const buf = Buffer.alloc(n);
      await fh.read(buf, 0, n, from === 'head' ? 0 : size - n);
      return buf.toString('utf8');
    } finally { await fh.close(); }
  }
  const sizeOf = async (file: string) => { try { return (await stat(file)).size; } catch { return 0; } };

  function pidAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
  }

  async function guardBusy(): Promise<boolean> {
    let text: string;
    try { text = await readFile(P.guardLock, 'utf8'); } catch { return false; }
    const [pidText = '', bootText = ''] = text.split('\n').map((l) => l.trim());
    if (!/^[1-9]\d*$/.test(pidText)) return true; // a lock without a pid: the Guard refuses too; treat as busy
    const boot = currentBootId();
    if (bootText !== '' && boot !== '' && bootText !== boot) return false;
    return pidAlive(Number(pidText));
  }

  const sleep = (ms: number) => new Promise<void>((resolve) => {
    if (o.signal?.aborted) { resolve(); return; }
    const t = setTimeout(resolve, ms);
    o.signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

  /**
   * step 4 (Tasks 4 and 5): `axion-guard test` (Task 2), started like a deploy (detached, stdout/stderr into files), for the proof
   * check and the bench. The answer is the exit code AND the Guard's history `test` end event for the ref's commit written during
   * this run (P3: read from the offset taken before the start; stdout never decides). Exit 4 busy; exit 3 needs_owner (S4-R25),
   * never a pass; exit 1 with a structured `failedStep: 'build'` on an ok:false end event is `build` (S4-R27: the commit's own
   * image build failed); anything else is an error. A history that shrank meanwhile or an end event of another sha fails closed.
   */
  async function guardTest(ref: string, scripts: string[], serverTests: string[], approve?: { sha: string; base: string }, base?: string,
    opt: { tails?: boolean } = {}): Promise<GuardTestAnswer> {
    const names = scripts.map((x) => (x.startsWith('web/scripts/') ? x.slice('web/scripts/'.length) : x));
    const bad = names.filter((x) => !isScriptTestName(x)); // m8: the Guard's own rule (a _helper is never a test)
    if (bad.length) return { kind: 'error', text: `not a browser test script name: ${bad.slice(0, 5).map((x) => JSON.stringify(x.slice(0, 80))).join(', ')}` };
    const badTests = serverTests.filter((x) => !isServerTestPath(x));
    if (badTests.length) return { kind: 'error', text: `not a server test path: ${badTests.slice(0, 5).map((x) => JSON.stringify(x.slice(0, 120))).join(', ')}` };
    if (!isPlainRef(ref)) return { kind: 'error', text: `not a plain ref or sha: ${JSON.stringify(ref.slice(0, 120))}` };
    if (names.length + serverTests.length === 0) return { kind: 'error', text: 'no test file to run' };
    let sha: string;
    try { sha = /^[0-9a-f]{40}$/.test(ref) ? ref : await revParse(`${ref}^{commit}`); } catch (e) { return { kind: 'error', text: `the ref ${ref} cannot be resolved: ${msg(e).slice(0, 200)}` }; }
    if (approve) {
      try { assertSha(approve.sha, 'test approve sha'); assertSha(approve.base, 'test approve base'); } catch (e) { return { kind: 'error', text: msg(e) }; }
      if (approve.sha !== sha) return { kind: 'error', text: `the approval names ${approve.sha.slice(0, 12)}, but ${ref} is at ${sha.slice(0, 12)}` };
    }
    if (base !== undefined) {
      // S4-R34: the bench's judge runs classify against the bench base (an approval is bound to live: never both)
      try { assertSha(base, 'test base'); } catch (e) { return { kind: 'error', text: msg(e) }; }
      if (approve) return { kind: 'error', text: 'a test run against --base carries no approval' };
    }
    const args = ['test', ref, ...(names.length ? ['--scripts', names.join(',')] : []), ...(serverTests.length ? ['--server-tests', serverTests.join(',')] : []),
      ...(approve ? ['--approve', approve.sha, '--approve-base', approve.base] : []), ...(base !== undefined ? ['--base', base] : []),
      // step 5 (D2): the failing files' output tails, asked for by the attack only
      ...(opt.tails === true ? ['--tails'] : [])];
    const offset = await sizeOf(P.guardHistory);
    await mkdir(guardLogDir, { recursive: true, mode: 0o700 });
    await chmod(guardLogDir, 0o700);
    const stem = join(guardLogDir, `test-${sha.slice(0, 12)}-${hex(4)}`);
    let code: number;
    let startErr = '';
    try { code = await spawnGuard(guardBin, args, `${stem}.out`, `${stem}.err`); } catch (e) { code = 1; startErr = `axion-guard could not be started: ${msg(e)}`; }
    const stderr = tail(`${await readPart(`${stem}.err`, 'tail', GUARD_READ_MAX)}\n${startErr}`.trim(), 2000);
    await rm(`${stem}.out`, { force: true });
    await rm(`${stem}.err`, { force: true });
    if (code === 4) return { kind: 'busy' };
    const h = await readFrom(P.guardHistory, offset);
    // a stale offset (the history was rotated or truncated meanwhile): an older run's end line cannot be told apart; fail closed
    const end = h.size < offset ? null : parseTestEnd(h.text, sha);
    // S4-R25: exit 3 = the ref holds protected changes and no (matching) approval was given; never a pass
    if (code === 3) return { kind: 'error', needsOwner: true, text: `needs_owner: axion-guard test refused ${sha.slice(0, 12)} without the owner's approval (protected changes)${end?.detail ? `: ${end.detail}` : ''}` };
    if (h.size < offset) return { kind: 'error', text: `the Guard's history shrank during axion-guard test (exit ${code}): its end event for ${sha.slice(0, 12)} cannot be read` };
    // S4-R27: only the end event's structured failedStep says the commit's own image build failed (never a text, stderr or stdout)
    if (code === 1 && end && !end.ok && end.failedStep === 'build') return { kind: 'build', text: end.detail || 'the image build failed' };
    if (code !== 0) return { kind: 'error', text: `axion-guard test exited ${code}: ${end?.detail ?? (stderr || 'no detail')}` };
    if (!end) return { kind: 'error', text: `axion-guard test exited 0 but its history has no test end event for ${sha.slice(0, 12)}` };
    if (!end.ok || end.results === null) return { kind: 'error', text: `axion-guard test recorded no results for ${sha.slice(0, 12)}${end.detail ? `: ${end.detail}` : ''}` };
    return { kind: 'ok', results: end.results, ...(opt.tails === true && end.tails ? { tails: end.tails } : {}) };
  }

  /**
   * step 6 (Task 1's usage, S6-P1..P13): `axion-guard measure <cand> (--base <sha> [--personas] | --chat-only)`, started like guardTest
   * (detached, its output into files that are removed unread: stdout never decides, invariant 6). The answer is the exit code AND the
   * Guard's history `measure` end event of `cand` written during this run (from the offset taken before the start; parseMeasureEnd). Both
   * must agree: exit 0 with an ok end line whose metrics are the kind and base asked for → ok; exit 1 with an ok:false end line → failed;
   * exit 4 → busy; anything else (a usage error, a missing or contradicting end line, a history that shrank) → error.
   */
  async function guardMeasure(o: { cand: string; base?: string; personas?: boolean; chatOnly?: boolean }): Promise<MeasureAnswer> {
    try {
      assertSha(o.cand, 'measure candidate');
      if (o.base !== undefined) assertSha(o.base, 'measure base');
    } catch (e) { return { kind: 'error', text: msg(e) }; }
    if (o.chatOnly === true ? o.base !== undefined || o.personas === true : o.base === undefined) {
      return { kind: 'error', text: 'axion-guard measure takes --base <sha> [--personas] or --chat-only' };
    }
    const args = ['measure', o.cand, ...(o.chatOnly === true ? ['--chat-only'] : ['--base', o.base!, ...(o.personas === true ? ['--personas'] : [])])];
    const offset = await sizeOf(P.guardHistory);
    await mkdir(guardLogDir, { recursive: true, mode: 0o700 });
    await chmod(guardLogDir, 0o700);
    const stem = join(guardLogDir, `measure-${o.cand.slice(0, 12)}-${hex(4)}`);
    let code: number;
    let startErr = '';
    try { code = await spawnGuard(guardBin, args, `${stem}.out`, `${stem}.err`); } catch (e) { code = 1; startErr = `axion-guard could not be started: ${msg(e)}`; }
    const stderr = tail(`${await readPart(`${stem}.err`, 'tail', GUARD_READ_MAX)}\n${startErr}`.trim(), 1000);
    await rm(`${stem}.out`, { force: true });
    await rm(`${stem}.err`, { force: true });
    if (code === 4) return { kind: 'busy' };
    const h = await readFrom(P.guardHistory, offset);
    if (h.size < offset) return { kind: 'error', text: `the Guard's history shrank during axion-guard measure (exit ${code}): its end event for ${o.cand.slice(0, 12)} cannot be read` };
    const end = parseMeasureEnd(h.text, o.cand);
    if (code === 0) {
      if (!end) return { kind: 'error', text: `axion-guard measure exited 0 but its history has no measure end event for ${o.cand.slice(0, 12)}` };
      if (!end.ok) return { kind: 'error', text: `axion-guard measure exited 0 but its end event says it failed: ${end.reason}` };
      const m = end.metrics;
      if (o.chatOnly === true ? m.kind !== 'chat' : m.kind !== 'ab' || m.base !== o.base) {
        return { kind: 'error', text: `axion-guard measure recorded a ${m.kind} measurement against ${m.base === null ? 'no base' : m.base.slice(0, 12)}, not the one asked for` };
      }
      if (o.chatOnly !== true && o.personas !== true && m.chat !== null) return { kind: 'error', text: 'axion-guard measure recorded a chat result that was not asked for' };
      return { kind: 'ok', metrics: m, ...(end.detail ? { detail: end.detail } : {}) };
    }
    if (code === 1 && end && !end.ok) return { kind: 'failed', ...(end.failedStep ? { failedStep: end.failedStep } : {}), reason: end.reason };
    return { kind: 'error', text: `axion-guard measure exited ${code}: ${end && !end.ok ? end.reason : stderr || 'no detail'}` };
  }

  /** `git archive <sha>` into <dir>/tree (after an rm of <dir>), owned by axion-ws (R31); returns dir */
  async function exportInto(dir: string, base: string): Promise<string> {
    assertSha(base, 'export base');
    await mkdir(P.changes, { recursive: true, mode: 0o700 });
    await chmod(P.changes, 0o700);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tar = join(dir, 'tree.tar');
    await gitMust(['archive', '--format=tar', '-o', tar, base]);
    await mkdir(join(dir, 'tree'), { mode: 0o755 });
    await must('tar', ['-x', '--no-same-owner', '-f', tar, '-C', join(dir, 'tree')], { timeoutMs: TIMING.gitMs });
    await rm(tar, { force: true });
    // the Workshop runs as axion-ws (R31); -h: a symlink itself, never its target
    await must('chown', ['-R', '-h', await workerIds(), join(dir, 'tree')], { timeoutMs: TIMING.gitMs });
    return dir;
  }

  const self: RunnerEffects = {
    missions,
    secrets: readSecrets,

    async paused() {
      try {
        const t = await readFile(P.paused, 'utf8');
        return t.trim() === '' ? 'paused' : t.trim();
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        return `PAUSED exists but cannot be read (${msg(e)})`;
      }
    },
    async writePaused(reason) {
      await writeFile(P.paused, `${reason.trim()}\n`, { mode: 0o600 });
    },
    async clearPaused() {
      try { await unlink(P.paused); return true; } catch { return false; }
    },

    async readHistory() {
      let text: string;
      try { text = await readFile(P.history, 'utf8'); } catch { return []; }
      const out: HistoryEntry[] = [];
      for (const l of text.split('\n')) {
        if (!l.trim()) continue;
        try {
          const v = JSON.parse(l) as HistoryEntry;
          if (v && typeof v === 'object' && typeof v.event === 'string') out.push(v);
        } catch { /* a torn line */ }
      }
      return out;
    },
    async appendHistory(e) {
      await mkdir(P.root, { recursive: true });
      const at = new Date().toISOString();
      // R41: every change that went live, durably (never trimmed): the "Already live" guard must outlive the history trim
      if (e.event === 'end' && e.outcome === 'live' && e.mission && e.commit) {
        await appendFile(P.wentLive, `${JSON.stringify({ at, mission: e.mission, commit: e.commit })}\n`, { mode: 0o600 });
        await chmod(P.wentLive, 0o600);
      }
      await appendFile(P.history, `${JSON.stringify({ at, ...e })}\n`, { mode: 0o600 });
      await chmod(P.history, 0o600);
      const lines = (await readFile(P.history, 'utf8')).split('\n').filter((l) => l.trim());
      if (lines.length > HISTORY_KEEP + HISTORY_KEEP / 4) {
        const tmp = `${P.history}.${process.pid}.tmp`;
        await writeFile(tmp, `${trimHistory(lines, HISTORY_KEEP).join('\n')}\n`, { mode: 0o600 });
        await rename(tmp, P.history);
      }
    },

    async lastWentLive() {
      let text: string;
      // as wentLive: no file is no record; any other read error throws (the outcome check then skips the tick)
      try { text = await readFile(P.wentLive, 'utf8'); } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw e;
      }
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i].trim()) continue;
        try {
          const v = JSON.parse(lines[i]) as Record<string, unknown>;
          if (isStr(v.at) && isStr(v.mission) && /^M-\d{1,9}$/.test(v.mission) && isStr(v.commit) && /^[0-9a-f]{40}$/.test(v.commit)) return { at: v.at, mission: v.mission, commit: v.commit };
        } catch { /* a torn line */ }
      }
      return null;
    },

    // ---- step 6 (S6-P4): outcomes.jsonl (append-only, mode 600, the newest OUTCOMES_KEEP lines) and state.json's two shas ----
    async readOutcomes() {
      let text: string;
      try { text = await readFile(P.outcomes, 'utf8'); } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
        throw e;
      }
      const out: OutcomeRecord[] = [];
      for (const l of text.split('\n')) {
        if (!l.trim()) continue;
        try {
          const v = JSON.parse(l) as OutcomeRecord;
          if (isRec(v) && isStr(v.at) && ['change', 'chat', 'manual', 'brake', 'switch'].includes(v.kind)) out.push(v);
        } catch { /* a torn line */ }
      }
      return out;
    },
    async appendOutcome(r) {
      await mkdir(P.root, { recursive: true });
      await appendFile(P.outcomes, `${JSON.stringify(r)}\n`, { mode: 0o600 });
      await chmod(P.outcomes, 0o600);
      const lines = (await readFile(P.outcomes, 'utf8')).split('\n').filter((l) => l.trim());
      if (lines.length > OUTCOMES_KEEP + OUTCOMES_KEEP / 4) {
        const tmp = `${P.outcomes}.${process.pid}.tmp`;
        await writeFile(tmp, `${lines.slice(-OUTCOMES_KEEP).join('\n')}\n`, { mode: 0o600 });
        await rename(tmp, P.outcomes);
      }
    },
    async guardState() {
      const st = await readState(P.root);
      if (!st) return null;
      const sha = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) ? v : null);
      return { activeSha: sha(st.activeSha), previousSha: sha(st.previousSha) };
    },
    guardMeasure: (o) => guardMeasure(o),

    async wentLive(mission) {
      let text: string;
      // S3-R12 (m5): no file is no record (null); any other read error throws (the callers skip the request or end the claim)
      try { text = await readFile(P.wentLive, 'utf8'); } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw e;
      }
      let sha: string | null = null;
      for (const l of text.split('\n')) {
        if (!l.includes(mission)) continue;
        try {
          const v = JSON.parse(l) as Record<string, unknown>;
          if (v.mission === mission && typeof v.commit === 'string' && /^[0-9a-f]{40}$/.test(v.commit)) sha = v.commit;
        } catch { /* torn line */ }
      }
      return sha;
    },

    async lock() {
      try {
        const release = await acquireLock(P.lock, host);
        holding = true;
        return async () => { holding = false; await release(); };
      } catch (e) {
        if (e instanceof Busy) return null;
        throw e;
      }
    },

    holdsLock: () => holding,

    async killWorkers() {
      const r = await proc('docker', ['ps', '-a', '--format', '{{.Names}}'], { timeoutMs: 60_000 });
      if (r.code !== 0) { log(`killWorkers: docker ps failed: ${tail(r.stderr)}`); return []; }
      const mine = r.stdout.split('\n').map((l) => l.trim()).filter((n) => WORKER_PREFIXES.some((p) => n.startsWith(p) && n.length > p.length));
      if (mine.length) await proc('docker', ['rm', '-f', ...mine], { timeoutMs: 120_000 }).catch(() => null);
      return mine;
    },

    async sweep() {
      const removed: string[] = [];
      const r = await proc('docker', ['ps', '-a', '--format', '{{.Names}}'], { timeoutMs: 60_000 });
      if (r.code === 0) {
        const mine = r.stdout.split('\n').map((l) => l.trim()).filter((n) => CONTAINER_PREFIXES.some((p) => n.startsWith(p) && n.length > p.length));
        if (mine.length) {
          await proc('docker', ['rm', '-f', ...mine], { timeoutMs: 120_000 }).catch(() => null);
          removed.push(...mine);
        }
      } else {
        log(`sweep: docker ps failed: ${tail(r.stderr)}`);
      }
      // the mission CLI env files a killed runner left (M8); a fresh one may belong to a concurrent `axion-evolve file`
      if (existsSync(cliEnvDir)) {
        for (const e of await readdir(cliEnvDir)) {
          const f = join(cliEnvDir, e);
          const st = await stat(f).catch(() => null);
          if (st && Date.now() - st.mtimeMs > 2 * TIMING.missionCliMs) { await rm(f, { force: true }); removed.push(f); }
        }
      }
      // the output files of Guard runs an earlier runner waited for (kept while a Guard still runs)
      if (existsSync(guardLogDir) && !(await guardBusy())) {
        for (const e of await readdir(guardLogDir)) { await rm(join(guardLogDir, e), { force: true }); removed.push(join(guardLogDir, e)); }
      }
      await mkdir(P.changes, { recursive: true, mode: 0o700 });
      await chmod(P.changes, 0o700);
      for (const e of await readdir(P.changes)) {
        await rm(join(P.changes, e), { recursive: true, force: true });
        removed.push(join(P.changes, e));
      }
      // step 4 (Task 4, M4): the proof check's base-plus-tests refs (P1) a killed runner left (kept while a Guard still runs)
      if (existsSync(P.repo) && !(await guardBusy())) {
        const fr = await git(['for-each-ref', '--format=%(refname)', `refs/heads/${PROOF_REF_PREFIX}*`]); // a glob: a literal pattern matches only up to a slash
        if (fr.code !== 0) log(`sweep: git for-each-ref failed: ${tail(fr.stderr)}`);
        for (const full of fr.code === 0 ? fr.stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith(`refs/heads/${PROOF_REF_PREFIX}`)) : []) {
          const d = await git(['update-ref', '-d', full]);
          if (d.code === 0) removed.push(full); else log(`sweep: git update-ref -d ${full}: ${tail(d.stderr)}`);
        }
      }
      // step 5 (Task 3): the attack refs (incoming/evolve-attack-*) a killed runner left (kept while a Guard still runs)
      if (existsSync(P.repo) && !(await guardBusy())) {
        const fr = await git(['for-each-ref', '--format=%(refname)', `refs/heads/${ATTACK_REF_PREFIX}*`]);
        if (fr.code !== 0) log(`sweep: git for-each-ref (attack refs) failed: ${tail(fr.stderr)}`);
        for (const full of fr.code === 0 ? fr.stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith(`refs/heads/${ATTACK_REF_PREFIX}`)) : []) {
          const d = await git(['update-ref', '-d', full]);
          if (d.code === 0) removed.push(full); else log(`sweep: git update-ref -d ${full}: ${tail(d.stderr)}`);
        }
      }
      // step 4 (Task 5, C8): the bench trees and refs a killed runner left (<root>/bench/<run>/…, incoming/evolve-bench-*)
      removed.push(...await removeBenchRefs().catch((e: unknown) => { log(`sweep: the bench refs could not be removed: ${msg(e).slice(0, 200)}`); return [] as string[]; }));
      if (existsSync(benchRoot)) {
        for (const e of await readdir(benchRoot)) { await rm(join(benchRoot, e), { recursive: true, force: true }); removed.push(join(benchRoot, e)); }
      }
      return removed;
    },

    liveSha: () => revParse(`${MAIN_REF}^{commit}`),

    async exportTree(id, attempt, base) {
      return exportInto(changeDirOf(id, attempt), base);
    },
    // ---- step 5 (Task 3): the attacker (attack.ts) ----
    async attackTree(id, attempt, sha) {
      if (!Number.isInteger(attempt) || attempt < 1 || attempt > 99) throw new Error(`invalid attempt ${attempt}`);
      return exportInto(attackDirOf(id, attempt), sha); // C8: never the engineer's a<n>
    },
    async attacker(a) {
      return runAttacker(a, exec, await workshopCfg());
    },
    async attackCommit({ changeDir, parent, drop = [] }) {
      const m = /\/(M-\d{1,30})\/a\d{1,2}-attack$/.exec(changeDir);
      if (!m || !changeDir.startsWith(`${P.changes}/`)) throw new Error(`attackCommit: not an attack tree: ${JSON.stringify(changeDir).slice(0, 200)}`);
      for (const p of drop) {
        if (!isAttackPath(m[1], p)) throw new Error(`attackCommit: not an attack path: ${JSON.stringify(p).slice(0, 200)}`);
        const parts = p.split('/');
        for (let i = 1; i < parts.length; i++) {
          if (!(await lstat(join(changeDir, 'tree', ...parts.slice(0, i)))).isDirectory()) throw new Error(`attackCommit: ${parts.slice(0, i).join('/')} is not a plain directory`);
        }
        await rm(join(changeDir, 'tree', ...parts), { force: true }); // a file or a symlink itself, never its target
      }
      // C9: the earlier commit's scratch objects (a flagged file's blob among them) go, so importObjects never copies them
      if (drop.length > 0) await rm(join(changeDir, 'objects'), { recursive: true, force: true });
      const sha = await commitTree(changeDir, parent, `evolve attack: attack files on ${parent.slice(0, 12)}\n\nThe attacker's tests (step 5); never deployed.\n`, ATTACKER);
      if (sha === null) return null;
      return { sha, diff: await self.diff(changeDir, parent, sha) };
    },
    async removeAttackTree(id, attempt) {
      await rm(attackDirOf(id, attempt), { recursive: true, force: true });
    },
    async injectDefect({ changeDir, parent, file, line, text }) {
      // S5-R10: the line picked by plantDefect from the engineer's diff, removed from the engineer's tree (never through a symlink)
      const full = await plainTreeFile(changeDir, file, 'inject-defect');
      const lines = (await readFile(full, 'utf8')).split('\n');
      if (!Number.isInteger(line) || line < 1 || lines[line - 1] !== text) throw new Error(`inject-defect: line ${line} of ${file} is not the picked line`);
      lines.splice(line - 1, 1);
      await writeFile(full, lines.join('\n'));
      const sha = await commitTree(changeDir, parent, `evolve: injected defect (axion-evolve once --inject-defect)\n\nLine ${line} of ${file} removed; the attacker must find it.\n`, INJECTOR);
      if (!sha) throw new Error('inject-defect: the removal produced no change');
      return sha;
    },

    async restoreLine({ changeDir, file, line, text }) {
      // exit check (M-188): the candidate line injectDefect removed goes back at its place (its planted commit failed the typecheck)
      const full = await plainTreeFile(changeDir, file, 'inject-defect restore');
      const lines = (await readFile(full, 'utf8')).split('\n');
      if (!Number.isInteger(line) || line < 1 || line > lines.length + 1) throw new Error(`inject-defect restore: line ${line} of ${file} cannot be put back`);
      lines.splice(line - 1, 0, text);
      await writeFile(full, lines.join('\n'));
    },

    async engineer(e) {
      return runEngineer(e, exec, await workshopCfg());
    },
    async reviewer(r) {
      return runReviewer(r, exec, await workshopCfg());
    },

    commit: ({ changeDir, parent, message }) => commitTree(changeDir, parent, message, AUTHOR),

    async injectFailure({ changeDir, parent }) {
      const file = join(changeDir, 'tree', 'server', 'src', 'app.ts');
      for (const p of [join(changeDir, 'tree', 'server'), join(changeDir, 'tree', 'server', 'src')]) {
        if (!(await lstat(p)).isDirectory()) throw new Error('inject-failure: server/src is not a plain directory in the tree');
      }
      const st = await lstat(file); // never through a symlink the engineer could have left
      if (!st.isFile()) throw new Error('inject-failure: server/src/app.ts is not a regular file in the tree');
      await writeFile(file, injectFailurePatch(await readFile(file, 'utf8')));
      const sha = await commitTree(changeDir, parent, `evolve: injected failure (${INJECT_MARK})\n\nThe Guard's watch must roll this back.\n`, INJECTOR);
      if (!sha) throw new Error('inject-failure: the patch produced no change');
      return sha;
    },

    // ---- step 6 (S6-R11): the outcome demos' commits on the engineer's (never through a symlink the engineer could have left) ----
    async injectSlowdown({ changeDir, parent }) {
      const file = await plainTreeFile(changeDir, 'server/src/app.ts', 'inject-slowdown');
      await writeFile(file, injectSlowdownPatch(await readFile(file, 'utf8')));
      const sha = await commitTree(changeDir, parent, `evolve: injected slowdown (${SLOWDOWN_MARK})\n\nGET /api/v1/missions waits 1.5 s in lock mode; the outcome check must find it. Always reverted.\n`, INJECTOR);
      if (!sha) throw new Error('inject-slowdown: the patch produced no change');
      return sha;
    },
    async injectChatBreak({ changeDir, parent }) {
      const file = await plainTreeFile(changeDir, 'server/src/conversations/company-context.ts', 'inject-chat-break');
      await writeFile(file, injectChatBreakPatch(await readFile(file, 'utf8')));
      const sha = await commitTree(changeDir, parent, `evolve: injected chat break (${CHAT_BREAK_MARK})\n\nThe GM answers without the company context; the personas must find it. Always reverted.\n`, INJECTOR);
      if (!sha) throw new Error('inject-chat-break: the patch produced no change');
      return sha;
    },
    async journeyMarkers(changeDir) {
      // S6-R12: the engineer's tree (the Workshop container is gone): web/src reached through plain directories only
      if (!changeDir.startsWith(`${P.changes}/`)) throw new Error(`journeyMarkers: not a change directory: ${JSON.stringify(changeDir).slice(0, 200)}`);
      for (const rel of ['tree', 'tree/web', 'tree/web/src']) {
        if (!(await lstat(join(changeDir, rel))).isDirectory()) throw new Error(`journeyMarkers: ${rel} is not a plain directory in the change`);
      }
      return scanJourneyMarkers(join(changeDir, 'tree', 'web', 'src'));
    },

    async diff(changeDir, base, sha) {
      assertSha(base, 'diff base');
      assertSha(sha, 'diff sha');
      const t = await git(['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '-M', base, sha, '--'], { changeDir, maxBytes: maxDiff });
      if (t.code !== 0) throw new Error(`git diff: ${tail(t.stderr)}`);
      if (t.truncated) throw new Error(`the diff is larger than ${maxDiff} bytes; it is not gated in part (nothing pushed)`);
      const files = parseNameStatusZ(await git(['diff', '--name-status', '-z', '-M', '--no-ext-diff', base, sha, '--'], { changeDir })
        .then((r) => { if (r.code !== 0) throw new Error(`git diff --name-status: ${tail(r.stderr)}`); return r.stdout; }));
      const stat = (await gitMust(['diff', '--stat=120', '--no-color', '--no-ext-diff', base, sha, '--'], { changeDir })).slice(-7000);
      return { text: t.stdout, files, stat };
    },

    async importObjects(changeDir, base, sha) {
      assertSha(base, 'import base');
      assertSha(sha, 'import sha');
      const src = join(changeDir, 'objects');
      const dst = join(P.repo, 'objects');
      for (const d of await readdir(src)) {
        if (d === 'info') continue;
        const from = join(src, d);
        if (!(await stat(from)).isDirectory()) continue;
        await mkdir(join(dst, d), { recursive: true });
        for (const f of await readdir(from)) {
          const target = join(dst, d, f);
          if (existsSync(target)) continue;
          const tmp = join(dst, d, `.tmp-${process.pid}-${hex(4)}`);
          await copyFile(join(from, f), tmp);
          await rename(tmp, target);
        }
      }
      // every object of base..sha now in repo.git (without the scratch dir)
      const r = await git(['rev-list', '--objects', sha, '--not', base]);
      if (r.code !== 0) throw new Error(`import: repo.git is missing objects of ${sha}: ${tail(r.stderr)}`);
    },

    async typecheck({ changeDir, sha, name }) {
      assertSha(sha, 'typecheck sha');
      if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,60}$/.test(name)) throw new Error(`invalid typecheck name ${JSON.stringify(name)}`);
      const { image } = await live();
      const check = join(changeDir, 'check');
      await rm(check, { recursive: true, force: true });
      await mkdir(check, { recursive: true, mode: 0o755 });
      const tar = join(changeDir, 'check.tar');
      try {
        // exit check (M-188): the change's scratch objects too (the alternates reach the repository), so a planted commit is
        // type-checked before anything of the change is imported (the secret gate has not run yet)
        await gitMust(['archive', '--format=tar', '-o', tar, sha], { changeDir });
        await must('tar', ['-x', '--no-same-owner', '-f', tar, '-C', check], { timeoutMs: TIMING.gitMs });
        await rm(tar, { force: true });
        const cname = `axion-evolve-tc-${name}`;
        await proc('docker', ['rm', '-f', cname], { timeoutMs: 60_000 }).catch(() => null);
        const argv = ['run', '--rm', '--name', cname, '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=2g',
          '--user', await workerIds(), '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--pids-limit', '512', '--memory', '4g', ...LOG_OPTS,
          '-v', `${check}:/cand:ro`, '-w', '/tmp', '--entrypoint', 'sh', image, '-c', TYPECHECK_SCRIPT];
        let r: ProcResult;
        try {
          r = await proc('docker', argv, { timeoutMs: TIMING.typecheckMs });
        } catch (e) {
          await proc('docker', ['rm', '-f', cname], { timeoutMs: 60_000 }).catch(() => null);
          return { ok: false, ran: false, log: `the typecheck did not finish: ${msg(e)}` };
        }
        const out = `${r.stdout}\n${r.stderr}`.trim();
        const m = /AXION-TC server=(\d+) web=(\d+)/.exec(out);
        // step 4 (S4-R27): ran = both tsc runs finished (the marker line); a copy/link failure or a lost container did not run
        return { ok: r.code === 0 && m !== null && m[1] === '0' && m[2] === '0', ran: m !== null, log: out.slice(-60_000) };
      } finally {
        await rm(tar, { force: true });
        await rm(check, { recursive: true, force: true });
      }
    },

    async resolveRef(ref) {
      const r = await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${fullRef(ref)}^{commit}`]);
      const v = r.stdout.trim();
      return r.code === 0 && /^[0-9a-f]{40}$/.test(v) ? v : null;
    },
    async setRef(ref, sha) {
      assertSha(sha, 'ref sha');
      await gitMust(['update-ref', fullRef(ref), sha]);
    },
    async deleteRef(ref) {
      const full = fullRef(ref);
      const r = await git(['update-ref', '-d', full]);
      if (r.code !== 0 && !/not exist|unable to resolve/i.test(r.stderr)) throw new Error(`git update-ref -d ${full}: ${tail(r.stderr)}`);
    },
    async removeChange(id) {
      await rm(changeDirOf(id), { recursive: true, force: true });
    },

    async deploy(d, onStep) {
      assertSha(d.sha, 'deploy sha');
      if (!isPlainRef(d.ref)) throw new Error(`not a plain ref ${JSON.stringify(d.ref)}`);
      const args = ['deploy', d.ref, ...(d.approve ? ['--approve', d.approve.sha, '--approve-base', d.approve.base] : [])];
      let offset = await sizeOf(P.guardHistory);
      let partial = '';
      const poll = async () => {
        const { text, size } = await readFrom(P.guardHistory, offset);
        if (size < offset) { offset = size; return; } // rotated or truncated: start over from its end
        offset = size;
        const lines = (partial + text).split('\n');
        partial = lines.pop() ?? '';
        for (const l of lines) {
          try {
            const e = JSON.parse(l) as Record<string, unknown>;
            if (e.sha !== d.sha || (e.event !== 'start' && e.event !== 'end') || typeof e.step !== 'string') continue;
            const s: GuardStep = { step: e.step, event: e.event };
            if (typeof e.ok === 'boolean') s.ok = e.ok;
            if (typeof e.detail === 'string') s.detail = e.detail.slice(0, 300);
            onStep(s);
          } catch { /* not a step line */ }
        }
      };
      await mkdir(guardLogDir, { recursive: true, mode: 0o700 });
      await chmod(guardLogDir, 0o700);
      const stem = join(guardLogDir, `${d.sha.slice(0, 12)}-${hex(4)}`);
      const outFile = `${stem}.out`;
      const errFile = `${stem}.err`;
      let done = false;
      const run = spawnGuard(guardBin, args, outFile, errFile).then(
        (code) => { done = true; return { code, err: '' }; },
        (e: unknown) => { done = true; return { code: 1, err: `axion-guard could not be started: ${msg(e)}` }; },
      );
      while (!done) {
        await Promise.race([run, new Promise((r) => setTimeout(r, TIMING.mirrorMs))]);
        await poll().catch(() => {});
      }
      const r = await run;
      await poll().catch(() => {});
      // bounded reads: the head of stdout (the result line comes first), the tail of stderr
      const stdout = await readPart(outFile, 'head', GUARD_READ_MAX);
      const stderr = await readPart(errFile, 'tail', GUARD_READ_MAX);
      await rm(outFile, { force: true });
      await rm(errFile, { force: true });
      const answer: DeployAnswer = { code: r.code, result: parseGuardResult(stdout), stderr: tail(`${stderr}\n${r.err}`.trim(), 4000) };
      return answer;
    },

    async guardOutcome(sha, since) {
      let text: string;
      try { text = await readFile(P.guardHistory, 'utf8'); } catch { return null; }
      let found: GuardResult | null = null;
      for (const l of text.split('\n')) {
        if (!l.includes(sha)) continue;
        try {
          const e = JSON.parse(l) as Record<string, unknown>;
          if (e.sha !== sha || e.event !== 'outcome' || typeof e.outcome !== 'string') continue;
          if (since && (typeof e.at !== 'string' || e.at < since)) continue;
          const g: GuardResult = { outcome: e.outcome };
          if (typeof e.failedStep === 'string') g.failedStep = e.failedStep;
          if (typeof e.reason === 'string') g.reason = e.reason;
          if (Array.isArray(e.hits)) g.hits = e.hits.map(String);
          found = g;
        } catch { /* torn line */ }
      }
      return found;
    },

    guardBusy,

    async guardDeploying() {
      let st;
      try { st = await readState(P.root); } catch (e) { return `state.json cannot be read: ${msg(e).slice(0, 200)}`; }
      const d = st?.deploying;
      return d ? `state.json: deploying ${d.sha.slice(0, 12)} at ${d.step} since ${d.startedAt}` : null;
    },

    // ---- step 4.1 (F5): an unfinished deploy a host reboot cut off (reboot.ts decides; these only read and run) ----
    async guardDeployState() {
      const d = (await readState(P.root))?.deploying;
      return d ? { sha: d.sha, step: d.step, startedAt: d.startedAt } : null;
    },

    async guardLock() {
      let text: string;
      try { text = await readFile(P.guardLock, 'utf8'); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw e;
      }
      // the Guard's own format (guard/effects.ts acquireLock): `<pid>\n<boot_id>\n`
      const [pidText = '', bootText = ''] = text.split('\n').map((l) => l.trim());
      const pid = /^[1-9]\d{0,9}$/.test(pidText) ? Number(pidText) : null;
      return { pid, lockBoot: /^[0-9a-f-]{8,64}$/i.test(bootText) ? bootText : '', currentBoot: currentBootId(), alive: pid !== null && pidAlive(pid) };
    },

    async guardRollback() {
      await mkdir(guardLogDir, { recursive: true, mode: 0o700 });
      await chmod(guardLogDir, 0o700);
      const stem = join(guardLogDir, `rollback-${hex(4)}`);
      let code: number;
      let startErr = '';
      // argv only, detached like a deploy (a runner stop never kills it halfway); the Guard takes its own lock
      try { code = await spawnGuard(guardBin, ['rollback'], `${stem}.out`, `${stem}.err`); } catch (e) { code = 1; startErr = `axion-guard could not be started: ${msg(e)}`; }
      const stdout = await readPart(`${stem}.out`, 'head', 4000);
      const stderr = await readPart(`${stem}.err`, 'tail', 4000);
      await rm(`${stem}.out`, { force: true });
      await rm(`${stem}.err`, { force: true });
      return { code, text: tail(`${stdout}\n${stderr}\n${startErr}`.trim(), 1000) };
    },

    now: () => Date.now(),
    sleep,
    log,
    stopping: o.stopping ?? (() => false),

    // ---- step 3 ----
    async quotaPause() {
      let text: string;
      try { text = await readFile(P.quota, 'utf8'); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        return { until: Date.now() + QUOTA.maxMs, reason: `QUOTA-PAUSE.json cannot be read (${msg(e).slice(0, 100)}); remove it with axion-evolve resume` };
      }
      try {
        const v = JSON.parse(text) as Record<string, unknown>;
        if (typeof v.until === 'number' && Number.isFinite(v.until)) return { until: v.until, reason: isStr(v.reason) ? v.reason : 'usage limit' };
      } catch { /* below */ }
      // fail closed: a file that exists but cannot be understood pauses (re-read every time: always 6 h ahead until removed)
      return { until: Date.now() + QUOTA.maxMs, reason: 'QUOTA-PAUSE.json cannot be read; remove it with axion-evolve resume' };
    },
    async writeQuotaPause(until, reason) {
      await mkdir(P.root, { recursive: true });
      const tmp = `${P.quota}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ until, untilIso: new Date(until).toISOString(), reason: reason.slice(0, 300), at: new Date().toISOString() })}\n`, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, P.quota);
    },
    async clearQuotaPause() {
      await rm(P.quota, { force: true });
    },

    // ---- step 11 (S11-R2): the approve's waiting marker ----
    async approveWaiting() {
      let text: string;
      try { text = await readFile(P.approveWaiting, 'utf8'); } catch { return null; }
      const m = parseApproveMarker(text, Date.now());
      if (m === null) await rm(P.approveWaiting, { force: true }).catch(() => {});
      return m;
    },
    async markApproveWaiting(m) {
      await mkdir(P.root, { recursive: true });
      const tmp = `${P.approveWaiting}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify({ mission: m.mission, pid: m.pid, since: m.since })}\n`, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, P.approveWaiting);
    },
    async clearApproveWaiting(pid) {
      let text: string;
      try { text = await readFile(P.approveWaiting, 'utf8'); } catch { return; }
      let v: unknown;
      try { v = JSON.parse(text); } catch { v = null; }
      // a file naming another pid is another approve's; an unreadable one is left to the tick (it removes what does not count)
      if ((v as { pid?: unknown } | null)?.pid === pid) await rm(P.approveWaiting, { force: true });
    },

    async readChurn() {
      let text: string;
      try { text = await readFile(P.churn, 'utf8'); } catch { return []; }
      const out: ChurnEntry[] = [];
      for (const l of text.split('\n')) {
        if (!l.trim()) continue;
        try {
          const v = JSON.parse(l) as Record<string, unknown>;
          if (isStr(v.at) && isStr(v.kind) && CHURN_KINDS.includes(v.kind) && isStr(v.mission) && isStr(v.commit) && isStr(v.patchId)
            && Array.isArray(v.areas) && v.areas.every(isStr)) {
            out.push({ at: v.at, kind: v.kind as ChurnEntry['kind'], mission: v.mission, commit: v.commit, patchId: v.patchId, areas: v.areas as string[] });
          }
        } catch { /* a torn line */ }
      }
      return out;
    },
    async appendChurn(e) {
      await mkdir(P.root, { recursive: true });
      // append-only, never trimmed (anti-churn must outlive the runner-history trim)
      await appendFile(P.churn, `${JSON.stringify({ at: new Date().toISOString(), kind: e.kind, mission: e.mission, commit: e.commit, patchId: e.patchId, areas: e.areas })}\n`, { mode: 0o600 });
      await chmod(P.churn, 0o600);
    },

    async patchId(diff) {
      const r = await git(['patch-id', '--stable'], { input: diff });
      const id = r.stdout.trim().split(/\s+/)[0] ?? '';
      if (r.code !== 0 || !/^[0-9a-f]{40}$/.test(id)) throw new Error(`git patch-id: no id (exit ${r.code}${r.stderr ? `: ${tail(r.stderr, 200)}` : ''})`);
      return id;
    },

    async guardLines() {
      const size = await sizeOf(P.guardHistory);
      const text = await readPart(P.guardHistory, 'tail', GUARD_LINES_MAX);
      const lines = text.split('\n');
      if (size > GUARD_LINES_MAX) lines.shift(); // the first line may be cut
      const out: unknown[] = [];
      for (const l of lines) {
        if (!l.trim()) continue;
        try { out.push(JSON.parse(l)); } catch { /* a torn line */ }
      }
      return out;
    },

    async writeScorecard(p) {
      await mkdir(P.root, { recursive: true });
      const tmp = `${P.scorecard}.${process.pid}.tmp`;
      await writeFile(tmp, `${JSON.stringify(p, null, 1)}\n`, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, P.scorecard);
    },

    // ---- step 3 (Task 6): the GM's idea call ----
    async rawSignals(changeDir) {
      const guard = await self.guardLines();
      const runner = await self.readHistory();
      // the active slot's log: `docker logs --tail 2000 <prefix>-<active>`; any failure leaves it empty. Its error text is
      // container output: never logged (only the exit code)
      let logs = '';
      try {
        const st = await readState(P.root);
        if (st && (st.active === 'blue' || st.active === 'green')) {
          const r = await proc('docker', ['logs', '--tail', String(SIGNAL_BOUNDS.logTail), `${prefix}-${st.active}`], { timeoutMs: 60_000, maxBytes: 8 * 1024 * 1024 });
          if (r.code === 0) logs = `${r.stdout}\n${r.stderr}`;
          else log(`signals: docker logs of the ${st.active} slot exited ${r.code}; no log lines this time`);
        }
      } catch {
        log('signals: the active slot\'s log could not be read; no log lines this time');
      }
      // web/docs/improve/BACKLOG.md of the exported tree: a regular file only (never through a symlink), a bounded head
      let backlog = '';
      const file = join(changeDir, 'tree', 'web', 'docs', 'improve', 'BACKLOG.md');
      const st = await lstat(file).catch(() => null);
      if (st?.isFile()) backlog = await readPart(file, 'head', SIGNAL_BOUNDS.backlogBytes * 4);
      return { guard, runner, logs, backlog, cli: await missions.signals() };
    },
    async idea(i) {
      return runIdea(i, exec, await workshopCfg());
    },
    // ---- step 4 (Task 6): the strategy proposer (selfimprove.ts) ----
    async proposerTree({ id, base, forbidden }) {
      if (!/^propose-\d{14}$/.test(id)) throw new Error(`invalid proposer tree id ${JSON.stringify(id).slice(0, 80)}`);
      const changeDir = await self.exportTree(id, 1, base);
      try {
        const removed = await pruneProposerTree(join(changeDir, 'tree'));
        // S4-R30 (I4): product comments can name judge scripts and their missions: rewritten to [task], never a refusal
        return { changeDir, removed, scrubbedFiles: await scrubTreeText(join(changeDir, 'tree'), scrubber(forbidden)) };
      } catch (e) {
        await rm(changeDir, { recursive: true, force: true }).catch(() => undefined);
        throw e;
      }
    },
    async propose(p) {
      return runProposer(p, exec, await workshopCfg());
    },

    // ---- step 3 (Task 7): the thumbs-down revert, in the bare repo.git (no worktree, never `git revert`) ----
    async revertCommit({ id, target, live, message }) {
      assertSha(target, 'revert target');
      assertSha(live, 'revert live');
      const dir = changeDirOf(id, 1); // the id is checked before any git call
      const parents = (await gitMust(['rev-list', '--parents', '-n', '1', '--end-of-options', target])).split(/\s+/).slice(1);
      if (parents.length > 1) return { kind: 'refused', why: 'a merge commit is not reverted automatically' };
      if (parents.length === 0) return { kind: 'refused', why: 'the first commit of the repository has no parent to go back to' };
      // the parent as its own 40-hex sha (assertSha refuses `<sha>^` as a diff base)
      const parent = await revParse(`${target}^`);
      // the target's change undone on live: a three-way merge of live and the target's parent, with the target as the base
      const mt = await git(['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', `--merge-base=${target}`, live, parent]);
      const parts = mt.stdout.split('\0');
      if (mt.code === 1) {
        // <tree>\0<conflicted file>\0…: the names as they are (-z: never C-quoted)
        const files = [...new Set(parts.slice(1).filter((x) => x !== ''))];
        return { kind: 'conflict', files };
      }
      if (mt.code !== 0) throw new Error(`git merge-tree: ${tail(mt.stderr || mt.stdout) || `exit ${mt.code}`}`);
      const tree = (parts[0] ?? '').trim();
      if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error(`git merge-tree: no tree id (${JSON.stringify(tree.slice(0, 60))})`);
      if (tree === await revParse(`${live}^{tree}`)) return { kind: 'noop', why: 'the change is already gone from the live code' };
      const subject = (await gitMust(['log', '-1', '--format=%s', '--end-of-options', target])).replace(/[\r\n]+/g, ' ');
      const sha = await gitMust(['commit-tree', tree, '-p', live, '-F', '-'], { env: REVERTER, input: `Revert "${subject}"\n\n${message}` });
      assertSha(sha, 'commit-tree (revert)');
      // the change directory: created empty (the typecheck writes its check/ there; diff and typecheck read repo.git: no objects dir)
      await mkdir(P.changes, { recursive: true, mode: 0o700 });
      await chmod(P.changes, 0o700);
      await rm(dir, { recursive: true, force: true });
      await mkdir(dir, { recursive: true, mode: 0o700 });
      return { kind: 'ok', sha, changeDir: dir, parent };
    },
    async isAncestor(a, b) {
      assertSha(a, 'ancestor');
      assertSha(b, 'descendant');
      const r = await git(['merge-base', '--is-ancestor', a, b]);
      if (r.code === 0) return true;
      if (r.code === 1) return false;
      throw new Error(`git merge-base --is-ancestor: ${tail(r.stderr) || `exit ${r.code}`}`);
    },

    // ---- step 11 (S11-R3): the held commit replayed onto a moved evolve/main (only inside the owner's approve, under the lock) ----
    async replayHeld({ commit, base, onto, ref }) {
      assertSha(commit, 'replay commit');
      assertSha(base, 'replay base');
      assertSha(onto, 'replay onto');
      const full = fullRef(ref);
      if (await self.resolveRef(ref)) return { ok: false, reason: 'the replay ref exists already' };
      await mkdir(P.changes, { recursive: true, mode: 0o700 });
      await chmod(P.changes, 0o700);
      const wt = join(P.changes, `.replay-${hex(6)}`);
      // the worktree's own git: never --git-dir (that would move repo.git's HEAD and index); -C finds the worktree's .git file
      const wtGit = (args: string[]) => proc('git', [...GIT_SAFE, ...REPLAY_SAFE, '-C', wt, ...args], { env: gitEnv(undefined, REPLAYER), timeoutMs: TIMING.gitMs });
      /** `git diff a b | git patch-id --stable`, the diff as fx.diff makes it (--text: binary content is in the id); a cut diff is never hashed */
      const idOf = async (a: string, b: string): Promise<string | null> => {
        const d = await git(['diff', '--text', '--no-ext-diff', '--no-textconv', '--no-color', '-M', a, b, '--'], { maxBytes: maxDiff });
        if (d.code !== 0) throw new Error(`git diff: ${tail(d.stderr, 200) || `exit ${d.code}`}`);
        return d.truncated ? null : self.patchId(d.stdout);
      };
      let added = false;
      try {
        const add = await git(['worktree', 'add', '--detach', wt, onto]);
        if (add.code !== 0) { log(`replay: git worktree add exited ${add.code}: ${tail(add.stderr, 200)}`); return { ok: false, reason: 'the replay worktree could not be made' }; }
        added = true;
        const pick = await wtGit(['cherry-pick', '--no-edit', '--no-rerere-autoupdate', commit]);
        if (pick.code !== 0) {
          const u = await wtGit(['diff', '--name-only', '--diff-filter=U', '-z']);
          const n = u.code === 0 ? u.stdout.split('\0').filter((x) => x !== '').length : 0;
          await wtGit(['cherry-pick', '--abort']).catch(() => null);
          return { ok: false, reason: n > 0 ? `the cherry-pick conflicts in ${n} file${n === 1 ? '' : 's'}` : `the cherry-pick stopped (exit ${pick.code})` };
        }
        const head = await wtGit(['rev-parse', '--verify', 'HEAD^{commit}']);
        const sha = head.stdout.trim();
        if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha) || sha === onto) return { ok: false, reason: 'the cherry-pick made no commit' };
        if ((await revParse(`${sha}^`)) !== onto) return { ok: false, reason: 'the replayed commit is not on the live commit' };
        const heldPatchId = await idOf(base, commit);
        const replayedPatchId = await idOf(onto, sha);
        if (heldPatchId === null || replayedPatchId === null) return { ok: false, reason: `the diff is larger than ${maxDiff} bytes; no patch id` };
        if (heldPatchId !== replayedPatchId) return { ok: false, reason: 'the replayed patch differs from the approved one (git patch-id)' };
        // create-only (the empty old value): a ref that appeared meanwhile is never overwritten
        const u = await git(['update-ref', full, sha, '']);
        if (u.code !== 0) { log(`replay: git update-ref exited ${u.code}: ${tail(u.stderr, 200)}`); return { ok: false, reason: 'the replay ref could not be written' }; }
        return { ok: true, sha, heldPatchId, replayedPatchId };
      } catch (e) {
        log(`replay: ${msg(e).slice(0, 300)}`);
        return { ok: false, reason: 'the replay could not run' };
      } finally {
        if (added) {
          const rmw = await git(['worktree', 'remove', '--force', '--force', wt]).catch((e: unknown) => ({ code: -1, stderr: msg(e) }));
          if (rmw.code !== 0) log(`replay: git worktree remove exited ${rmw.code}: ${tail(rmw.stderr, 200)}; removed by hand`);
        }
        await rm(wt, { recursive: true, force: true }).catch((e: unknown) => log(`replay: the worktree ${wt} could not be removed: ${msg(e).slice(0, 200)}`));
        const pr = await git(['worktree', 'prune']).catch((e: unknown) => ({ code: -1, stderr: msg(e) }));
        if (pr.code !== 0) log(`replay: git worktree prune exited ${pr.code}: ${tail(pr.stderr, 200)}`);
      }
    },
    async judge(j) {
      return runJudge(j, exec, await workshopCfg());
    },
    async stepReview(prompt) {
      return runStepReviewer(await workshopCfg(), prompt, exec);
    },

    // ---- step 4 (Task 4): the proof check ----
    guardTest: (ref, scripts, serverTests, approve, base, opt) => guardTest(ref, scripts, serverTests, approve, base, opt),
    async baseWithTests(base, cand, paths) {
      assertSha(base, 'proof base');
      assertSha(cand, 'proof candidate');
      if (paths.some((p) => p === '' || p.includes('\0') || p.includes('\n'))) throw new Error('baseWithTests: a path is empty or holds a NUL or a newline');
      // a private index (never repo.git/index); the objects go straight into repo.git (the candidate's are there already)
      await mkdir(P.changes, { recursive: true, mode: 0o700 });
      const idx = join(P.changes, `.proof-index-${hex(6)}`);
      const env = { GIT_INDEX_FILE: idx };
      try {
        await gitMust(['read-tree', base], { env });
        if (paths.length > 0) {
          const want = new Set(paths);
          const ls = await gitMust(['ls-tree', '-r', '-z', '--full-tree', cand, '--', ...paths], { env, maxBytes: 16 * 1024 * 1024 });
          const entries: string[] = [];
          const found = new Set<string>();
          for (const l of ls.split('\0')) {
            if (l === '') continue;
            const m = /^(\d{6}) (blob|commit|tree) ([0-9a-f]{40})\t(.*)$/s.exec(l);
            if (!m) throw new Error(`git ls-tree: unexpected line ${JSON.stringify(l.slice(0, 120))}`);
            if (!want.has(m[4])) continue; // only the exact paths asked for
            if (m[2] !== 'blob') throw new Error(`baseWithTests: ${JSON.stringify(m[4].slice(0, 120))} is a ${m[2]} in the candidate, not a file`);
            // M3: regular files only; a symlink (120000) could point at a product path the base lacks (a structural "fails on base")
            if (m[1] !== '100644' && m[1] !== '100755') throw new Error(`baseWithTests: ${JSON.stringify(m[4].slice(0, 120))} has mode ${m[1]} in the candidate (a symlink?); only regular files are laid on the base`);
            entries.push(`${m[1]} ${m[3]}\t${m[4]}\0`);
            found.add(m[4]);
          }
          // a path the candidate does not hold is left as it is on the base (classifyChange never lists a deleted file)
          if (entries.length) await gitMust(['update-index', '-z', '--index-info'], { env, input: entries.join('') });
        }
        const tree = await gitMust(['write-tree'], { env });
        const sha = await gitMust(['commit-tree', tree, '-p', base, '-F', '-'], { env: { ...env, ...PROVER },
          input: `evolve proof: ${base.slice(0, 12)} with the test files of ${cand.slice(0, 12)}\n\nThe proof check's base-plus-tests tree (S4-R14); never deployed.\n` });
        assertSha(sha, 'commit-tree (proof)');
        return sha;
      } finally {
        await rm(idx, { force: true });
      }
    },
    async injectVacuous({ changeDir, parent, mission }) {
      if (!ID_RE.test(mission)) throw new Error(`invalid mission id ${JSON.stringify(mission)}`);
      const rel = vacuousPath(mission);
      for (const p of [join(changeDir, 'tree', 'web'), join(changeDir, 'tree', 'web', 'scripts')]) {
        if (!(await lstat(p)).isDirectory()) throw new Error('inject-vacuous: web/scripts is not a plain directory in the tree');
      }
      const file = join(changeDir, 'tree', ...rel.split('/'));
      if (await lstat(file).then(() => true, () => false)) throw new Error(`inject-vacuous: ${rel} exists in the tree already`);
      await writeFile(file, VACUOUS_SCRIPT, { flag: 'wx' });
      const sha = await commitTree(changeDir, parent, `evolve: injected vacuous test (axion-evolve once --inject-vacuous)\n\nThe proof check must refuse ${rel}.\n`, INJECTOR);
      if (!sha) throw new Error('inject-vacuous: the file produced no change');
      return sha;
    },
    // ---- step 4 (Task 5): the replay benchmark (bench.ts) ----
    async benchTasks() {
      const file = o.benchTasksFile ?? new URL('../bench/tasks.json', import.meta.url);
      return JSON.parse(await readFile(file, 'utf8')) as unknown;
    },
    async benchTasksOld(k) {
      if (!Number.isInteger(k) || k < 1 || k > 99) throw new Error('invalid old task set version');
      return readOldTaskSet(o.benchOldFile ? o.benchOldFile(k) : new URL(`../bench/tasks-v${k}.json`, import.meta.url));
    },
    async benchReserve() {
      return readOldTaskSet(o.reserveFile ?? new URL('../bench/reserve.json', import.meta.url));
    },
    async benchReserveOld(k) {
      if (!Number.isInteger(k) || k < 1 || k > 99) throw new Error('invalid old reserve version');
      return readOldTaskSet(o.reserveOldFile ? o.reserveOldFile(k) : new URL(`../bench/reserve-v${k}.json`, import.meta.url));
    },
    // ---- step 16 (S16-R3): a build-pool step's pool file ----
    async stepPool(n) {
      if (!Number.isInteger(n) || n < 1 || n > 9999) throw new Error('invalid step number');
      let bytes: Buffer;
      try { bytes = await readFile(join(P.root, 'steps', String(n), 'pool.json')); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        // final review M8: an IO error (EIO, EACCES, ...) says nothing of the file's content: marked `transient`, so screening waits and reads again
        throw Object.assign(new Error('the step pool file cannot be read'), { transient: true });
      }
      // one read: the hash and the parse are of the same bytes; a parse error would quote the file, so the text is fixed
      let raw: unknown;
      try { raw = JSON.parse(bytes.toString('utf8')) as unknown; } catch { throw new Error('the step pool file is not valid JSON'); }
      return { raw, sha256: createHash('sha256').update(bytes).digest('hex') };
    },
    async benchPrepare({ run, task, base, revertPatch, drop }) {
      if (!RUN_ID_RE.test(run) || !TASK_ID_RE.test(task)) throw new Error(`invalid bench run or task id ${JSON.stringify(`${run}/${task}`).slice(0, 120)}`);
      assertSha(base, 'bench base');
      for (const p of drop) if (!isTestPath(p)) throw new Error(`not a judge test path: ${JSON.stringify(p).slice(0, 200)}`);
      await mkdir(benchRoot, { recursive: true, mode: 0o700 });
      await chmod(benchRoot, 0o700);
      const dir = join(benchRoot, run, task);
      await rm(dir, { recursive: true, force: true });
      await mkdir(join(dir, 'tree'), { recursive: true, mode: 0o700 });
      await chmod(join(benchRoot, run), 0o700);
      await mkdir(join(dir, 'objects'), { recursive: true, mode: 0o700 });
      // the prepared commit (C8), in the scratch objects: base, the revert (index only), the test files of `drop` and
      // BENCH_DROP_PATHS removed (web/docs/: the past missions' fixes are described there, S4-R26; evolve/bench/; m3:
      // evolve/e2e-scripts.txt, which names the judge scripts)
      const tree = join(dir, 'tree');
      const lit = { GIT_LITERAL_PATHSPECS: '1' };
      await gitMust(['read-tree', base], { changeDir: dir, tree });
      if (revertPatch.trim() !== '') await gitMust(['apply', '--cached', '--binary', '-'], { changeDir: dir, tree, input: revertPatch });
      await gitMust(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...drop, ...BENCH_DROP_PATHS], { changeDir: dir, tree, env: lit });
      const t = await gitMust(['write-tree'], { changeDir: dir, tree });
      const sha = await gitMust(['commit-tree', t, '-p', base, '-F', '-'], { changeDir: dir, env: AUTHOR,
        input: `bench ${run}: ${task} prepared (the revert applied; the judge files, web/docs/, evolve/bench/ and evolve/e2e-scripts.txt removed)\n` });
      assertSha(sha, 'commit-tree (bench prepare)');
      const tar = join(dir, 'tree.tar');
      try {
        await gitMust(['archive', '--format=tar', '-o', tar, sha], { changeDir: dir });
        await must('tar', ['-x', '--no-same-owner', '-f', tar, '-C', tree], { timeoutMs: TIMING.gitMs });
      } finally { await rm(tar, { force: true }); }
      await must('chown', ['-R', '-h', await workerIds(), tree], { timeoutMs: TIMING.gitMs });
      return { changeDir: dir, sha };
    },
    async benchJudgeCommit({ changeDir, parent, files, remove, message }) {
      assertSha(parent, 'judge parent');
      for (const p of remove) {
        if (!isTestPath(p) && !BENCH_DROP_PATHS.includes(p)) throw new Error(`not a path a bench tree removes: ${JSON.stringify(p).slice(0, 200)}`);
      }
      // directly in repo.git (after importObjects): a fresh index of its own, the judge files' blobs written there
      const env = { GIT_INDEX_FILE: join(changeDir, 'judge-index'), GIT_LITERAL_PATHSPECS: '1' };
      await rm(env.GIT_INDEX_FILE, { force: true });
      await gitMust(['read-tree', parent], { env });
      // S4-R34: every file at or under a removed path goes first (bare repo: ls-tree lists them; an --index-info entry of mode 0
      // removes one from the index)
      if (remove.length > 0) {
        const r = await git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', parent, '--', ...remove], { env });
        if (r.code !== 0) throw new Error(`git ls-tree (bench judge): ${tail(r.stderr) || `exit ${r.code}`}`);
        const gone = r.stdout.split('\0').filter((x) => x !== '');
        if (gone.length > 0) await gitMust(['update-index', '-z', '--index-info'], { env, input: gone.map((x) => `0 ${'0'.repeat(40)}\t${x}\0`).join('') });
      }
      for (const [path, content] of Object.entries(files)) {
        if (!isTestPath(path)) throw new Error(`not a judge test path: ${JSON.stringify(path).slice(0, 200)}`);
        const blob = await gitMust(['hash-object', '-w', '--stdin'], { env, input: content });
        assertSha(blob, 'hash-object');
        // --replace: a file, symlink or directory the engineer left at that path (or a file at one of its parents) gives way
        await gitMust(['update-index', '--add', '--replace', '--cacheinfo', `100644,${blob},${path}`], { env });
      }
      const t = await gitMust(['write-tree'], { env });
      const sha = await gitMust(['commit-tree', t, '-p', parent, '-F', '-'], { env: { ...env, ...AUTHOR }, input: message });
      assertSha(sha, 'commit-tree (bench judge)');
      await rm(env.GIT_INDEX_FILE, { force: true });
      return sha;
    },
    async benchRemove(r) {
      if (!r) {
        // m4: and every incoming/evolve-bench-* ref a killed run left (only ever called under runner.lock: no run is going on)
        await removeBenchRefs();
        if (!existsSync(benchRoot)) return;
        for (const e of await readdir(benchRoot)) await rm(join(benchRoot, e), { recursive: true, force: true });
        return;
      }
      if (!RUN_ID_RE.test(r.run) || (r.task !== undefined && !TASK_ID_RE.test(r.task))) throw new Error(`invalid bench run or task id ${JSON.stringify(r).slice(0, 120)}`);
      await rm(r.task === undefined ? join(benchRoot, r.run) : join(benchRoot, r.run, r.task), { recursive: true, force: true });
    },
  };
  return self;
}
