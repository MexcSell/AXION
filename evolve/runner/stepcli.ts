// Evolution step 15 (S15-R1, R2, R11): what the runner needs from the mission CLI's step-* commands (server/src/cli/evolve-missions.ts; effects.ts
// implements them, MissionCli extends this). Used only against an image whose `config` answers `steps: true` (C6: an older image has none).
// The shapes come from the contract (shared/contracts/src/evolve-steps.ts) as TYPES ONLY: the installed runner is `git archive evolve` (install.sh),
// so `shared/` does not exist next to it and a value import from there would stop the whole runner at start. What the wrappers need at run time is
// copied below (host copies, pinned to the contract by server/test/evolve15-step-cli.test.ts). The wrappers re-check every answer field by field, and
// a refusal (exit 1 with an error code) comes back as { ok: false }, anything else throws. Anti-gaming: nothing here names a task id; `stepTrainRuns` answers 0/1
// lists in one fixed order, and `stepRequestsText` is the only call that returns text (redacted by the CLI).

import type { StepActor, StepDesignState, StepEventFn, StepFunction, StepRequestParams, StepRules, StepState, StepSummary } from '../../shared/contracts/src/evolve-steps.ts';
import type { Refusal } from './loop.ts';

// ---- host copies of the contract's constants and its summary check (no import from shared/ at run time; see the header) ----
export const STEP_FUNCTION_NAMES = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const;
export const STEP_STATE_NAMES = ['draft', 'frozen', 'closed', 'abandoned'] as const;
export const STEP_DESIGN_STATE_NAMES = ['pending-scrub', 'published'] as const;
/** the limits of an event summary (STEP_SUMMARY_LIMITS) */
export const STEP_SUMMARY_BOUNDS = { keys: 40, key: 40, string: 80, array: 500 } as const;
const SUMMARY_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/** A copy of an event summary (aggregates only, S15-R9: numbers, booleans, strings of at most 80 characters, number lists of at most 500, plain keys); throws a fixed text otherwise. */
export function checkStepSummary(x: unknown): StepSummary {
  const L = STEP_SUMMARY_BOUNDS;
  const bad = () => new Error('The step event summary is not valid.');
  if (Object.prototype.toString.call(x) !== '[object Object]') throw bad();
  const entries = Object.entries(x as Record<string, unknown>);
  if (entries.length > L.keys) throw bad();
  const out: StepSummary = {};
  for (const [k, v] of entries) {
    if (k.length > L.key || !SUMMARY_KEY.test(k)) throw bad();
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'string' && v.length <= L.string) out[k] = v;
    else if (Array.isArray(v) && v.length <= L.array && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = [...(v as number[])];
    else throw bad();
  }
  return out;
}

/** `step-state`: a step's golive record (set by `step-golive`, CLI only): the controller's git dir and incoming ref */
export type StepGoliveRecord = { gitDir: string; incomingRef: string };
/**
 * a pending request: `params` as stored (the function name apart). The step functions re-check `{fn, ...params}` against the allow-list (the
 * contract's parseStepRequest, S15-R1; it needs a host copy, as shared/ is not installed) before they act, and refuse a request that does not pass
 */
export type StepPendingRequest = { id: string; fn: StepFunction; params: Record<string, unknown>; requestedBy: string; at: string };
/** ruling R9: a claimed request (no params, no text): the tick refuses one claimed too long ago (a restart left it behind) */
export type StepClaimedRequest = { id: string; fn: StepFunction; claimedAt: string };
/** review I1: another draft whose design waits for the scrub (the runner publishes it; it governs nothing) */
export type StepPendingDraft = { number: number; title: string; goal: string; designMd: string | null; designState: 'pending-scrub' };
/**
 * `step-state`: the governing step (review I1: the newest frozen step, else the newest draft; a newer draft never displaces a frozen one), its
 * highest rules version (with the code pins), its pending requests, oldest first, and its claimed requests, oldest claim first (an answer without
 * `claimed`, an image before ruling R9, reads as none); `pendingDraft`, only when there is one: the newest other draft whose design is pending-scrub
 */
