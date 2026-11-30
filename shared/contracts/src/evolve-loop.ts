/**
 * Evolution step 3 (the autonomous loop): Settings › Evolution, the runner's status and the scorecard (admin API /evolve/*).
 * Protected (evolve/protected.txt, R32): the kill switch and the limits the host runner trusts. The host ceilings live in
 * evolve/runner/config.ts (`CEILINGS`); every `max` here equals its ceiling (pinned by server/test/evolve3-api.test.ts), and the
 * runner min()s every stored number with its ceiling anyway, so the database can only tighten.
 */
export const EVOLVE_LIMITS = {
  changesPerDay: { min: 1, max: 48, default: 48 }, // owner 2026-11-30: was 12
  wallMinutes: { min: 10, max: 45, default: 45 },
  engineerMinutes: { min: 5, max: 30, default: 30 },
  rollbacksToPause: { min: 1, max: 2, default: 2 },
} as const;
export type EvolveLimitKey = keyof typeof EVOLVE_LIMITS;
/**
 * Step 4 (S4-R11): self-improvement cycles per UTC day. Its own constant: the default (1) is below the ceiling (2), unlike EVOLVE_LIMITS,
 * whose defaults are the ceilings. The host copy is BENCH_CYCLES_CEILING in evolve/runner/limits.ts (pinned equal by evolve4-strategy-store.test.ts).
 */
export const EVOLVE_BENCH_CYCLES = { min: 0, max: 2, default: 1 } as const;
/** One pause-reason cap everywhere: the API, the DB check, the CLI and the runner. */
export const EVOLVE_PAUSE_REASON_MAX = 200;
/** The outcomes a scorecard row can record (the evolve_changes check). */
export const EVOLVE_OUTCOMES = ['live', 'rejected', 'rolled_back', 'needs_owner', 'reverted'] as const;
export type EvolveOutcome = (typeof EVOLVE_OUTCOMES)[number];
/** Who asked for a change: the owner (no origin on the mission), the GM's idea, or a thumbs-down revert. Set only by the protected CLI. */
export const EVOLVE_ORIGINS = ['owner', 'idea', 'revert'] as const;
export type EvolveOrigin = (typeof EVOLVE_ORIGINS)[number];
export type EvolveVote = 'up' | 'down';
/**
 * Step 5 (S5-R11): the outcome of one attempt's attack. `skipped`: no attack ran (the Attacker off, a revert, an injected run, a test-only
 * or held change); `missed`: only `once --inject-defect` (the planted defect was not found).
 */
export const EVOLVE_ATTACK_OUTCOMES = ['survived', 'defect', 'invalid', 'error', 'skipped', 'missed'] as const;
export type EvolveAttackOutcome = (typeof EVOLVE_ATTACK_OUTCOMES)[number];
/** Step 5 (S5-R12): the attack record of the last attacked attempt on the mission (presentation.evolve.attack; EvolveInfo in web/src/data/types.ts). */
export interface EvolveAttack {
  outcome: EvolveAttackOutcome;
  /** attack files written: 0..3 normally; more on a void attack (the CLI accepts up to 999) */
  files: number;
  /** files the referee judged a defect */
  found: number;
  /** files that were invalid (flagged, judged invalid, or a void run) */
  invalid: number;
  /** S5-R13: the attempt (1..3) this attack belongs to; absent from a record written before S5-R13 */
  attempt?: number;
}

export interface EvolveSettings {
  changesPerDay: number; wallMinutes: number; engineerMinutes: number; rollbacksToPause: number;
  ideasEnabled: boolean; paused: boolean;
  pauseReason: string | null;
  /** step 4: the self-improvement cycle (off by default, S4-R9) */
  selfImproveEnabled: boolean;
  /** step 4: self-improvement cycles per UTC day, within EVOLVE_BENCH_CYCLES (S4-R11) */
  benchCyclesPerDay: number;
  /** step 4: the last rollback of the active strategy; no promotion within 24 h of it (S4-R7) */
  lastRollbackAt: string | null;
  /** step 5: the Attacker switch (off by default, S5-R7; the runner's invalid-rate brake turns it off, S5-R5) */
  attackerEnabled: boolean;
  /** null while no settings row exists (the defaults) */
  updatedAt: string | null;
  /** the user id of the administrator who last changed them */
  updatedBy: string | null;
}
/** PUT /evolve/settings: any subset; every number within EVOLVE_LIMITS (benchCyclesPerDay within EVOLVE_BENCH_CYCLES). Pause is its own route. */
export type EvolveSettingsPatch = Partial<Pick<EvolveSettings, EvolveLimitKey | 'ideasEnabled' | 'selfImproveEnabled' | 'benchCyclesPerDay' | 'attackerEnabled'>>;

