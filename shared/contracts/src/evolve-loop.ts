/**
 * Evolution step 3 (the autonomous loop): Settings › Evolution, the runner's status and the scorecard (admin API /evolve/*).
 * Protected (evolve/protected.txt, R32): the kill switch and the limits the host runner trusts. The host ceilings live in
 * evolve/runner/config.ts (`CEILINGS`); every `max` here equals its ceiling (pinned by server/test/evolve3-api.test.ts), and the
 * runner min()s every stored number with its ceiling anyway, so the database can only tighten.
 */
/** Step 9 (S9-R1): a stored 0 means no limit (for the four limits below, `benchCyclesPerDay` and `benchWeeklyMinutes`); it lifts the host ceiling too. */
export const EVOLVE_NO_LIMIT = 0;
export const EVOLVE_LIMITS = {
  changesPerDay: { min: 0, max: 48, default: 48 }, // owner 2026-11-30: was 12
  wallMinutes: { min: 0, max: 45, default: 45 },
  engineerMinutes: { min: 0, max: 30, default: 30 },
  rollbacksToPause: { min: 0, max: 2, default: 2 },
} as const;
/** Step 9: `min` above is 0 (no limit); a value between 0 and these is refused, so a limit is either off or in its old range [EVOLVE_LIMIT_MINS..max]. */
export const EVOLVE_LIMIT_MINS = { changesPerDay: 1, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1 } as const;
export type EvolveLimitKey = keyof typeof EVOLVE_LIMITS;
/**
 * Step 4 (S4-R11): self-improvement cycles per UTC day; step 9 (S9-R1): up to 20, 0 = no limit. Its own constant: the default (1) is below the ceiling (20), unlike EVOLVE_LIMITS,
 * whose defaults are the ceilings. The host copy is BENCH_CYCLES_CEILING in evolve/runner/limits.ts (pinned equal by evolve4-strategy-store.test.ts).
 */
export const EVOLVE_BENCH_CYCLES = { min: 0, max: 20, default: 1 } as const;
/** Step 9 (S9-R6): the weekly bench budget in engineer minutes: 0 (no limit) or min..max (a week); the default is the host's old 240. Step 14 (S14-R7, M2): the minimum is 120 (60 before), at least the runner's cycle reserve (110). */
export const EVOLVE_BENCH_WEEKLY = { min: 120, max: 10080, default: 240 } as const;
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

/**
 * Step 6 (S6-R1): what the outcome check decided about a live change. `skipped`: the check did not run for the change (the reason says why);
 * `error`: the measurement failed, the change is kept (S6-R3).
 */
export const EVOLVE_VERDICTS = ['kept', 'reverted', 'skipped', 'error'] as const;
export type EvolveVerdict = (typeof EVOLVE_VERDICTS)[number];
/** The rule that reverted a change (the verdict rule of evolve/runner/outcome.ts). */
export const EVOLVE_OUTCOME_RULES = ['broken', 'slower', 'console', 'chat'] as const;
export type EvolveOutcomeRule = (typeof EVOLVE_OUTCOME_RULES)[number];
/** The outcome demos (S6-R11): a planted slowdown, a planted chat break. */
export const EVOLVE_OUTCOME_DEMOS = ['slowdown', 'chat-break'] as const;
export type EvolveOutcomeDemo = (typeof EVOLVE_OUTCOME_DEMOS)[number];
/** `file --origin revert --by-system evolve-outcome --why`: the rule that decided, or `demo`. */
export const EVOLVE_REVERT_WHY = [...EVOLVE_OUTCOME_RULES, 'demo'] as const;
export type EvolveRevertWhy = (typeof EVOLVE_REVERT_WHY)[number];
/**
 * Step 6: the caps of the outcome record and of the chat status the host runner syncs. The three text caps equal MEASURE_BOUNDS of
 * evolve/guard/measure-types.ts (the server image has no evolve/ directory; evolve6-outcome-api.test.ts pins them equal).
 */
export const EVOLVE_CHAT_BOUNDS = { question: 300, answer: 600, why: 200, persona: 40, answers: 9, series: 30 } as const;
/** Step 6: caps of the outcome record the mission carries (the CLI cuts or refuses beyond them). */
export const EVOLVE_OUTCOME_BOUNDS = { reason: 300, journey: 60, numbers: 40, numberKey: 40 } as const;
/** Step 6 (S6-P3): the outcome record of a live change (presentation.evolve.outcome; EvolveInfo in web/src/data/types.ts). */
export interface EvolveOutcomeRecord {
  verdict: EvolveVerdict;
  reason: string;
  /** the rule that reverted the change (`reverted` only) */
  rule?: EvolveOutcomeRule;
  /** the journey that decided the verdict */
  journey?: string;
  /** the deciding numbers (a tooltip) */
  numbers?: Record<string, number>;
  /** the measurement ran a persona A/B run */
  personas?: boolean;
  /** a chat change measured without personas because the day's cap was used up */
  personasSkipped?: 'cap';
  /** the outcome demo (S6-R11) this change was */
  demo?: EvolveOutcomeDemo;
  /** the revert filed for it, when the runner knew it at the time of writing (the scorecard's `revert` always has it) */
  revert?: { mission: string };
  at: string;
}
/** One judged answer of the daily chat check (the runner redacts and bounds the text before it syncs). */
export interface EvolveChatAnswer { persona: string; turn: number; question: string; answer: string; score: number | null; failed: boolean; why: string }