export type StepStateAnswer = {
  step: { number: number; state: StepState; title: string; goal: string; designMd: string | null; designState: StepDesignState; golive: StepGoliveRecord | null } | null;
  rules: { version: number; rules: StepRules; sha256: string; codePins: Record<string, string> } | null;
  requests: StepPendingRequest[];
  claimed: StepClaimedRequest[];
  pendingDraft?: StepPendingDraft;
};
/** the actors of an event (STEP_ACTORS) and the kinds (STEP_EVENT_FNS) */
export const STEP_ACTOR_NAMES = ['runner', 'owner', 'controller'] as const;
export const STEP_EVENT_FN_NAMES = [...STEP_FUNCTION_NAMES, 'note'] as const;
/** `step-events`: one event as the read answers it (the summary is aggregates; no text body is ever returned); id is the row's number as a string */
export type StepEventRow = { id: string; kind: StepEventFn; at: string; actor: StepActor; summary: StepSummary };
/** `step-events`: at most this many events, newest first */
export const STEP_EVENTS_MAX = 500;
export type StepOk<T extends object = object> = ({ ok: true } & T) | { ok: false; refusal: Refusal };

export interface StepCli {
  stepState(): Promise<StepStateAnswer>;
  /** the controller's draft (the text was scrubbed locally first; stored `published`); refusal: step_exists */
  stepCreate(b: { number: number; title: string; goal: string; designMd: string }): Promise<StepOk>;
  /**
   * the next rules version with its code pins (never empty); `by` = a user id (the owner whose site request the runner serves), default the first
   * administrator. Refusals: no_such_step, step_closed, design_pending, unchanged, rules_final, no_such_user, user_not_admin, conflict
   */
  stepFreeze(b: { number: number; rules: StepRules; codePins: Record<string, string>; by?: string }): Promise<StepOk<{ version: number; sha256: string; previous: string | null }>>;
  /** the scrubbed text of a `pending-scrub` draft (and its title and goal, when given); refusals: no_such_step, not_pending */
  stepPublish(b: { number: number; designMd: string; title?: string; goal?: string }): Promise<StepOk>;
  /** review I1, CLI only: the controller ends a step (frozen → closed, draft or frozen → abandoned; forward only); refusals: no_such_step, bad_transition */
  stepClose(b: { number: number; outcome: 'closed' | 'abandoned' }): Promise<StepOk<{ state: 'closed' | 'abandoned'; from: 'draft' | 'frozen' }>>;
  /** CLI only (S15-R7); refusals: no_such_step, step_abandoned */
  stepGolive(b: { number: number; gitDir: string; incomingRef: string }): Promise<StepOk>;
  /** one event; the summary is aggregates only (checked here and by the CLI); refusal: no_such_step */
  stepEvent(b: { number: number; fn: StepEventFn; actor: StepActor; summary: StepSummary; textMd: string | null }): Promise<StepOk>;
  /** pending → claimed | refused, claimed → done | refused; the answer carries the request (its `requestedBy` is the owner of an F1 request); refusals: no_such_request, bad_transition */
  stepRequest(b: { id: string; state: 'claimed' | 'done' | 'refused'; reason?: string }): Promise<StepOk<{ id: string; state: string; fn: StepFunction; params: Record<string, unknown>; requestedBy: string }>>;
  /** F3's input: the first n complete full-set train runs of the base, oldest first; `solved` is a 0/1 list in one fixed task order (the same length for every run) */
  stepTrainRuns(q: { base: string; n: number }): Promise<{ id: string; purpose: string; strategyVersion: number; engineerSeconds: number; solved: (0 | 1)[] }[]>;
  /** F2's input: the redacted request text of each named mission whose change went live (an id that is not live is left out) */
  stepRequestsText(q: { missions: string[] }): Promise<Record<string, string>>;
  /** S15-R11: one owner-only notification per `key` (route /evolve?tab=steps); `created` false = this key was sent before */
  stepNotify(n: { key: string; title: string; body: string }): Promise<{ created: boolean; id: string | null }>;
  /**
   * read only: the step's events of `kind` (all when left out) at or after `since` (a strict ISO-8601 UTC time with milliseconds, checked before the call), newest first, at most STEP_EVENTS_MAX; `firstAt` is the time of the
   * step's first event of any kind (null: none). A refusal (no_such_step) or a bad answer throws (the F4 cap then fails closed)
   */
  stepEvents(q: { number: number; kind?: StepEventFn; since?: string }): Promise<{ events: StepEventRow[]; firstAt: string | null }>;
}

