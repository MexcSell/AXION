/**
 * Evolution step 15 (S15-R1..R3): a step of the evolution process as data. The step record (design, state), its frozen rules (one immutable
 * row per version), its events (append-only, aggregates only) and the owner's requests for the runner. Used by the admin API /evolve/steps
 * (server/src/evolve-loop/steps.ts), the host runner's mission CLI (step-*) and the runner's step functions (evolve/runner/steps/*).
 * Protected (evolve/protected.txt, S15-R1): the rules a step's measurement is bound to are checked here.
 * Step 16 (S16-R1, R3, R7) adds rules schema 2 (a plan of phases, a pool the build produces with its pin forms), the plan request and event, and the
 * allow-listed string keys of an event summary. Schema 1 (step 15) is read exactly as before: its hash is unchanged. The runner's host copy
 * (evolve/runner/stepcli.ts) and the web's hash (web/src/features/evolution/stepHash.ts) are kept equal by server/test/evolve15-runner-copies.test.ts
 * and server/test/evolve16-contract.test.ts.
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
/** An event is written by one function, or is a `note` (an amendment's reason, a refusal) or a `plan` event (S16-R1: a phase's start, end or the arrival at ready). */
export const STEP_EVENT_FNS = [...STEP_FUNCTIONS, 'note', 'plan'] as const;
export type StepEventFn = (typeof STEP_EVENT_FNS)[number];
export const STEP_ACTORS = ['runner', 'owner', 'controller'] as const;
export type StepActor = (typeof STEP_ACTORS)[number];
export const STEP_REQUEST_STATES = ['pending', 'claimed', 'done', 'refused'] as const;
export type StepRequestState = (typeof STEP_REQUEST_STATES)[number];
/**
 * The functions a request may name (S15-R1, S16-R1). F1 is filed only by the owner's freeze (POST /evolve/steps/:n/freeze, ruling R6 of S15): the site cannot
 * compute the code pins, so the runner claims the request, resolves the pool and the pins, and freezes through the CLI. F2's build is CLI only in
 * step 15 (S15-R4); in step 16 the plan files it (phase `build`). `plan` is the owner's retry of a phase and `stop` ends the plan (S16-R1).
 * POST /evolve/steps/:n/requests takes F3..F5 and F6 `result` only.
 */
export const STEP_REQUEST_FNS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'plan', 'stop'] as const;
export type StepRequestFn = (typeof STEP_REQUEST_FNS)[number];
/** The phases of a plan, in their fixed order (S16-R1); a plan names a subsequence. */
export const STEP_PHASES = ['build', 'batchA', 'batchB', 'select', 'report'] as const;
export type StepPhase = (typeof STEP_PHASES)[number];
/** The marks a `plan` event records (S16-R1), and what a step can wait on (S16-R8). */
export const STEP_PLAN_MARKS = ['start', 'done', 'failed', 'ready'] as const;
export type StepPlanMark = (typeof STEP_PLAN_MARKS)[number];
export const STEP_WAITING_ON = ['runner', 'owner-freeze', 'owner-retry', 'owner-close', 'controller'] as const;
export type StepWaitingOn = (typeof STEP_WAITING_ON)[number];
/** A phase's attempts (S16-R1): at most 3, then only abandon or close remain. */
export const STEP_ATTEMPTS = { min: 1, max: 3 } as const;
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
/** The ranges of the fields STEP_RULE_RANGES does not name (versions and the pool's size; step 16: the build pool's missions and candidates). */
const OTHER_RANGES = {
  reserveVersion: [1, 1000], excludeVersion: [1, 1000], poolCount: [1, 10_000],
  mission: [1, 999_999], maxCandidates: [1, 400], currentSetVersion: [1, 1000],
} as const;

/** The three fields the runner's pool pin adds to a build pool's rules (S16-R3); a reserve pool carries the first two from its freeze. */
export const STEP_PIN_FIELDS = ['poolSha256', 'poolCount', 'poolFileSha256'] as const;
/** Step 15's reserve pool and `source: 'reserve'`; the pins are optional here, the parse form decides (S16-R3). */
export type StepPoolReserve = Omit<StepRules['pool'], 'poolSha256' | 'poolCount'> & { source: 'reserve'; poolSha256?: string; poolCount?: number };
/** A pool the build produces (S16-R3): symbolic, no ids. The three pins appear only on the runner's version 2. */
export type StepPoolBuild = {
  source: 'build';
  build: { base: string; missionFrom: number; missionTo: number; excludeCommitted: true; maxCandidates: number };
  poolSha256?: string; poolCount?: number; poolFileSha256?: string;
};
/** Rules schema 2 (S16-R1): step 15's rules plus a plan, a pool of either source and the current set the selection reproduces (S16-R5). */
export interface StepRules2 {
  schema: 2;
  plan: { kind: 'measure'; phases: StepPhase[] };
  pool: StepPoolReserve | StepPoolBuild;
  screening: StepRules['screening'];
  select: StepRules['select'] & { currentSet: { version: number; base: string } };
  calibration: StepRules['calibration'];
  reviews: StepRules['reviews'];
}
/** `StepRules` stays the schema 1 type. */
export type AnyStepRules = StepRules | StepRules2;
/**
 * What parseStepRules accepts (S16-R3): `draft` is schema 2 with no pin field at all; `frozen` (the default) is schema 1 as before, or schema 2 with
 * a reserve pool carrying poolSha256 and poolCount (and no file pin) or a build pool with no pin; `pinned` is schema 2 with a build pool and all three pins.
 */