export interface EvolveSettings {
  changesPerDay: number; wallMinutes: number; engineerMinutes: number; rollbacksToPause: number;
  ideasEnabled: boolean; paused: boolean;
  pauseReason: string | null;
  /** step 4: the self-improvement cycle (off by default, S4-R9) */
  selfImproveEnabled: boolean;
  /** step 4: self-improvement cycles per UTC day, within EVOLVE_BENCH_CYCLES (S4-R11) */
  benchCyclesPerDay: number;
  /** step 9: the weekly bench budget in engineer minutes, 0 = no limit (EVOLVE_BENCH_WEEKLY, S9-R6) */
  benchWeeklyMinutes: number;
  /** step 4: the last rollback of the active strategy; no promotion within 24 h of it (S4-R7) */
  lastRollbackAt: string | null;
  /** step 5: the Attacker switch (off by default, S5-R7; the runner's invalid-rate brake turns it off, S5-R5) */
  attackerEnabled: boolean;
  /** step 6: the Outcome check switch (off by default, S6-R7; the runner's error-rate brake turns it off, S6-R6) */
  outcomeEnabled: boolean;
  /** step 6: the daily Chat check switch (off by default, S6-R7) */
  chatCheckEnabled: boolean;
  /** null while no settings row exists (the defaults) */
  updatedAt: string | null;
  /** the user id of the administrator who last changed them */
  updatedBy: string | null;
}
/** PUT /evolve/settings: any subset; every number 0 (no limit) or within EVOLVE_LIMITS (benchCyclesPerDay within EVOLVE_BENCH_CYCLES, benchWeeklyMinutes within EVOLVE_BENCH_WEEKLY). Pause is its own route. */
export type EvolveSettingsPatch = Partial<Pick<EvolveSettings, EvolveLimitKey | 'ideasEnabled' | 'selfImproveEnabled' | 'benchCyclesPerDay' | 'benchWeeklyMinutes' | 'attackerEnabled' | 'outcomeEnabled' | 'chatCheckEnabled'>>;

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
  /** step 6: outcome verdicts of the changes of the last 7 days, from the runner's durable outcome log (demos left out). Optional: an older runner's status has none */
  outcomes?: { kept: number; reverted: number; error: number; skipped: number; sinceDays: 7 };
  /** step 6: the daily chat check: the newest score of each of the last 30 UTC days (oldest first) and the last run's judged answers. Optional */
  chat?: {
    series: { day: string; score: number | null; failed: number }[];
    last: { at: string; score: number | null; failed: number; answers: EvolveChatAnswer[] } | null;
  };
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
  /**
   * the revert mission filed for this commit. `by` (S6-P15): `outcome` when the outcome check filed it, `thumbs` when a vote did, null when the
   * requester is not known; `state`: the revert mission's change state (needs_owner = waiting for the owner's approval, S6-R14), null before it is claimed
   */
  revert: { mission: string; by: 'outcome' | 'thumbs' | null; state: string | null } | null;
  canVote: boolean;
  /**
   * step 5 (P4): the attack record of the mission, when the row is the mission's current change (its commit). `attempt` is the record's own
   * attempt (S5-R13), else the mission's attempt number; null when neither is a valid attempt (never 0). Null for an older change of the
   * mission, or when the mission has no attack record
   */
  attack: (Omit<EvolveAttack, 'attempt'> & { attempt: number | null }) | null;
  /**
   * step 6 (S6-P3): the outcome check's record of the mission (`evolve.outcome`), when the row is the mission's current live change (its commit);
   * null otherwise, or when there is none. Named `outcomeCheck` because `outcome` is already this row's end state (EVOLVE_OUTCOMES)
   */
  outcomeCheck: EvolveOutcomeRecord | null;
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
/** step 7 (S7-R11): `raced-out` is a child's train run stopped early (it could reach neither the pool bar nor the promotion bar) */
export const BENCH_RUN_STATES = ['running', 'done', 'stopped', 'error', 'raced-out'] as const;
export type BenchRunState = (typeof BENCH_RUN_STATES)[number];
/**
 * step 7: `aa` (the two A/A runs of the active on a new base) and `seed` (seeding the pool) are the one-off go-live work (S7-R12, S7-R17);
 * step 8: `repeat` (a repeat run on a task subset, S8-R5) and `rejudge` (the runs of a pool member's one re-judge, S8-R11);
 * step 13: `screen` (the active's train run on the reserve tasks, in an idle tick, S13-R2)
 */
