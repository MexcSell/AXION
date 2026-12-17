// The runner's constants (evolution step 2): caps, kill switches, the agents that act, and every host path it uses.
// Caps (plan Global Constraints): attempts per change 3; engineer wall time 30 min per attempt; reviewer 5 min; changes
// per UTC day 48 (owner 2026-11-30; was 12); 2 consecutive rolled-back changes → the runner writes PAUSED and stops claiming. Step 3: the ceilings
// (CEILINGS) that Settings › Evolution may only tighten (limits.ts), and the quota pause (QUOTA).
// Root: AXION_GUARD_ROOT (default /srv/axion-evolve), the same variable the Guard reads, so a trial root moves both.

import { isAbsolute, join } from 'node:path';

/**
 * Evolution step 3 (C2): the host ceilings. Settings › Evolution (the DB) can only tighten them: every stored number is min()'d with
 * its ceiling here. `EVOLVE_LIMITS.*.max` in shared/contracts/src/evolve-loop.ts equals these (server/test/evolve3-api.test.ts).
 */
export const CEILINGS = {
  changesPerDay: 48, // owner 2026-11-30: raised from 12 to 48
  wallMinutes: 45,
  engineerMinutes: 30,
  rollbacksToPause: 2,
} as const;

/** the runner's caps; the ones Settings › Evolution can tighten derive from CEILINGS (single source) */
export const CAPS = {
  attempts: 3,
  engineerMs: CEILINGS.engineerMinutes * 60_000,
  reviewerMs: 5 * 60_000,
  changesPerDay: CEILINGS.changesPerDay,
  rollbacksToPause: CEILINGS.rollbacksToPause,
} as const;

/**
 * Evolution step 3 (B8): Claude 1's usage limit. A run that hits it writes QUOTA-PAUSE.json until the time the CLI names (or
 * now + defaultMs), clamped to [now + minMs, now + maxMs]; the mission is requeued, at most maxRequeues times.
 */
export const QUOTA = { defaultMs: 60 * 60_000, minMs: 5 * 60_000, maxMs: 6 * 60 * 60_000, maxRequeues: 3 } as const;

/**
 * Evolution step 3 (S1): the GM's idea call (host ceilings, Global Constraints). At most one idea per tick, one idea call per
 * `everyMs` under `run` (`once` ignores the cadence, G5); the idea call (Workshop, read-only) and the judge each have a wall
 * cap. `recentDays`: how far back a rolled-back, rejected, failed or reverted mission blocks a similar idea.
 */
export const IDEAS = { perTick: 1, everyMs: 30 * 60_000, ideaMs: 10 * 60_000, judgeMs: 5 * 60_000, recentDays: 14 } as const;

/**
 * Evolution step 5 (S5-R3, S5-R5, D8): the attacker and its referee (attack.ts). One attacker run per attempt (10 min wall), at most
 * `maxFiles` attack files, at most one referee call (2 min, no tools) per failing file; a failure tail of at most `tailChars`; the
 * attack file quoted in the engineer's feedback cut to `feedbackFileChars`. The brake: more than `brakeMax` invalid or error
 * outcomes among the last `brakeWindow` attacked attempts turns the Attacker off. The status counts cover `countDays`.
 */
export const ATTACK_LIMITS = {
  attackerMs: 600_000,
  refereeMs: 120_000,
  maxFiles: 3,
  /** --inject-defect: candidate lines tried (each planted commit type-checked; the first that compiles is attacked) */
  plantTries: 5,
  tailChars: 2_000,
  feedbackFileChars: 6_000,
  /** the change's diff in the attacker's and the referee's prompts (a larger one is cut, and the prompt says so) */
  promptDiffChars: 200_000,
  brakeWindow: 10,
  brakeMax: 6,
  countDays: 7,
} as const;

/**
 * Evolution step 6 (S6-R3, S6-R6, S6-R12, S6-R13): the outcome check (outcome.ts). `slowRatio`/`slowMinMs`: rule 2 needs the candidate
 * median at least this many times the base median and this many ms above it (JOURNEY_SLOW_MIN_MS raises the ms for one journey); `brokenCandFails`: rule 1 needs this many failed candidate
 * runs; `consoleRuns`/`consoleExtra`: rule 3 needs a new signature in this many candidate runs and this many more console errors in
 * total; `chatDrop`: rule 4 needs the candidate score this far below the base. `personaAbPerDay`: persona A/B runs per UTC day (the
 * daily chat check is on top); `answerMs`: one GM answer's wait; the brake: more than `brakeMax` errors among the newest `brakeWindow`
 * counted measurements turns the outcome check off; `guardBusyMaxMs`: how long a measurement waits for a busy Guard. The chat alert
 * fires below `chatAlertScore` or at `chatAlertFails` failed answers. The series keeps `seriesDays` days, the status counts `countDays`.
 */
