/**
 * Evolution step 15 (S15-R1..R3): a step of the evolution process as data. The step record (design, state), its frozen rules (one immutable
 * row per version), its events (append-only, aggregates only) and the owner's requests for the runner. Used by the admin API /evolve/steps
 * (server/src/evolve-loop/steps.ts), the host runner's mission CLI (step-*) and the runner's step functions (evolve/runner/steps/*).
 * Protected (evolve/protected.txt, S15-R1): the rules a step's measurement is bound to are checked here.
 *
 * Dependency-free (no zod, no node:*, erasable syntax only): the web, the server and the strip-types runner all import it. Hashing is done by
 * the callers (sha256 of `canonicalJson`). Every refusal throws a `StepInputError` with a fixed text and a field path taken from this file,
 * never from the input, so no id or file content can reach an error text (anti-gaming).
 */

export const STEP_FUNCTIONS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const;
export type StepFunction = (typeof STEP_FUNCTIONS)[number];
export const STEP_STATES = ['draft', 'frozen', 'closed', 'abandoned'] as const;
export type StepState = (typeof STEP_STATES)[number];
export const STEP_BATCHES = ['A', 'B'] as const;
export type StepBatch = (typeof STEP_BATCHES)[number];
export const STEP_DESIGN_STATES = ['pending-scrub', 'published'] as const;
export type StepDesignState = (typeof STEP_DESIGN_STATES)[number];
/** An event is written by one function, or is a `note` (an amendment's reason, a refusal). */
export const STEP_EVENT_FNS = [...STEP_FUNCTIONS, 'note'] as const;
export type StepEventFn = (typeof STEP_EVENT_FNS)[number];
export const STEP_ACTORS = ['runner', 'owner', 'controller'] as const;
export type StepActor = (typeof STEP_ACTORS)[number];
export const STEP_REQUEST_STATES = ['pending', 'claimed', 'done', 'refused'] as const;
export type StepRequestState = (typeof STEP_REQUEST_STATES)[number];
/**
 * The functions a request may name (S15-R1). F1 is filed only by the owner's freeze (POST /evolve/steps/:n/freeze, ruling R6): the site cannot
 * compute the code pins, so the runner claims the request, resolves the pool and the pins, and freezes through the CLI. F2's build is CLI
 * only in step 15 (S15-R4). POST /evolve/steps/:n/requests takes F3..F6 only.
 */
export const STEP_REQUEST_FNS = ['F1', 'F3', 'F4', 'F5', 'F6'] as const;
/** What a non-author sees of a draft that waits for the scrub (S15-R3): this title, an empty goal and no design. */
export const STEP_PENDING_TITLE = 'Waiting for the scrub';
/** The four go-live checks of F5 (S15-R7), in display order; F5 stores them in its event summary as booleans `check_<name>`. */
export const STEP_GOLIVE_CHECKS = ['runner', 'merged', 'outcome', 'sessions'] as const;

/** Step numbers, and the text caps the API, the CLI and the DB checks share. */
export const STEP_NUMBER = { min: 1, max: 9999 } as const;
export const STEP_TEXT_LIMITS = { title: 120, goal: 600, designMd: 100_000, textMd: 200_000, reason: 300 } as const;
/** An event summary: at most `keys` keys (`key` characters each), strings of at most `string` characters, number lists of at most `array` items. */
export const STEP_SUMMARY_LIMITS = { keys: 40, key: 40, string: 80, array: 500 } as const;
/** At most this many pending or claimed requests per step (a stuck runner cannot be flooded). */
export const STEP_OPEN_REQUESTS_MAX = 10;

/** A step's rules (S15-R2): a symbolic pool (selector, never ids), the screening, the selection, the calibration and the review budget. */
export interface StepRules {
  schema: 1;
  pool: {
    reserveFile: 'reserve.json'; reserveVersion: number; benchBase: string;
    excludeSet: { file: 'tasks.json'; version: number; splits: ('train' | 'holdout')[] };
    poolSha256: string; poolCount: number;
  };
  screening: { maxResults: number; earlyStopSame: number; countEarlierScreen: boolean; batchBResults: number; capMin: number; dailyCapMin: number };
  select: { pickLow: number; pickHigh: number; trainSize: number; powerBound: number };
  calibration: { trainRuns: number };
  reviews: { perDay: number };
}
/** The inclusive ranges of the numeric rules (and of F3's n, which lies within trainRuns). */
export const STEP_RULE_RANGES = {
  maxResults: [3, 20], earlyStopSame: [3, 20], batchBResults: [0, 12], capMin: [1, 2000], dailyCapMin: [1, 1440],
  trainRuns: [8, 32], perDay: [0, 10], trainSize: [8, 24],
} as const;
/** The ranges of the fields STEP_RULE_RANGES does not name (versions and the pool's size). */
const OTHER_RANGES = { reserveVersion: [1, 1000], excludeVersion: [1, 1000], poolCount: [1, 10_000] } as const;

