// Evolution step 15 (S15-R1, R2, R11): what the runner needs from the mission CLI's step-* commands (server/src/cli/evolve-missions.ts; effects.ts
// implements them, MissionCli extends this). Used only against an image whose `config` answers `steps: true` (C6: an older image has none).
// The shapes come from the contract (shared/contracts/src/evolve-steps.ts) as TYPES ONLY: the installed runner is `git archive evolve` (install.sh),
// so `shared/` does not exist next to it and a value import from there would stop the whole runner at start. What the wrappers need at run time is
// copied below (host copies, pinned to the contract by server/test/evolve15-step-cli.test.ts). The wrappers re-check every answer field by field, and
// a refusal (exit 1 with an error code) comes back as { ok: false }, anything else throws. Anti-gaming: nothing here names a task id; `stepTrainRuns` answers 0/1
// lists in one fixed order, and `stepRequestsText` is the only call that returns text (redacted by the CLI).

import type { AnyStepRules, StepActor, StepDesignState, StepEventFn, StepFunction, StepPhase, StepPoolBuild, StepPoolReserve, StepRequestFn, StepRequestParams, StepRequestState, StepRules, StepRules2, StepRulesForm, StepState, StepSummary } from '../../shared/contracts/src/evolve-steps.ts';
import type { Refusal } from './loop.ts';

// ---- host copies of the contract's constants and its summary check (no import from shared/ at run time; see the header) ----
export const STEP_FUNCTION_NAMES = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const;
export const STEP_STATE_NAMES = ['draft', 'frozen', 'closed', 'abandoned'] as const;
export const STEP_DESIGN_STATE_NAMES = ['pending-scrub', 'published'] as const;
/** the limits of an event summary (STEP_SUMMARY_LIMITS) */
export const STEP_SUMMARY_BOUNDS = { keys: 40, key: 40, string: 80, array: 500 } as const;
const SUMMARY_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/** the only keys whose value may be a string (STEP_SUMMARY_STRING_KEYS, S16-R10 item 11) */
export const STEP_SUMMARY_STRING_KEYS: readonly string[] = [
  'stage', 'phase', 'refused', 'sha12', 'from12', 'to12', 'version', 'rulesSha256', 'previousSha256', 'state', 'from', 'verdict',
  'mark', 'waitingOn', 'kind', 'reason',
];
/** A copy of an event summary (aggregates only, S15-R9: numbers, booleans, number lists of at most 500, plain keys, and strings of at most 80 characters under the keys of STEP_SUMMARY_STRING_KEYS only); throws a fixed text otherwise. */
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
    else if (typeof v === 'string' && v.length <= L.string && STEP_SUMMARY_STRING_KEYS.includes(k)) out[k] = v;
    else if (Array.isArray(v) && v.length <= L.array && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = [...(v as number[])];
    else throw bad();
  }
  return out;
}

/** `step-state`: a step's golive record (set by `step-golive`, CLI only): the controller's git dir and incoming ref */
export type StepGoliveRecord = { gitDir: string; incomingRef: string };
/**
 * a pending request: `params` as stored (the function name apart). The step functions re-check `{fn, ...params}` against the allow-list (the
 * contract's parseStepRequest, S15-R1; it needs a host copy, as shared/ is not installed) before they act, and refuse a request that does not pass.
 * Step 16 (S16-R1): `phase` and `attempt` are the plan's key (both null for a request of the site's F3 to F5 and the F1 freeze; an image before step 16 omits them: null)
 */