export type StepRulesForm = 'draft' | 'frozen' | 'pinned';

export type StepRequestParams =
  | { fn: 'F1'; rules: AnyStepRules }
  | { fn: 'F2'; phase: 'build'; attempt: number }
  | { fn: 'F3'; base: string; n: number } | { fn: 'F3'; mode: 'select'; phase: 'select'; attempt: number }
  | { fn: 'F4'; from?: string; to?: string; model: boolean }
  | { fn: 'F5' }
  | { fn: 'F6'; kind: 'result'; phase?: 'report'; attempt?: number }
  | { fn: 'plan'; phase: 'batchA' | 'batchB'; attempt: number }
  | { fn: 'stop' };

export type StepSummary = Record<string, number | string | boolean | number[]>;
export interface StepEventDto { at: string; fn: StepEventFn; actor: 'runner' | 'owner' | 'controller'; summary: StepSummary; textMd: string | null }
/** A request of the step; one of the plan also names its `phase` and `attempt` (both absent, not null, on any other request). */
export interface StepRequestDto { id: string; fn: StepRequestFn; state: string; reason: string | null; at: string; phase?: StepPhase; attempt?: number }
export interface StepGoliveDto { line: string | null; stale: boolean; checks: { name: string; ok: boolean }[] }
export interface StepRulesDto { version: number; rules: AnyStepRules; sha256: string; frozenAt: string; frozenBy: string }
/** One phase of a step's plan as the runner computed it (S16-R1, R8); `at` is the time of its last mark, `reason` a fixed text of a failure; both are absent (not null) when there is none. */
export interface StepPhaseDto { phase: StepPhase; state: 'todo' | 'running' | 'done' | 'failed'; attempt: number; at?: string; reason?: string }
/**
 * GET /evolve/steps (newest first) and GET /evolve/steps/:n; the write routes answer the step as it is after the write.
 * `designMd` is null for an administrator who is not the author of a draft that waits for the scrub (S15-R3). `rules` is the highest version.
 * `golive` comes from the newest F5 event only (its text is the line; its summary holds `stale` and the `check_*` booleans), null without one.
 * Step 16 (S16-R1, R8): `draftRules` is the draft's rules (schema 2, no pin; null without one), `phases` the plan's phases (empty without a plan),
 * `waitingOn` who the step waits for and `attention` whether a phase failed and needs the owner.
 */
export interface StepDto {
  number: number; title: string; goal: string; state: StepState; designMd: string | null; designState: 'pending-scrub' | 'published';
  rules: StepRulesDto | null; events: StepEventDto[]; requests: StepRequestDto[];
  golive: StepGoliveDto | null;
  draftRules: StepRules2 | null; phases: StepPhaseDto[]; waitingOn: StepWaitingOn | null; attention: boolean;
}

export const STEP_RULES_INVALID = 'The step rules are not valid.';
export const STEP_REQUEST_INVALID = 'The step request is not valid.';
export const STEP_SUMMARY_INVALID = 'The step event summary is not valid.';
/** A freeze without code pins, or with a pin that is not a path and a 40-hex git blob sha (S15-R2, ruling R6 of S15). */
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
 * The allow-list of requests (S15-R1, S16-R1, R7): a function name plus typed parameters with ranges, nothing else. F1's rules pass parseStepRules (schema 2 in
 * the `draft` form, schema 1 as before);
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

const SUMMARY_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
/**
 * The only keys whose value may be a string (S16-R10 item 11): the string keys every step 15 writer uses (F2's `stage`, `phase` and `refused`,
 * F4's `refused`, `from12` and `to12`, F5's `sha12`, F6's `version`, the freeze's `rulesSha256` and `previousSha256`, a close's `state` and `from`),
 * `verdict`, and the plan's `phase`, `mark`, `waitingOn`, `kind` and `reason`. Any other key holds a number, a boolean or a list of numbers.
 */
export const STEP_SUMMARY_STRING_KEYS: readonly string[] = [
  'stage', 'phase', 'refused', 'sha12', 'from12', 'to12', 'version', 'rulesSha256', 'previousSha256', 'state', 'from', 'verdict',
  'mark', 'waitingOn', 'kind', 'reason',
];
/**
 * An event summary (aggregates only, S15-R9): numbers, booleans or lists of numbers under plain keys, and short strings (at most 80 characters)
 * under the keys of STEP_SUMMARY_STRING_KEYS only. Returns a fresh copy; throws a StepInputError (STEP_SUMMARY_INVALID) on an object, a null, a
 * string under another key, a long string, a mixed list or a bad key.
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
    else if (typeof v === 'string' && v.length <= L.string && STEP_SUMMARY_STRING_KEYS.includes(k)) out[k] = v;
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