export type StepRequestParams =
  | { fn: 'F1'; rules: StepRules }
  | { fn: 'F3'; base: string; n: number }
  | { fn: 'F4'; from?: string; to?: string; model: boolean }
  | { fn: 'F5' } | { fn: 'F6' };

export type StepSummary = Record<string, number | string | boolean | number[]>;
export interface StepEventDto { at: string; fn: StepFunction | 'note'; actor: 'runner' | 'owner' | 'controller'; summary: StepSummary; textMd: string | null }
export interface StepRequestDto { id: string; fn: StepFunction; state: string; reason: string | null; at: string }
export interface StepGoliveDto { line: string | null; stale: boolean; checks: { name: string; ok: boolean }[] }
export interface StepRulesDto { version: number; rules: StepRules; sha256: string; frozenAt: string; frozenBy: string }
/**
 * GET /evolve/steps (newest first) and GET /evolve/steps/:n; the write routes answer the step as it is after the write.
 * `designMd` is null for an administrator who is not the author of a draft that waits for the scrub (S15-R3). `rules` is the highest version.
 * `golive` comes from the newest F5 event only (its text is the line; its summary holds `stale` and the `check_*` booleans), null without one.
 */
export interface StepDto {
  number: number; title: string; goal: string; state: StepState; designMd: string | null; designState: 'pending-scrub' | 'published';
  rules: StepRulesDto | null; events: StepEventDto[]; requests: StepRequestDto[];
  golive: StepGoliveDto | null;
}

export const STEP_RULES_INVALID = 'The step rules are not valid.';
export const STEP_REQUEST_INVALID = 'The step request is not valid.';
export const STEP_SUMMARY_INVALID = 'The step event summary is not valid.';
/** A freeze without code pins, or with a pin that is not a path and a 40-hex git blob sha (S15-R2, ruling R6). */
export const STEP_PINS_INVALID = 'A freeze needs the code pins: each a path and its git blob sha.';
/** A refused input. `message` is one of the fixed texts above; `field` is a path of this file's schema (never a key or value of the input). */
export class StepInputError extends Error {
  readonly field: string;
  constructor(message: string, field: string) {
    super(message);
    this.name = 'StepInputError';
    this.field = field;
  }
}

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

const SUMMARY_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/**
 * An event summary (aggregates only, S15-R9): numbers, booleans, short strings (at most 80 characters) or lists of numbers, under plain keys.
 * Returns a fresh copy; throws a StepInputError (STEP_SUMMARY_INVALID) on an object, a null, a long string, a mixed list or a bad key.
 */
export function parseStepSummary(x: unknown): StepSummary {
  const M = STEP_SUMMARY_INVALID, L = STEP_SUMMARY_LIMITS;
  if (!isObj(x)) throw new StepInputError(M, 'summary');
  const entries = Object.entries(x);
  if (entries.length > L.keys) throw new StepInputError(M, 'summary');
  const out: StepSummary = {};
  for (const [k, v] of entries) {
    if (k.length > L.key || !SUMMARY_KEY.test(k)) throw new StepInputError(M, 'summary');
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (typeof v === 'string' && v.length <= L.string) out[k] = v;
    else if (Array.isArray(v) && v.length <= L.array && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = [...(v as number[])];
    else throw new StepInputError(M, 'summary');
  }
  return out;
}

const PIN_PATH = /^[A-Za-z0-9_.@+-]+(\/[A-Za-z0-9_.@+-]+)*$/;
/**
 * Code pins (S15-R2): a non-empty map of at most 50 repo-relative paths (no `.` or `..` segment) to 40-hex git blob shas. Returns a copy;
 * throws a StepInputError (STEP_PINS_INVALID) otherwise. An empty map is refused: a version is immutable, so it could never get pins later.
 */
export function parseCodePins(x: unknown): Record<string, string> {
  const bad = (): never => { throw new StepInputError(STEP_PINS_INVALID, 'codePins'); };
  if (!isObj(x)) return bad();
  const entries = Object.entries(x);
  if (entries.length < 1 || entries.length > 50) bad();
  const out: Record<string, string> = {};
  for (const [k, v] of entries) {
    if (k.length > 200 || !PIN_PATH.test(k) || k.split('/').some((seg) => seg === '.' || seg === '..') || !isHex(v, 40)) bad();
    out[k] = v as string;
  }
  return out;
}