export type StepPendingRequest = { id: string; fn: StepRequestFn; params: Record<string, unknown>; requestedBy: string; at: string; phase: StepPhase | null; attempt: number | null };
/** ruling R9: a claimed request (no params, no text): the tick refuses one claimed too long ago (a restart left it behind) */
export type StepClaimedRequest = { id: string; fn: StepRequestFn; claimedAt: string; phase: StepPhase | null; attempt: number | null };
/** step 16 (S16-R1): a request of the plan (one that carries a phase), in any state; `reason` is the fixed text of a refusal, `at` its filing time */
export type StepPlanRequest = { id: string; fn: StepRequestFn; phase: StepPhase; attempt: number; state: StepRequestState; reason: string | null; at: string };
/** review I1: another draft whose design waits for the scrub (the runner publishes it; it governs nothing) */
export type StepPendingDraft = { number: number; title: string; goal: string; designMd: string | null; designState: 'pending-scrub' };
/**
 * `step-state`: the governing step (review I1: the newest frozen step, else the newest draft; a newer draft never displaces a frozen one), its
 * highest rules version (with the code pins; step 16: schema 1 or 2, and `frozenAt`, version 1's time, null from an image before step 16), its pending
 * requests, oldest first, and its claimed requests, oldest claim first (an answer without `claimed`, an image before ruling R9, reads as none);
 * `pendingDraft`, only when there is one: the newest other draft whose design is pending-scrub. Step 16: `ended` is the numbers of the closed or abandoned
 * steps (also when no step governs; an older image omits it: none) and `planRequests` the governing step's requests with a phase, all states, oldest first
 * (an older image omits it: none).
 */