// ---- host copies of the contract's rules and request checks, and the canonical JSON (S15-R2; the runner's step modules need them at run time, and
// shared/ is not installed). Copied verbatim; pinned to the contract by server/test/evolve15-runner-copies.test.ts (same results, same refusals). ----

/** the step number's range and the text caps (STEP_NUMBER, STEP_TEXT_LIMITS) */
export const STEP_NUMBER_BOUNDS = { min: 1, max: 9999 } as const;
export const STEP_TEXT_BOUNDS = { title: 120, goal: 600, designMd: 100_000, textMd: 200_000, reason: 300 } as const;
export const STEP_RULES_INVALID = 'The step rules are not valid.';
export const STEP_REQUEST_INVALID = 'The step request is not valid.';
export class StepInputError extends Error {
  readonly field: string;
  constructor(message: string, field: string) {
    super(message);
    this.name = 'StepInputError';
    this.field = field;
  }
}
export const STEP_RULE_RANGES = {
  maxResults: [3, 20], earlyStopSame: [3, 20], batchBResults: [0, 12], capMin: [1, 2000], dailyCapMin: [1, 1440],
  trainRuns: [8, 32], perDay: [0, 10], trainSize: [8, 24],
} as const;
/** The ranges of the fields STEP_RULE_RANGES does not name (versions and the pool's size). */
const OTHER_RANGES = { reserveVersion: [1, 1000], excludeVersion: [1, 1000], poolCount: [1, 10_000] } as const;

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => Object.prototype.toString.call(x) === '[object Object]';
const HEX = /^[0-9a-f]+$/;
/** A lowercase hex string of exactly `len` characters (the length is checked first, so a huge string costs nothing). */
export const isHex = (x: unknown, len: number): x is string => typeof x === 'string' && x.length === len && HEX.test(x);
const isInt = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
const isNum = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;

/** Exactly these keys (none missing, none extra), or throws `message` naming `field`. */
function exact(o: unknown, keys: readonly string[], message: string, field: string): Obj {
  if (!isObj(o)) throw new StepInputError(message, field);
  const have = Object.keys(o);
  if (have.length !== keys.length || have.some((k) => !keys.includes(k))) throw new StepInputError(message, field);
  return o;
}

/** Validates a StepRules object and returns a fresh copy; throws a StepInputError (STEP_RULES_INVALID) on any violation. */
export function parseStepRules(x: unknown): StepRules {
  const M = STEP_RULES_INVALID, R = STEP_RULE_RANGES;
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  const int = (v: unknown, [lo, hi]: readonly [number, number], field: string): number => (isInt(v, lo, hi) ? v : bad(field));
  const top = exact(x, ['schema', 'pool', 'screening', 'select', 'calibration', 'reviews'], M, 'rules');
  if (top.schema !== 1) bad('schema');
  const pool = exact(top.pool, ['reserveFile', 'reserveVersion', 'benchBase', 'excludeSet', 'poolSha256', 'poolCount'], M, 'pool');
  if (pool.reserveFile !== 'reserve.json') bad('pool.reserveFile');
  const ex = exact(pool.excludeSet, ['file', 'version', 'splits'], M, 'pool.excludeSet');
  if (ex.file !== 'tasks.json') bad('pool.excludeSet.file');
  const splits = ex.splits;
  if (!Array.isArray(splits) || splits.length < 1 || splits.length > 2 || splits.some((s) => s !== 'train' && s !== 'holdout') || new Set(splits).size !== splits.length) bad('pool.excludeSet.splits');
  if (!isHex(pool.benchBase, 40)) bad('pool.benchBase');
  if (!isHex(pool.poolSha256, 64)) bad('pool.poolSha256');
  const scr = exact(top.screening, ['maxResults', 'earlyStopSame', 'countEarlierScreen', 'batchBResults', 'capMin', 'dailyCapMin'], M, 'screening');
  const maxResults = int(scr.maxResults, R.maxResults, 'screening.maxResults');
  const earlyStopSame = int(scr.earlyStopSame, R.earlyStopSame, 'screening.earlyStopSame');
  if (earlyStopSame > maxResults) bad('screening.earlyStopSame');
  if (typeof scr.countEarlierScreen !== 'boolean') bad('screening.countEarlierScreen');
  const sel = exact(top.select, ['pickLow', 'pickHigh', 'trainSize', 'powerBound'], M, 'select');
  if (!isNum(sel.pickLow, 0, 1)) bad('select.pickLow');
  if (!isNum(sel.pickHigh, 0, 1) || (sel.pickHigh as number) < (sel.pickLow as number)) bad('select.pickHigh');
  if (!isNum(sel.powerBound, 0, 1) || sel.powerBound === 0) bad('select.powerBound');
  const cal = exact(top.calibration, ['trainRuns'], M, 'calibration');
  const rev = exact(top.reviews, ['perDay'], M, 'reviews');
  return {
    schema: 1,
    pool: {
      reserveFile: 'reserve.json', reserveVersion: int(pool.reserveVersion, OTHER_RANGES.reserveVersion, 'pool.reserveVersion'), benchBase: pool.benchBase as string,
      excludeSet: { file: 'tasks.json', version: int(ex.version, OTHER_RANGES.excludeVersion, 'pool.excludeSet.version'), splits: [...(splits as ('train' | 'holdout')[])] },
      poolSha256: pool.poolSha256 as string, poolCount: int(pool.poolCount, OTHER_RANGES.poolCount, 'pool.poolCount'),
    },
    screening: {
      maxResults, earlyStopSame, countEarlierScreen: scr.countEarlierScreen as boolean,
      batchBResults: int(scr.batchBResults, R.batchBResults, 'screening.batchBResults'),
      capMin: int(scr.capMin, R.capMin, 'screening.capMin'), dailyCapMin: int(scr.dailyCapMin, R.dailyCapMin, 'screening.dailyCapMin'),
    },
    select: { pickLow: sel.pickLow as number, pickHigh: sel.pickHigh as number, trainSize: int(sel.trainSize, R.trainSize, 'select.trainSize'), powerBound: sel.powerBound as number },
    calibration: { trainRuns: int(cal.trainRuns, R.trainRuns, 'calibration.trainRuns') },
    reviews: { perDay: int(rev.perDay, R.perDay, 'reviews.perDay') },
  };
}