export const OUTCOME_LIMITS = {
  personaAbPerDay: 4,
  answerMs: 90_000,
  brakeWindow: 8,
  brakeMax: 4,
  guardBusyMaxMs: 30 * 60_000,
  slowRatio: 1.3,
  slowMinMs: 300,
  brokenCandFails: 2,
  consoleRuns: 2,
  consoleExtra: 2,
  chatDrop: 1.0,
  chatAlertScore: 3.0,
  chatAlertFails: 3,
  seriesDays: 30,
  countDays: 7,
} as const;

/**
 * S6-R13: the design values of the thresholds that decide `reverted`. The A/A calibration may raise `OUTCOME_LIMITS` above them,
 * never below (a false revert costs a good change). outcome.ts also clamps whatever limits it is given up to these.
 */
export const OUTCOME_FLOOR = {
  slowRatio: 1.3,
  slowMinMs: 300,
  brokenCandFails: 2,
  consoleRuns: 2,
  consoleExtra: 2,
  chatDrop: 1.0,
} as const;

/**
 * S6-R19 (A/A calibration 2026-12-01, step6-evidence/aa-*.json): rule 2's `slowMinMs` raised for one journey. gm-chat's ready time is
 * bimodal (about 1260-1350 ms or 1730-1750 ms, a gap up to about 490 ms, cause not found), so with 3 runs a side an A/A run can put
 * every base run in the fast mode and every candidate run in the slow one: 1324 -> 1749 ms (1.32x, +425 ms) reverted live against
 * itself. 750 ms sits above the widest gap. The other six journeys peaked at +44 ms and keep the design values. outcome.ts takes the
 * larger of this and the effective `slowMinMs`, so it can only raise. Cost: a gm-chat send slowdown under 750 ms stays live.
 */
export const JOURNEY_SLOW_MIN_MS: Readonly<Record<string, number>> = { 'gm-chat': 750 };

/** S6-R3 (§4.5): a change that touches one of these is a chat change: its measurement runs the personas (a trailing `/**` is a prefix) */
export const CHAT_PATHS = [
  'server/src/conversations/**',
  'server/src/cloud/**',
  'web/src/features/chat/**',
  'shared/contracts/src/conversations.ts',
] as const;

export const TIMING = {
  /** the service polls for work (and for a lifted kill switch) this often */
  pollMs: 30_000,
  /** the Guard answered busy (exit 4): wait, then deploy again, for at most busyMaxMs */
  busyWaitMs: 60_000,
  busyMaxMs: 30 * 60_000,
  /** step 11 (S11-R2): an approve waiting for the runner lock retries this often; its marker counts for this long (a dead pid never counts) */
  approvePollMs: 5_000,
  approveNoteMs: 5 * 60_000,
  approveMarkerMaxMs: 3 * 60 * 60_000,
  /** while the Guard deploys: how often history.jsonl is read for step lines to mirror */
  mirrorMs: 3_000,
  /** at start: how long to wait for a Guard deploy a previous runner left running before reconciling it */
  reconcileMaxMs: 3 * 60 * 60_000,
  missionCliMs: 120_000,
  typecheckMs: 10 * 60_000,
  /** backstop for one `axion-guard deploy` (build 45 + checks 30 + backup 30 + migrate 15 + watch 10 min + boot/smoke) */
  deployMs: 4 * 60 * 60_000,
  gitMs: 10 * 60_000,
} as const;

/** lines of a failing log (typecheck, Guard reason) fed back to the engineer's next attempt */
export const FEEDBACK_LINES = 80;
/** a larger `git diff --text` is not gated (fail closed: it cannot be scanned whole) */
export const MAX_DIFF_BYTES = 8 * 1024 * 1024;
/** runner-history.jsonl keeps the newest this many lines */
export const HISTORY_KEEP = 1000;
/** step 6 (S6-P4): outcomes.jsonl keeps the newest this many lines (the brake, the persona cap, the 7-day counts, the 30-day series) */
export const OUTCOMES_KEEP = 3000;

/** progress `by` ids (the AXION agents that act on an improve mission) */
export const AGENTS = { gm: 'gm', engineer: 'web-dev-01', reviewer: 'tester-01', release: 'release-01' } as const;

/** the Guard's CLI (installed by install.sh; runs the Guard's own copy) */
export const GUARD_BIN = '/usr/local/bin/axion-guard';
/** the OS user whose uid:gid the mission CLI container runs as (peer auth on the DB socket) */
export const DB_USER = 'axion';
/**
 * R31: the non-login system user (install.sh step 1) the Workshop runs, the typecheck and the exported tree's ownership use.
 * Its uid:gid is looked up at run time (`id -u/-g`), never hard-coded, and refused when it is 0 or resolves to an account
 * with a login shell (uid 1000 is the login user thomas on this host: its processes could read the Workshop's environ).
 */