export type StepStateAnswer = {
  step: { number: number; state: StepState; title: string; goal: string; designMd: string | null; designState: StepDesignState; golive: StepGoliveRecord | null } | null;
  rules: { version: number; rules: AnyStepRules; sha256: string; codePins: Record<string, string>; frozenAt: string | null } | null;
  requests: StepPendingRequest[];
  claimed: StepClaimedRequest[];
  ended: number[];
  planRequests: StepPlanRequest[];
  pendingDraft?: StepPendingDraft;
};
/** the actors of an event (STEP_ACTORS) and the kinds (STEP_EVENT_FNS) */
export const STEP_ACTOR_NAMES = ['runner', 'owner', 'controller'] as const;
export const STEP_EVENT_FN_NAMES = [...STEP_FUNCTION_NAMES, 'note', 'plan'] as const;
/** the functions a request may name (STEP_REQUEST_FNS), and the states it moves through (STEP_REQUEST_STATES) */
export const STEP_REQUEST_FN_NAMES = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'plan', 'stop'] as const;
export const STEP_REQUEST_STATE_NAMES = ['pending', 'claimed', 'done', 'refused'] as const;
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
   * administrator (never the name `runner`, which is the pool pin's alone: no_such_user). Refusals: no_such_step, step_closed, design_pending, unchanged,
   * rules_final (also once the runner's pin exists), no_such_user, user_not_admin, conflict. Step 16: rules of schema 1 or 2 (the `frozen` form)
   */
  stepFreeze(b: { number: number; rules: AnyStepRules; codePins: Record<string, string>; by?: string }): Promise<StepOk<{ version: number; sha256: string; previous: string | null }>>;
  /** the scrubbed text of a `pending-scrub` draft (and its title and goal, when given); refusals: no_such_step, not_pending */
  stepPublish(b: { number: number; designMd: string; title?: string; goal?: string }): Promise<StepOk>;
  /** review I1, CLI only: the controller ends a step (frozen → closed, draft or frozen → abandoned; forward only); refusals: no_such_step, bad_transition */
  stepClose(b: { number: number; outcome: 'closed' | 'abandoned' }): Promise<StepOk<{ state: 'closed' | 'abandoned'; from: 'draft' | 'frozen' }>>;
  /** CLI only (S15-R7); refusals: no_such_step, step_abandoned */
  stepGolive(b: { number: number; gitDir: string; incomingRef: string }): Promise<StepOk>;
  /**
   * one event; the summary is aggregates only (checked here and by the CLI); refusal: no_such_step. Step 16: a `plan` mark already written (the same phase,
   * attempt and mark) answers { ok: true, existed: true }, not an error (S16-R1)
   */
  stepEvent(b: { number: number; fn: StepEventFn; actor: StepActor; summary: StepSummary; textMd: string | null }): Promise<StepOk<{ existed?: true }>>;
  /**
   * step 16 (S16-R1, R4): files the plan's request for a phase as the runner (`fn` and typed `params`, as the contract's allow-list: contract words, integers and
   * 40-hex only; it must carry a phase and an attempt). The key (step, phase, attempt) makes it exactly-once: again, the answer is `existed` (and no `id`).
   * Refusals: no_such_step, step_closed, busy
   */
  stepFile(q: { number: number; fn: StepRequestFn; params: Record<string, unknown> }): Promise<StepOk<{ id: string | null; existed: boolean }>>;
  /**
   * step 16 (S16-R3): the runner's pool pin: `rules` are the build pool's rules with the three pin fields (poolSha256, poolCount, poolFileSha256); the CLI stores
   * them as the next version (frozen_by `runner`, the code pins of the version before). Refusals: no_such_step, step_closed, already_pinned, not_build, differs, rules_final, conflict
   */
  stepPin(q: { number: number; rules: StepRules2 }): Promise<StepOk<{ version: number; sha256: string; previous: string }>>;
  /** pending → claimed | refused, claimed → done | refused; the answer carries the request (its `requestedBy` is the owner of an F1 request); refusals: no_such_request, bad_transition */
  stepRequest(b: { id: string; state: 'claimed' | 'done' | 'refused'; reason?: string }): Promise<StepOk<{ id: string; state: string; fn: StepRequestFn; params: Record<string, unknown>; requestedBy: string }>>;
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
/** The ranges of the fields STEP_RULE_RANGES does not name (versions and the pool's size; step 16: the build pool's missions and candidates). */
const OTHER_RANGES = {
  reserveVersion: [1, 1000], excludeVersion: [1, 1000], poolCount: [1, 10_000],
  mission: [1, 999_999], maxCandidates: [1, 400], currentSetVersion: [1, 1000],
} as const;

/** the phases of a plan in their fixed order, the attempts a phase has, the pool pin's fields (STEP_PHASES, STEP_ATTEMPTS, STEP_PIN_FIELDS) */
export const STEP_PHASES = ['build', 'batchA', 'batchB', 'select', 'report'] as const;
export const STEP_ATTEMPTS = { min: 1, max: 3 } as const;
export const STEP_PIN_FIELDS = ['poolSha256', 'poolCount', 'poolFileSha256'] as const;
/** the marks a `plan` event records and what a step can wait on (STEP_PLAN_MARKS, STEP_WAITING_ON) */
export const STEP_PLAN_MARKS = ['start', 'done', 'failed', 'ready'] as const;
export const STEP_WAITING_ON = ['runner', 'owner-freeze', 'owner-retry', 'owner-close', 'controller'] as const;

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

/**
 * Validates step rules and returns a fresh copy; throws a StepInputError (STEP_RULES_INVALID) on any violation. Schema 1 (step 15) is read as it
 * always was and is a `frozen` form only. Schema 2 (S16-R1, R3) follows `form` (see StepRulesForm): the pin fields of the pool appear exactly where
 * the form says. A build pool never counts earlier screens, and the plan names `build` exactly when the pool is a build pool.
 */
export function parseStepRules(x: unknown, form: StepRulesForm = 'frozen'): AnyStepRules {
  if (isObj(x) && x.schema === 2) return parseRules2(x, form);
  if (form !== 'frozen') throw new StepInputError(STEP_RULES_INVALID, 'schema');
  return parseRules1(x);
}

/** The screening, select, calibration and reviews sections, checked in one order for both schemas; `currentSet` is schema 2's. */
function parseTail(top: Obj, M: string, currentSet: boolean, between?: () => void): Pick<StepRules2, 'screening' | 'select' | 'calibration' | 'reviews'> {
  const R = STEP_RULE_RANGES;
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  const int = (v: unknown, [lo, hi]: readonly [number, number], field: string): number => (isInt(v, lo, hi) ? v : bad(field));
  const scr = exact(top.screening, ['maxResults', 'earlyStopSame', 'countEarlierScreen', 'batchBResults', 'capMin', 'dailyCapMin'], M, 'screening');
  const maxResults = int(scr.maxResults, R.maxResults, 'screening.maxResults');
  const earlyStopSame = int(scr.earlyStopSame, R.earlyStopSame, 'screening.earlyStopSame');
  if (earlyStopSame > maxResults) bad('screening.earlyStopSame');
  if (typeof scr.countEarlierScreen !== 'boolean') bad('screening.countEarlierScreen');
  const sel = exact(top.select, currentSet ? ['pickLow', 'pickHigh', 'trainSize', 'powerBound', 'currentSet'] : ['pickLow', 'pickHigh', 'trainSize', 'powerBound'], M, 'select');
  if (!isNum(sel.pickLow, 0, 1)) bad('select.pickLow');
  if (!isNum(sel.pickHigh, 0, 1) || (sel.pickHigh as number) < (sel.pickLow as number)) bad('select.pickHigh');
  if (!isNum(sel.powerBound, 0, 1) || sel.powerBound === 0) bad('select.powerBound');
  let current: { version: number; base: string } | undefined;
  if (currentSet) {
    const cs = exact(sel.currentSet, ['version', 'base'], M, 'select.currentSet');
    current = { version: int(cs.version, OTHER_RANGES.currentSetVersion, 'select.currentSet.version'), base: isHex(cs.base, 40) ? cs.base : bad('select.currentSet.base') };
  }
  const cal = exact(top.calibration, ['trainRuns'], M, 'calibration');
  const rev = exact(top.reviews, ['perDay'], M, 'reviews');
  between?.(); // schema 1: the pool's number fields are checked here, as step 15 always did (the same first refusal for an input with two faults)
  const select = { pickLow: sel.pickLow as number, pickHigh: sel.pickHigh as number, trainSize: 0, powerBound: sel.powerBound as number };
  const out = {
    screening: {
      maxResults, earlyStopSame, countEarlierScreen: scr.countEarlierScreen as boolean,
      batchBResults: int(scr.batchBResults, R.batchBResults, 'screening.batchBResults'),
      capMin: int(scr.capMin, R.capMin, 'screening.capMin'), dailyCapMin: int(scr.dailyCapMin, R.dailyCapMin, 'screening.dailyCapMin'),
    },
    select: { ...select, trainSize: int(sel.trainSize, R.trainSize, 'select.trainSize'), ...(current ? { currentSet: current } : {}) },
    calibration: { trainRuns: int(cal.trainRuns, R.trainRuns, 'calibration.trainRuns') },
    reviews: { perDay: int(rev.perDay, R.perDay, 'reviews.perDay') },
  };
  return out as Pick<StepRules2, 'screening' | 'select' | 'calibration' | 'reviews'>;
}

function parseRules1(x: unknown): StepRules {
  const M = STEP_RULES_INVALID;
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  const int = (v: unknown, [lo, hi]: readonly [number, number], field: string): number => (isInt(v, lo, hi) ? v : bad(field));
  const top = exact(x, ['schema', 'pool', 'screening', 'select', 'calibration', 'reviews'], M, 'rules');
  if (top.schema !== 1) bad('schema');
  const pool = exact(top.pool, ['reserveFile', 'reserveVersion', 'benchBase', 'excludeSet', 'poolSha256', 'poolCount'], M, 'pool');
  const ex = reserveChecks(pool, M);
  if (!isHex(pool.poolSha256, 64)) bad('pool.poolSha256');
  let out!: StepRules['pool'];
  const tail = parseTail(top, M, false, () => { out = { ...reserveBody(pool, ex, M), poolSha256: pool.poolSha256 as string, poolCount: int(pool.poolCount, OTHER_RANGES.poolCount, 'pool.poolCount') }; });
  return { schema: 1, pool: out, ...tail };
}

/** The checks of a reserve pool's non-number fields, in both schemas (step 15's selector, unchanged); returns its excludeSet object. */
function reserveChecks(pool: Obj, M: string): Obj {
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  if (pool.reserveFile !== 'reserve.json') bad('pool.reserveFile');
  const ex = exact(pool.excludeSet, ['file', 'version', 'splits'], M, 'pool.excludeSet');
  if (ex.file !== 'tasks.json') bad('pool.excludeSet.file');
  const splits = ex.splits;
  if (!Array.isArray(splits) || splits.length < 1 || splits.length > 2 || splits.some((s) => s !== 'train' && s !== 'holdout') || new Set(splits).size !== splits.length) bad('pool.excludeSet.splits');
  if (!isHex(pool.benchBase, 40)) bad('pool.benchBase');
  return ex;
}

/** A reserve pool's copy without its pins (its number fields are checked here). */
function reserveBody(pool: Obj, ex: Obj, M: string): Omit<StepRules['pool'], 'poolSha256' | 'poolCount'> {
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  return {
    reserveFile: 'reserve.json', reserveVersion: isInt(pool.reserveVersion, ...OTHER_RANGES.reserveVersion) ? pool.reserveVersion : bad('pool.reserveVersion'),
    benchBase: pool.benchBase as string,
    excludeSet: { file: 'tasks.json', version: isInt(ex.version, ...OTHER_RANGES.excludeVersion) ? ex.version : bad('pool.excludeSet.version'), splits: [...(ex.splits as ('train' | 'holdout')[])] },
  };
}

function parseRules2(x: Obj, form: StepRulesForm): StepRules2 {
  const M = STEP_RULES_INVALID;
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  const top = exact(x, ['schema', 'plan', 'pool', 'screening', 'select', 'calibration', 'reviews'], M, 'rules');
  const plan = exact(top.plan, ['kind', 'phases'], M, 'plan');
  if (plan.kind !== 'measure') bad('plan.kind');
  const phases = plan.phases;
  if (!Array.isArray(phases) || phases.length < 1 || phases.length > STEP_PHASES.length) bad('plan.phases');
  const idx = (phases as unknown[]).map((p) => STEP_PHASES.findIndex((q) => q === p));
  if (idx.some((v, i) => v < 0 || (i > 0 && v <= idx[i - 1]!))) bad('plan.phases'); // a known name each, in the fixed order, none twice
  const poolIn = top.pool;
  if (!isObj(poolIn)) bad('pool');
  const p = poolIn as Obj;
  let pool: StepPoolReserve | StepPoolBuild;
  if (p.source === 'reserve') {
    if (form === 'pinned') bad('pool');
    const pins = form === 'frozen' ? ['poolSha256', 'poolCount'] : [];
    exact(p, ['source', 'reserveFile', 'reserveVersion', 'benchBase', 'excludeSet', ...pins], M, 'pool');
    pool = { source: 'reserve', ...reserveBody(p, reserveChecks(p, M), M) };
    if (form === 'frozen') {
      if (!isHex(p.poolSha256, 64)) bad('pool.poolSha256');
      pool.poolSha256 = p.poolSha256 as string;
      pool.poolCount = isInt(p.poolCount, ...OTHER_RANGES.poolCount) ? p.poolCount : bad('pool.poolCount');
    }
  } else if (p.source === 'build') {
    exact(p, ['source', 'build', ...(form === 'pinned' ? STEP_PIN_FIELDS : [])], M, 'pool');
    const b = exact(p.build, ['base', 'missionFrom', 'missionTo', 'excludeCommitted', 'maxCandidates'], M, 'pool.build');
    if (!isHex(b.base, 40)) bad('pool.build.base');
    const from = isInt(b.missionFrom, ...OTHER_RANGES.mission) ? b.missionFrom : bad('pool.build.missionFrom');
    const to = isInt(b.missionTo, ...OTHER_RANGES.mission) && b.missionTo >= from ? b.missionTo : bad('pool.build.missionTo');
    if (b.excludeCommitted !== true) bad('pool.build.excludeCommitted');
    const maxCandidates = isInt(b.maxCandidates, ...OTHER_RANGES.maxCandidates) ? b.maxCandidates : bad('pool.build.maxCandidates');
    pool = { source: 'build', build: { base: b.base as string, missionFrom: from, missionTo: to, excludeCommitted: true, maxCandidates } };
    if (form === 'pinned') {
      if (!isHex(p.poolSha256, 64)) bad('pool.poolSha256');
      pool.poolSha256 = p.poolSha256 as string;
      pool.poolCount = isInt(p.poolCount, ...OTHER_RANGES.poolCount) ? p.poolCount : bad('pool.poolCount');
      if (!isHex(p.poolFileSha256, 64)) bad('pool.poolFileSha256');
      pool.poolFileSha256 = p.poolFileSha256 as string;
    }
  } else return bad('pool.source');
  if ((phases as string[]).includes('build') !== (pool.source === 'build')) bad('plan.phases'); // `build` exactly when the pool is built
  const has = (n: string) => (phases as string[]).includes(n);
  if ((has('batchB') || has('select')) && !has('batchA')) bad('plan.phases');
  const tail = parseTail(top, M, true) as Pick<StepRules2, 'screening' | 'select' | 'calibration' | 'reviews'>;
  if (pool.source === 'build' && tail.screening.countEarlierScreen) bad('screening.countEarlierScreen');
  return { schema: 2, plan: { kind: 'measure', phases: [...(phases as StepPhase[])] }, pool, ...tail };
}

/** The rules without the three pin fields: the pin check compares `canonicalJson` of this against the version before the pin (S16-R3). Returns a copy. */
export function withoutPin(r: StepRules2): StepRules2 {
  const out = structuredClone(r);
  for (const f of STEP_PIN_FIELDS) delete (out.pool as Obj)[f];
  return out;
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
 * The allow-list of requests (S15-R1, S16-R1, R7): a function name plus typed parameters with ranges, nothing else. F1's rules pass parseStepRules;
 * shas are 40 lowercase hex; F3's n lies within STEP_RULE_RANGES.trainRuns (or F3 names `mode: 'select'` with its phase and attempt); F4's range
 * is both shas or neither; F2 (the build), `plan` (a retry of a screening phase) and F6 `result` carry a phase and an attempt of 1 to 3 (F6's are
 * optional, both or neither); `stop` has none. Throws a StepInputError (STEP_REQUEST_INVALID) otherwise.
 */
export function parseStepRequest(x: unknown): StepRequestParams {
  const M = STEP_REQUEST_INVALID;
  const bad = (field: string): never => { throw new StepInputError(M, field); };
  const attemptOf = (v: unknown): number => (isInt(v, STEP_ATTEMPTS.min, STEP_ATTEMPTS.max) ? v : bad('attempt'));
  if (!isObj(x)) return bad('request');
  switch (x.fn) {
    case 'F1': {
      const o = exact(x, ['fn', 'rules'], M, 'request');
      let rules: AnyStepRules;
      // schema 2 in the draft form: the site never sends a reserve pool's poolSha256 and poolCount, the tick's freeze fills them in (S16-R2); schema 1 as in step 15
      try { rules = parseStepRules(o.rules, isObj(o.rules) && o.rules.schema === 2 ? 'draft' : 'frozen'); } catch { return bad('rules'); }
      return { fn: 'F1', rules };
    }
    case 'F2': {
      const o = exact(x, ['fn', 'phase', 'attempt'], M, 'request');
      if (o.phase !== 'build') bad('phase');
      return { fn: 'F2', phase: 'build', attempt: attemptOf(o.attempt) };
    }
    case 'F3': {
      if ('mode' in x) {
        const o = exact(x, ['fn', 'mode', 'phase', 'attempt'], M, 'request');
        if (o.mode !== 'select') bad('mode');
        if (o.phase !== 'select') bad('phase');
        return { fn: 'F3', mode: 'select', phase: 'select', attempt: attemptOf(o.attempt) };
      }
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
    case 'F6': {
      const keys = Object.keys(x);
      if (keys.some((k) => !['fn', 'kind', 'phase', 'attempt'].includes(k)) || !keys.includes('kind')) bad('request');
      if (x.kind !== 'result') bad('kind');
      const hasPhase = 'phase' in x, hasAttempt = 'attempt' in x;
      if (hasPhase !== hasAttempt) bad(hasPhase ? 'attempt' : 'phase'); // the plan files both, the owner neither
      if (!hasPhase) return { fn: 'F6', kind: 'result' };
      if (x.phase !== 'report') bad('phase');
      return { fn: 'F6', kind: 'result', phase: 'report', attempt: attemptOf(x.attempt) };
    }
    case 'plan': {
      const o = exact(x, ['fn', 'phase', 'attempt'], M, 'request');
      if (o.phase !== 'batchA' && o.phase !== 'batchB') bad('phase');
      return { fn: 'plan', phase: o.phase as 'batchA' | 'batchB', attempt: attemptOf(o.attempt) };
    }
    case 'stop': exact(x, ['fn'], M, 'request'); return { fn: 'stop' };
    default: return bad('fn');
  }
}
