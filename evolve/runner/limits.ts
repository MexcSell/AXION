// Evolution step 3: the limits in force (C2) and Claude 1's usage limit (B8). Pure.
// Settings › Evolution (the DB, read through the mission CLI's `config`) can only TIGHTEN the host ceilings in config.ts: every
// stored number is min()'d with its ceiling. No settings row → the ceilings, ideas off. A value of the wrong type is a
// ConfigError, which the runner treats like settings it cannot read (paused, fail closed).
// Step 9 (S9-R1, S9-R4): a stored 0 means no limit (the ceiling included): `null` in Limits, never Infinity; every comparison
// goes through underLimit. Only a stored 0 means no limit: an absent value never does (S9-R3), a negative one is a ConfigError.

import { CEILINGS, QUOTA } from './config.ts';

/**
 * A host copy of EvolveSettings (shared/contracts/src/evolve-loop.ts, Task 1): host code does not import server code.
 * server/test/evolve2-runner-bodies.test.ts pins the two shapes against each other (D7).
 */
export type DbSettings = {
  changesPerDay: number; wallMinutes: number; engineerMinutes: number; rollbacksToPause: number;
  ideasEnabled: boolean; paused: boolean;
  pauseReason: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  /** step 4: the self-improvement switch (S4-R9). Absent when an older live image answers `config`: read it as off */
  selfImproveEnabled: boolean;
  /**
   * step 4: self-improvement cycles per UTC day, min()'d with BENCH_CYCLES_CEILING; step 9: 0 = no daily limit (S9-R2); absent from an
   * older image → no cycle (S9-R3: absent is never 0; selfimprove.ts cyclesPerDay)
   */
  benchCyclesPerDay: number;
  /** step 9: the weekly bench budget in engineer minutes, 0 = no limit (absent from an older image → 240, S9-R3) */
  benchWeeklyMinutes?: number;
  /** step 4: the last strategy rollback; no promotion within 24 h of it (S4-R7) */
  lastRollbackAt: string | null;
  /** step 5: the Attacker switch (S5-R7). Absent when an older live image answers `config`: read it as off (and send no step 5 fields, C6) */
  attackerEnabled?: boolean;
  /**
   * step 6: the outcome check switch (S6-R7) and the daily chat check switch. Absent when an older live image answers `config`: read them
   * as off, and send no step 6 field, command or settings key (C6: only when `config` reports `outcomeEnabled` as a boolean)
   */
  outcomeEnabled?: boolean;
  chatCheckEnabled?: boolean;
};

/**
 * Step 4 (S4-R11): the host ceiling of self-improvement cycles per UTC day. Its own constant, not in CEILINGS (whose keys and defaults are
 * pinned to EVOLVE_LIMITS): EVOLVE_BENCH_CYCLES.max in shared/contracts/src/evolve-loop.ts equals it (server/test/evolve4-strategy-store.test.ts).
 */
export const BENCH_CYCLES_CEILING = 20;

/**
 * Step 4.1 (F3): the wall-time limit of one self-improvement cycle (propose → screen → bench runs → decide), from its start. A host
 * ceiling, never a DB setting. Checked before each bench run, before each bench task and before the decision: past it the cycle
 * ends `stopped` with no decision (its candidate is refused at the next cycle's start, as any leftover candidate).
 */
export const SELF_IMPROVE_WALL_MS = 3 * 60 * 60_000;

/**
 * Step 9 (S9-R4b): the host hang guard, not a setting: with wallMinutes 0 it is a change's wall, with engineerMinutes 0 the cap of one
 * engineer run (the Workshop's clamp too), so a hung process cannot block the loop for ever. Safe for setTimeout (< 2^31-1 ms).
 */
export const HANG_GUARD_MS = 4 * 60 * 60_000;

/** Step 9 (S9-R6): the weekly bench budget in engineer minutes when `benchWeeklyMinutes` is absent (an older live image: S9-R3) */
export const BENCH_WEEKLY_DEFAULT_MIN = 240;

/** the limits in force; `null` = no limit (a stored 0, S9-R4) */
export type Limits = { changesPerDay: number | null; wallMs: number | null; engineerMs: number | null; rollbacksToPause: number | null; ideasEnabled: boolean };

/** S9-R4: the one comparison with a limit in force: `n` is under it (no limit: always) */
export const underLimit = (n: number, limit: number | null): boolean => limit === null || n < limit;

/** S9-R4: a limit for people: "no limit" or "<n> <unit>" */
export const limitText = (limit: number | null, unit: string): string => (limit === null ? 'no limit' : unit === '' ? String(limit) : `${limit} ${unit}`);

/** S9-R4: a limit for the status sync and the scorecard: no limit is carried as 0 (the stored meaning; JSON and the int4 schema take it) */
export const limitNum = (limit: number | null): number => (limit === null ? 0 : limit);