export const WORKER_USER = 'axion-ws';
export const SOCKET_DIR = '/var/run/postgresql';
/** git ref prefix of the commits handed to the Guard: incoming/evolve-<mission>-a<n> */
export const REF_PREFIX = 'incoming/evolve-';
/** step 11 (S11-R3): a change's ref without its replay suffix (`…-a<n>-r<k>` → `…-a<n>`): the same held change however often approve replayed it */
export const changeRefOf = (ref: string | undefined) => (ref ?? '').replace(/(-a\d{1,2})-r\d{1,3}$/, '$1');
/** container names the runner owns (the startup sweep removes leftovers of a killed runner) */
export const CONTAINER_PREFIXES = ['axion-workshop-', 'axion-evolve-tc-', 'axion-evolve-cli-'] as const;
/** the containers that run agent work (the Workshop runs hold TOKEN1): removed on a stop signal and by ExecStopPost */
export const WORKER_PREFIXES = ['axion-workshop-', 'axion-evolve-tc-'] as const;
/** the Guard's output while the runner waits for it: <root>/runner-guard/<sha12>-<hex>.log (a file, never a pipe) */
export const GUARD_LOG_DIR = 'runner-guard';
/** M8: <root>/runner-cli/cli-<hex>.env: the mission CLI's DATABASE_URL (from secrets/live.env), one file per call, mode 600 */
export const CLI_ENV_DIR = 'runner-cli';

export type RunnerPaths = {
  root: string;
  paused: string;
  lock: string;
  history: string;
  /** R41: <root>/went-live.jsonl: {mission, commit} of every change that went live; append-only, never trimmed, mode 600 */
  wentLive: string;
  /** the change trees: <changes>/<mission>/a<n>/{tree,objects,index,check} (NOT <root>/work: the Guard sweeps that) */
  changes: string;
  secretsDir: string;
  workshopEnv: string;
  repo: string;
  guardHistory: string;
  guardLock: string;
  guardCommitFile: string;
  /** step 3: <root>/QUOTA-PAUSE.json {until, reason}: the quota pause (B8); removed when it ends or by `axion-evolve resume` */
  quota: string;
  /** step 11 (S11-R2): <root>/APPROVE-WAITING {mission, pid, since}: an `axion-evolve approve` waits for the runner lock; the runner yields (mode 600) */
  approveWaiting: string;
  /** step 3: <root>/churn.jsonl: anti-churn entries (rejected, rolled back, reverted changes); append-only, never trimmed, mode 600 */
  churn: string;
  /** step 3: <root>/scorecard.json: the last scorecard payload the runner synced (host evidence), mode 600 */
  scorecard: string;
  /** step 6 (S6-P4): <root>/outcomes.jsonl: the outcome check's records (OutcomeRecord); append-only, the newest OUTCOMES_KEEP lines, mode 600 */
  outcomes: string;
  /** step 16 (S16-R7): <root>/github-repo: the GitHub `owner/name` of the controller's origin remote, one line, mode 644; written by install.sh (absent when the remote is not a GitHub one); F6 `release` reads it */
  githubRepo: string;
};

export function runnerPaths(env: Record<string, string | undefined> = process.env): RunnerPaths {
  const v = env.AXION_GUARD_ROOT?.trim();
  const root = v ? v : '/srv/axion-evolve';
  if (!isAbsolute(root)) throw new Error(`AXION_GUARD_ROOT must be an absolute path, got ${root}`);
  return {
    root,
    paused: join(root, 'PAUSED'),
    lock: join(root, 'runner.lock'),
    history: join(root, 'runner-history.jsonl'),
    wentLive: join(root, 'went-live.jsonl'),
    changes: join(root, 'changes'),
    secretsDir: join(root, 'secrets'),
    workshopEnv: join(root, 'secrets', 'workshop.env'),
    repo: join(root, 'repo.git'),
    guardHistory: join(root, 'history.jsonl'),
    guardLock: join(root, 'guard.lock'),
    guardCommitFile: join(root, 'guard', 'INSTALLED_COMMIT'),
    quota: join(root, 'QUOTA-PAUSE.json'),
    approveWaiting: join(root, 'APPROVE-WAITING'),
    churn: join(root, 'churn.jsonl'),
    scorecard: join(root, 'scorecard.json'),
    outcomes: join(root, 'outcomes.jsonl'),
    githubRepo: join(root, 'github-repo'),
  };
}