export const BENCH_PURPOSES = ['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge', 'screen'] as const;
export type BenchPurpose = (typeof BENCH_PURPOSES)[number];
/** step 8 (S8-R15): the purposes whose runs cover the whole split; only these are `bench-cached` (a repeat or re-judge run covers a subset) */
export const FULL_SET_PURPOSES = ['cycle', 'manual', 'aa', 'seed'] as const;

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
  /** step 7 (S7-R8): the version that was active when the bench compared against it; required to promote (`active_changed` when the active moved) */
  againstVersion?: number;
  /** step 8 (the sequential rule): the candidate's train runs (1..3), its mean solved count over them, and the active's mean (its two A/A runs) */
  runs?: number;
  meanSolved?: number;
  againstMean?: number;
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

// ---- step 7: the population of strategies (migration 0070)

/** S7-R13: the promotion margin M of a bench base is raised within these bounds only. */
export const EVOLVE_MARGIN = { min: 2, max: 4 } as const;

/** A strategy's place in the pool on one bench base: aggregates only (no per-task data, anti-gaming). */
export interface PopulationMemberDto {
  version: number;
  inPool: boolean;
  joinedAt: string;
  leftAt: string | null;
  leftReason: string | null;
  /** train solved / train total (0..1), null while unscored on this base */
  fitness: number | null;
  /** 0..1, null while unscored */
  novelty: number | null;
  /** the first full train run's solved count */
  trainSolved: number | null;
  trainTotal: number | null;
  engineerSeconds: number;
  /** step 8: the train runs behind `meanSolved` (null on an older row: read it as 1 run of `trainSolved`) */
  runs: number | null;
  meanSolved: number | null;
  /** step 8 (S8-R10, S8-R11): when the member's one re-judge on this base was recorded, and its reason (at most EVOLVE_REJUDGE_REASON_MAX) */
  rejudgedAt: string | null;
  rejudgeReason: string | null;
}

export interface SelectionWeightDto { version: number; fitness: number | null; novelty: number; weight: number }

/** One parent draw (`selection-record`): the weights, the seed and the pick. */
export interface SelectionDto {
  id: string;
  at: string;
  benchBase: string;
  cycleId: string;
  seed: string;
  weights: SelectionWeightDto[];
  chosenVersion: number;
  neighbours: number[];
}

/** GET /evolve/population (admin, read only) */
export interface PopulationDto {
  /** the bench base of the newest bench run, or null when none ran */
  benchBase: string | null;
  /** the promotion margin M of that base (null: not set yet) and the A/A flips behind it */
  margin: number | null;
  flips: number;
  members: PopulationMemberDto[];
  /** every version with its parent and state (the archive is the lineage's leaves) */
  lineage: { version: number; parent: number | null; state: StrategyState }[];
  /** the last 10 draws, newest first */
  selections: SelectionDto[];
  /** step 6 counts per recorded strategy version: improve missions built with it, and their outcome check's verdicts */
  live: { version: number; built: number; kept: number; reverted: number }[];
}

/**
 * Evolution step 12 (S12-R7): the sequential rule's bars as the page and the help read them (run 1: under `go` refused; run 2: `pass2`
 * or more passes, under `continue2` refused; run 3: `pass3` or more passes). Display only: the rule's one source is `SEQUENTIAL`
 * (evolve/runner/calibrate.ts), pinned equal by its test.
 */
export const EVOLVE_SEQUENTIAL = { go: 1, continue2: 3 / 2, pass2: 5 / 2, pass3: 5 / 3 } as const;

/** A bar as text ("+1", "+1.5", "+2.5", "+1.67"), as the runner's `barText`: every displayed bar is built with this, never typed. */
export function evolveBarText(x: number): string {
  return `+${Number(x.toFixed(2))}`;
}

/** Evolution step 8: the third-run bar, shown on the Population card ("no child can pass: the active's mean is within it of N"). */
export const EVOLVE_SEQUENTIAL_PASS3: number = EVOLVE_SEQUENTIAL.pass3;

/** Evolution step 8 (S8-R10): the most characters of a re-judge's reason (`strategy-rejudge`; the population row's `rejudge_reason`). */
export const EVOLVE_REJUDGE_REASON_MAX = 600;