/** the ceilings, ideas off (no settings row) */
export const HOST_LIMITS: Limits = {
  changesPerDay: CEILINGS.changesPerDay,
  wallMs: CEILINGS.wallMinutes * 60_000,
  engineerMs: CEILINGS.engineerMinutes * 60_000,
  rollbacksToPause: CEILINGS.rollbacksToPause,
  ideasEnabled: false,
};

export class ConfigError extends Error {}

function int(s: Record<string, unknown>, k: keyof DbSettings): number {
  const v = s[k];
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new ConfigError(`Settings › Evolution: ${k} is not an integer (${JSON.stringify(v)?.slice(0, 40)})`);
  return v;
}

/**
 * The limits in force: a stored 0 → null (no limit, the ceiling included: S9-R1); any other number min()'d with its ceiling; a negative
 * number or a value that is not an integer → ConfigError (fail closed); null (no row) → HOST_LIMITS.
 */
export function effectiveLimits(s: DbSettings | null): Limits {
  if (s === null) return { ...HOST_LIMITS };
  if (typeof s !== 'object' || Array.isArray(s)) throw new ConfigError('Settings › Evolution: the settings are not an object');
  const o = s as unknown as Record<string, unknown>;
  if (typeof o.ideasEnabled !== 'boolean') throw new ConfigError('Settings › Evolution: ideasEnabled is not a boolean');
  const cap = (k: keyof DbSettings, ceiling: number): number | null => {
    const v = int(o, k);
    if (v < 0) throw new ConfigError(`Settings › Evolution: ${k} is negative (${v})`);
    return v === 0 ? null : Math.min(v, ceiling);
  };
  const ms = (m: number | null) => (m === null ? null : m * 60_000);
  return {
    changesPerDay: cap('changesPerDay', CEILINGS.changesPerDay),
    wallMs: ms(cap('wallMinutes', CEILINGS.wallMinutes)),
    engineerMs: ms(cap('engineerMinutes', CEILINGS.engineerMinutes)),
    rollbacksToPause: cap('rollbacksToPause', CEILINGS.rollbacksToPause),
    ideasEnabled: o.ideasEnabled,
  };
}

/**
 * Step 9 (S9-R3, S9-R6): the weekly bench budget in engineer minutes: absent (an older live image, a null settings row) → 240; a
 * stored 0 → null (no weekly budget, and no cycle or re-judge reserve); any other integer as stored. A negative number or a value
 * that is not an integer → ConfigError (the caller does not start a cycle: fail closed, never "no limit").
 */
export function weeklyBudgetMin(s: DbSettings | null): number | null {
  const v = (s as Partial<DbSettings> | null)?.benchWeeklyMinutes;
  if (v === undefined) return BENCH_WEEKLY_DEFAULT_MIN;
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new ConfigError(`Settings › Evolution: benchWeeklyMinutes is not an integer (${JSON.stringify(v)?.slice(0, 40)})`);
  if (v < 0) throw new ConfigError(`Settings › Evolution: benchWeeklyMinutes is negative (${v})`);
  return v === 0 ? null : v;
}

/**
 * Claude 1's usage limit in the CLI's error text (Claude Code's call; unverified against the real CLI until Task 8 step 2).
 * Only ever applied to a run's raw stderr or to the `result` of an error envelope (workshop.ts cliRun), never to an agent's
 * answer: `ratelimit.ts` or `429` in an answer would match.
 */
export const QUOTA_PATTERNS: RegExp[] = [
  /usage limit reached/i,
  /\b(?:5-hour|weekly|session|daily) limit reached/i,
  /you(?:'|’)ve hit your (?:usage )?limit/i,
  // Claude CLI 2.1.325: "You've hit your 5-hour/weekly/monthly (spend) limit", "...your team's shared budget", and so on
  /you(?:'|’)ve hit your\b/i,
  /\bout of usage\b/i,
  /spend limit reached/i,
  /credit balance (?:is )?too low/i,
  /\brate[ _-]?limit(?:ed|_error)?\b/i,
  /\b429\b/,
  /quota (?:exceeded|exhausted)/i,
  /too many requests/i,
];

export const isQuotaError = (text: string): boolean => QUOTA_PATTERNS.some((re) => re.test(text));

/**
 * When the quota pause ends: the CLI's "usage limit reached|<epoch seconds>" form names it; otherwise now + QUOTA.defaultMs.
 * Always clamped to [now + QUOTA.minMs, now + QUOTA.maxMs].
 */
export function quotaUntil(text: string, now: number): number {
  const m = /\|(\d{10})(?!\d)/.exec(text);
  const t = m ? Number(m[1]) * 1000 : now + QUOTA.defaultMs;
  return Math.min(now + QUOTA.maxMs, Math.max(now + QUOTA.minMs, t));
}
