/**
 * Evolution step 3 (the autonomous loop): Settings › Evolution, the runner's status and the scorecard (admin API /evolve/*).
 * Protected (evolve/protected.txt, R32): the kill switch and the limits the host runner trusts. The host ceilings live in
 * evolve/runner/config.ts (`CEILINGS`); every `max` here equals its ceiling (pinned by server/test/evolve3-api.test.ts), and the
 * runner min()s every stored number with its ceiling anyway, so the database can only tighten.
 */
export const EVOLVE_LIMITS = {
  changesPerDay: { min: 1, max: 12, default: 12 },
  wallMinutes: { min: 10, max: 45, default: 45 },
  engineerMinutes: { min: 5, max: 30, default: 30 },
  rollbacksToPause: { min: 1, max: 2, default: 2 },
} as const;
export type EvolveLimitKey = keyof typeof EVOLVE_LIMITS;
/** One pause-reason cap everywhere: the API, the DB check, the CLI and the runner. */
export const EVOLVE_PAUSE_REASON_MAX = 200;
/** The outcomes a scorecard row can record (the evolve_changes check). */
export const EVOLVE_OUTCOMES = ['live', 'rejected', 'rolled_back', 'needs_owner', 'reverted'] as const;
export type EvolveOutcome = (typeof EVOLVE_OUTCOMES)[number];
/** Who asked for a change: the owner (no origin on the mission), the GM's idea, or a thumbs-down revert. Set only by the protected CLI. */
export const EVOLVE_ORIGINS = ['owner', 'idea', 'revert'] as const;
export type EvolveOrigin = (typeof EVOLVE_ORIGINS)[number];
export type EvolveVote = 'up' | 'down';

export interface EvolveSettings {
  changesPerDay: number; wallMinutes: number; engineerMinutes: number; rollbacksToPause: number;
  ideasEnabled: boolean; paused: boolean;
  pauseReason: string | null;
  /** null while no settings row exists (the defaults) */
  updatedAt: string | null;
  /** the user id of the administrator who last changed them */
  updatedBy: string | null;
}
/** PUT /evolve/settings: any subset; every number within EVOLVE_LIMITS. Pause is its own route. */
export type EvolveSettingsPatch = Partial<Pick<EvolveSettings, EvolveLimitKey | 'ideasEnabled'>>;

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