/** JSON with the keys of every object sorted (at every depth) and no spaces; arrays keep their order. The rules hash is sha256 of this text. */
export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return '[' + x.map((e) => (e === undefined || typeof e === 'function' ? 'null' : canonicalJson(e))).join(',') + ']';
  if (x !== null && typeof x === 'object') {
    const o = x as Obj;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined && typeof o[k] !== 'function').sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
  }
  return JSON.stringify(x) ?? 'null';
}

/**
 * The allow-list of requests (S15-R1): a function name plus typed parameters with ranges, nothing else. F1's rules pass parseStepRules; shas
 * are 40 lowercase hex; F3's n lies within STEP_RULE_RANGES.trainRuns; F4's range is both shas or neither. Throws a StepInputError
 * (STEP_REQUEST_INVALID) otherwise.
 */
export function parseStepRequest(x: unknown): StepRequestParams {
  const M = STEP_REQUEST_INVALID;
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  if (!isObj(x)) return bad('request');
  switch (x.fn) {
    case 'F1': {
      const o = exact(x, ['fn', 'rules'], M, 'request');
      let rules: StepRules;
      try { rules = parseStepRules(o.rules); } catch { return bad('rules'); }
      return { fn: 'F1', rules };
    }
    case 'F3': {
      const o = exact(x, ['fn', 'base', 'n'], M, 'request');
      if (!isHex(o.base, 40)) bad('base');
      if (!isInt(o.n, STEP_RULE_RANGES.trainRuns[0], STEP_RULE_RANGES.trainRuns[1])) bad('n');
      return { fn: 'F3', base: o.base as string, n: o.n as number };
    }
    case 'F4': {
      const keys = Object.keys(x);
      if (keys.some((k) => !['fn', 'from', 'to', 'model'].includes(k)) || !keys.includes('model')) bad('request');
      if (typeof x.model !== 'boolean') bad('model');
      const hasFrom = 'from' in x, hasTo = 'to' in x;
      if (hasFrom !== hasTo) bad('from');
      if (!hasFrom) return { fn: 'F4', model: x.model as boolean };
      if (!isHex(x.from, 40)) bad('from');
      if (!isHex(x.to, 40)) bad('to');
      return { fn: 'F4', from: x.from as string, to: x.to as string, model: x.model as boolean };
    }
    case 'F5': exact(x, ['fn'], M, 'request'); return { fn: 'F5' };
    case 'F6': exact(x, ['fn'], M, 'request'); return { fn: 'F6' };
    default: return bad('fn');
  }
}