/** What the host runner last reported (copied in by its sync). */
export interface EvolveRunnerStatus {
  at: string;
  /** why the runner is paused (host PAUSED file, quota, run halt, Settings), or null */
  paused: string | null;
  /** the quota pause lasts until then */
  quotaUntil: string | null;
  /** rolled-back changes in a row */
  streak: number;
  changesToday: number;
  /** the limits in force: the settings min()'d with the host ceilings */
  limits: { changesPerDay: number; wallMinutes: number; engineerMinutes: number; rollbacksToPause: number; ideasEnabled: boolean };
  /** areas (top directories) that ideas may not touch (anti-churn) */
  blockedAreas: string[];
  lastIdeaAt: string | null;
  /**
   * step 5: attack outcomes of the attempts in the last 7 days, from the runner's recent history (injected runs left out). Optional: an
   * older runner's status has none
   */
  attacks?: { survived: number; defect: number; invalid: number; error: number; sinceDays: 7 };
}

export interface EvolveSettingsDto { settings: EvolveSettings; limits: typeof EVOLVE_LIMITS; runner: EvolveRunnerStatus | null }

export interface EvolveChangeDto {
  commit: string; at: string; outcome: string;
  failedStep: string | null;
  mission: string | null;
  title: string | null;
  /** the mission owner's name */
  owner: string | null;
  origin: EvolveOrigin | null;
  testsPassed: number | null;
  rollbackSeconds: number | null;
  /** the viewer's own vote on this change */
  thumb: EvolveVote | null;
  /** the revert mission filed for this commit */
  revert: { mission: string } | null;
  canVote: boolean;
  /**
   * step 5 (P4): the attack record of the mission, when the row is the mission's current change (its commit). `attempt` is the record's own
   * attempt (S5-R13), else the mission's attempt number; null when neither is a valid attempt (never 0). Null for an older change of the
   * mission, or when the mission has no attack record
   */
  attack: (Omit<EvolveAttack, 'attempt'> & { attempt: number | null }) | null;
}

export interface EvolveScorecardDto {
  days: number;
  /** one entry per UTC day of the window, oldest first, today last */
  perDay: { day: string; live: number; rolledBack: number; rejected: number; needsOwner: number }[];
  rollback: { count: number; medianS: number | null; maxS: number | null };
  tests: { at: string; passed: number }[];
  /** live / (live + rolled back + rejected) over the last 7 days; null when there were none */
  liveRate7d: number | null;
  thumbs: { up: number; down: number };
  /** the newest 20 */
  changes: EvolveChangeDto[];
  runner: EvolveRunnerStatus | null;
}

// ---- step 4: the versioned strategy and the replay benchmark (migration 0067)

/** A strategy slot (engineer or idea guidance) holds at most this many characters (S4-R3). */
export const STRATEGY_SLOT_MAX = 4000;
export const STRATEGY_STATES = ['candidate', 'active', 'refused', 'retired'] as const;
export type StrategyState = (typeof STRATEGY_STATES)[number];
export const BENCH_SPLITS = ['train', 'holdout'] as const;
export type BenchSplit = (typeof BENCH_SPLITS)[number];
export const BENCH_RUN_STATES = ['running', 'done', 'stopped', 'error'] as const;
export type BenchRunState = (typeof BENCH_RUN_STATES)[number];
export const BENCH_PURPOSES = ['cycle', 'manual'] as const;
export type BenchPurpose = (typeof BENCH_PURPOSES)[number];

/**
 * The bench scores recorded with a decision (`strategy-decide`): the candidate's own aggregates only, never per-task holdout results (§6.5).
 * Holdout is null when the train check refused the candidate first (the holdouts run only after it passes).
 */
export interface StrategyBench {
  benchBase: string;
  trainSolved: number; trainTotal: number;
  holdoutSolved: number | null; holdoutTotal: number | null;
  /** the candidate's engineer time over the runs of the decision */
  engineerSeconds: number;
  /** the bench runs the decision used (the candidate's and the active's) */
  runIds: string[];
}

export interface StrategyDto {
  version: number;
  parentVersion: number | null;
  engineerGuidance: string;
  ideaGuidance: string;
  rationale: string;
  /** 'seed', 'gm', or the user id of an administrator */
  proposedBy: string;
  state: StrategyState;
  createdAt: string;
  decidedAt: string | null;
  decisionReason: string | null;
  bench: StrategyBench | null;
  /** S4-R17: a rollback may pick it (it was active before: the seed or a retired version; never the active one itself) */
  canActivate: boolean;
}

export interface BenchResultDto {
  taskId: string;
  solved: boolean;
  /** where an unsolved task stopped (e.g. 'gates', 'judge'), or null */
  failedStep: string | null;
  engineerSeconds: number;
  filesChanged: number;
}

export interface BenchRunDto {
  id: string;
  strategyVersion: number;
  split: BenchSplit;
  benchBase: string;
  state: BenchRunState;
  purpose: BenchPurpose;
  solved: number;
  total: number;
  engineerSeconds: number;
  startedAt: string;
  endedAt: string | null;
  /** per task, for train runs only; null for a holdout run (one aggregate number, §6.5) */
  results: BenchResultDto[] | null;
}

/** POST /evolve/strategies/:version/activate (the rollback) */
export interface StrategyActivateDto { strategy: StrategyDto }
