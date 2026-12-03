// Step 7 (Task 1): the pure population logic of the self-improvement runner: a pool of strategy texts, a parent drawn with a
// novelty term, the near-duplicate refusal, racing, the paired promotion check, admission and eviction, the A/A margin and the
// budget rules (design §5.3-§5.6, rulings S7-R15..R18). No I/O: every function takes its inputs and returns a value.
// Anti-gaming: a behaviour descriptor (per-task outcomes) lives only in these types, in memory; no function here puts one, a task
// id or a per-task result into a returned `reason`. The reasons hold counts only.
import { createHash } from 'node:crypto';
import { normalize } from './selfimprove.ts';
import { isQuotaError } from './limits.ts';
import type { BenchRunRow } from './bench.ts';
import type { HistoryEntry } from './loop.ts';
import { repeatSubset, sequentialStep } from './calibrate.ts';
import type { SeqStep } from './calibrate.ts';

// Step 8 (design §5.1-§5.3): the sequential rule has one source, calibrate.ts.
export { SEQUENTIAL, sequentialStep } from './calibrate.ts';
export type { SeqStep } from './calibrate.ts';

const DAY_MS = 24 * 3600 * 1000;

export const POPULATION = {
  poolMax: 5,
  /** nearest neighbours in the novelty mean */
  k: 3,
  /** the weight of novelty in `f + λn` */
  lambda: 0.5,
  /** the active's least share of a draw */
  activeMinWeight: 0.10,
  /** a child whose text distance to any archive member is under this is refused before any bench run */
  nearDuplicate: 0.15,
  /** a child at most this many train tasks behind the active may join the pool */
  admitBehind: 2,
  /** a novel child needs at least this fitness */
  admitNovelFitness: 0.5,
  /** a member younger than this never leaves the pool */
  evictProtectMs: 3 * DAY_MS,
  marginMin: 2,
  marginMax: 4,
  weeklyEngineerMin: 240,
  oneOffEngineerMin: 150,
  quotaCourtesyMs: DAY_MS,
  stoppedPerPurposePerDay: 2,
  /** how many neighbour texts the proposer gets */
  neighbours: 2,
  /** S8-R13: a cycle starts only when the week's engineer minutes plus this stay within `weeklyEngineerMin` */
  cycleReserveMin: 70,
  /** S8-R13: a re-judge member starts only when the week's engineer minutes plus this stay within `weeklyEngineerMin` */
  rejudgeReserveMin: 45,
  /** S8-R13: the engineer minutes the re-judge may spend on one base */
  rejudgeCapMin: 60,
} as const;

// ---- behaviour and text descriptors ----

export type TaskOutcome = 'solved' | 'judge' | 'gates' | 'other';

/** a bench task result as a descriptor entry: solved, judge tests failed, gates failed, or anything else (stopped, error, no change) */
export function outcomeOf(r: { solved: boolean; failedStep: string | null }): TaskOutcome {
  if (r.solved) return 'solved';
  if (r.failedStep === 'judge') return 'judge';
  if (r.failedStep === 'gates') return 'gates';
  return 'other';
}

/** S7-R15: the set of distinct words of a text: normalized, lower-cased, punctuation (not hyphens) turned into a space; a token of hyphens only (a bullet) is not a word */
export function wordSet(text: string): Set<string> {
  const words = normalize(text).toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ').split(/\s+/).filter((w) => w !== '' && !/^-+$/.test(w));
  return new Set(words);
}

/** 1 − Jaccard; two empty sets are 0 apart */
export function textDistance(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : 1 - shared / union;
}

export type Member = {
  version: number;
  parent: number | null;
  text: Set<string>;
  /** per-task outcomes on the train tasks; null without a complete train result (a raced-out run never counts) */
  behaviour: Map<string, TaskOutcome> | null;
  fitness: number | null;
  engineerSeconds: number | null;
  inPool: boolean;
  joinedAt: number | null;
  active: boolean;
};

/** half behaviour, half text when both members have a behaviour (and there are train tasks); the text distance otherwise */
export function distance(a: Member, b: Member, trainIds: string[]): number {
  const text = textDistance(a.text, b.text);
  if (!a.behaviour || !b.behaviour || trainIds.length === 0) return text;
  let differ = 0;
  for (const id of trainIds) if (a.behaviour.get(id) !== b.behaviour.get(id)) differ++;
  return 0.5 * (differ / trainIds.length) + 0.5 * text;
}

/** the mean distance to the min(k, others) nearest other members; 1 when alone */
export function novelty(m: Member, archive: Member[], trainIds: string[]): number {
  const d = archive.filter((o) => o.version !== m.version).map((o) => distance(m, o, trainIds)).sort((x, y) => x - y);
  if (d.length === 0) return 1;
  const near = d.slice(0, Math.min(POPULATION.k, d.length));
  return near.reduce((s, x) => s + x, 0) / near.length;
}

// ---- the draw ----

/** the first 6 bytes of sha256(seed) as a number in [0, 1) */
const unit = (seed: string): number => createHash('sha256').update(seed).digest().readUIntBE(0, 6) / 2 ** 48;

/**
 * §5.4 step 1: a member's weight is proportional to (fitness + λ × novelty)² (a null fitness is 0; all zero is uniform), the active
 * gets at least `activeMinWeight` (the others are scaled to the rest), and the pick walks the cumulative weights in ascending
 * version order with a number derived from the seed.
 */
export function drawParent(
  pool: { version: number; fitness: number | null; novelty: number; active: boolean }[],
  seed: string,
): { chosen: number; weights: { version: number; fitness: number | null; novelty: number; weight: number }[] } {
  if (pool.length === 0) throw new Error('drawParent: the pool is empty');
  const sorted = [...pool].sort((a, b) => a.version - b.version);
  const raw = sorted.map((p) => ((p.fitness ?? 0) + POPULATION.lambda * p.novelty) ** 2);
  const total = raw.reduce((s, x) => s + x, 0);
  let w = total > 0 && Number.isFinite(total) ? raw.map((x) => x / total) : sorted.map(() => 1 / sorted.length);
  const ai = sorted.findIndex((p) => p.active);
  if (ai >= 0 && w[ai] < POPULATION.activeMinWeight) {
    const rest = 1 - w[ai];
    const scale = rest > 0 ? (1 - POPULATION.activeMinWeight) / rest : 0;
    w = w.map((x, i) => (i === ai ? POPULATION.activeMinWeight : x * scale));
  }
  const weights = sorted.map((p, i) => ({ version: p.version, fitness: p.fitness, novelty: p.novelty, weight: w[i] }));
  const r = unit(seed);
  let cum = 0;
  let chosen = weights[weights.length - 1].version;
  for (const x of weights) {
    cum += x.weight;
    if (r < cum) { chosen = x.version; break; }
  }
  return { chosen, weights };
}

// ---- neighbours and the near-duplicate refusal (text only) ----

/** the order of equal distances: fewer engineer seconds, then the lower version (unknown seconds last) */
const tieOrder = (a: { engineerSeconds: number | null; version: number }, b: { engineerSeconds: number | null; version: number }): number =>
  (a.engineerSeconds ?? Infinity) - (b.engineerSeconds ?? Infinity) || a.version - b.version;

const byTextDistance = (text: Set<string>, archive: Member[], exclude?: number) =>
  archive
    .filter((m) => m.version !== exclude)
    .map((m) => ({ version: m.version, engineerSeconds: m.engineerSeconds, d: textDistance(text, m.text) }))
    .sort((a, b) => a.d - b.d || tieOrder(a, b));

/** §5.4 step 2: the versions of the n archive members nearest the parent by text, the parent excluded */
export function neighbours(parent: Member, archive: Member[], n: number = POPULATION.neighbours): number[] {
  return byTextDistance(parent.text, archive, parent.version).slice(0, n).map((x) => x.version);
}

/** §5.4 step 4: the nearest archive member when it is closer than `nearDuplicate`, else null */
export function nearDuplicate(child: Set<string>, archive: Member[]): { version: number; distance: number } | null {
  const [nearest] = byTextDistance(child, archive);
  return nearest && nearest.d < POPULATION.nearDuplicate - 1e-12 ? { version: nearest.version, distance: nearest.d } : null;
}

// ---- racing and promotion ----

/**
 * S7-R16: the child can reach neither pool route nor promotion: even all `remaining` tasks solved leave it under
 * min(ceil(0.5 × N), activeSolved − 2). An active with 2 or fewer solved never races a child out.
 */
export function racedOut(solved: number, remaining: number, trainTotal: number, activeSolved: number): boolean {
  const bar = Math.min(Math.ceil(0.5 * trainTotal), activeSolved - 2);
  return bar > 0 && solved + remaining < bar;
}

/** over the active's tasks: wins = the child solves and the active does not, losses = the reverse (a task the child lacks is unsolved) */
export function paired(child: Map<string, boolean>, active: Map<string, boolean>): { wins: number; losses: number } {
  let wins = 0;
  let losses = 0;
  for (const [id, a] of active) {
    const c = child.get(id) === true;
    if (c && !a) wins++;
    else if (!c && a) losses++;
  }
  return { wins, losses };
}

const whole = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
const fmt = (m: number) => (Math.round(m * 10) / 10).toString();

/**
 * §5.6: against the active on the same train tasks: paired wins − losses ≥ margin; then (as step 4's `decide`) a holdout at least
 * the active's and engineer minutes at most 1.5 × the active's. `trainOk` says whether the train part passed (the caller runs the
 * holdout only then). The reason holds counts only.
 */
export function promoteCheck(o: {
  child: { perTask: Map<string, boolean>; holdout?: number; minutes: number; trainTotal: number };
  active: { perTask: Map<string, boolean>; holdout: number; minutes: number; trainTotal: number };
  margin: number;
}): { promote: boolean; trainOk: boolean; reason: string } {
  const { child, active, margin } = o;
  if (child.trainTotal !== active.trainTotal) {
    return { promote: false, trainOk: false, reason: `refused: the train totals differ (${child.trainTotal} vs ${active.trainTotal}): not the same task set` };
  }
  const { wins, losses } = paired(child.perTask, active.perTask);
  if (!Number.isFinite(margin) || wins - losses < margin) {
    return { promote: false, trainOk: false, reason: `refused: ${wins} wins and ${losses} losses against the active (a net of ${margin} needed)` };
  }
  const train = `${wins} wins, ${losses} losses`;
  if (child.holdout === undefined) return { promote: false, trainOk: true, reason: `refused: no holdout score (${train})` };
  if (!whole(child.holdout) || !whole(active.holdout)) return { promote: false, trainOk: true, reason: 'refused: a holdout score is not a whole count' };
  if (![child.minutes, active.minutes].every((m) => typeof m === 'number' && Number.isFinite(m) && m >= 0)) {
    return { promote: false, trainOk: true, reason: 'refused: the engineer minutes are not usable' };
  }
  if (child.holdout < active.holdout) {
    return { promote: false, trainOk: true, reason: `refused: holdout ${child.holdout} vs the active's ${active.holdout} (not worse needed)` };
  }
  if (!(child.minutes <= 1.5 * active.minutes)) {
    return { promote: false, trainOk: true, reason: `refused: engineer ${fmt(child.minutes)} min vs the active's ${fmt(active.minutes)} min (at most 1.5×)` };
  }
  return {
    promote: true, trainOk: true,
    reason: `promoted: ${train}, holdout ${child.holdout} vs ${active.holdout}, engineer ${fmt(child.minutes)} vs ${fmt(active.minutes)} min`,
  };
}

// ---- the pool ----

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/**
 * §5.5: a child that was not promoted joins the pool when it is at most `admitBehind` train tasks behind the active, or when its
 * novelty is above the pool's median and its fitness at least `admitNovelFitness`.
 */
export function admit(o: { childFitness: number; childNovelty: number; activeFitness: number; trainTotal: number; poolNovelties: number[] }): { admit: boolean; reason: string } {
  const behind = (o.activeFitness - o.childFitness) * o.trainTotal;
  if (behind <= POPULATION.admitBehind + 1e-9) return { admit: true, reason: `admitted: at most ${POPULATION.admitBehind} tasks behind the active` };
  const med = median(o.poolNovelties);
  if (o.childNovelty > med && o.childFitness >= POPULATION.admitNovelFitness) {
    return { admit: true, reason: `admitted: novelty ${o.childNovelty.toFixed(2)} above the pool's median ${med.toFixed(2)}, fitness ${o.childFitness.toFixed(2)}` };
  }
  return {
    admit: false,
    reason: `not admitted: ${Math.round(behind * 10) / 10} tasks behind the active, novelty ${o.childNovelty.toFixed(2)} vs the pool's median ${med.toFixed(2)}, fitness ${o.childFitness.toFixed(2)}`,
  };
}

/**
 * §5.5, S7-R18: the member that leaves a full pool: the lowest `f + λn` (null fitness is 0), never the active, never one that
 * joined less than `evictProtectMs` ago. Equal scores leave the one ranked lower by the tie rule (more engineer seconds, then the
 * higher version). null when nobody may leave: the caller then refuses the admission ("pool full").
 */
export function evictee(
  pool: { version: number; fitness: number | null; novelty: number; active: boolean; joinedAt: number; engineerSeconds?: number | null }[],
  now: number,
): number | null {
  const score = (p: { fitness: number | null; novelty: number }) => (p.fitness ?? 0) + POPULATION.lambda * p.novelty;
  const eligible = pool.filter((p) => !p.active && now - p.joinedAt >= POPULATION.evictProtectMs);
  if (eligible.length === 0) return null;
  const rank = (a: (typeof eligible)[number], b: (typeof eligible)[number]) => {
    const d = score(a) - score(b);
    if (Math.abs(d) > 1e-12) return d;
    return -tieOrder({ engineerSeconds: a.engineerSeconds ?? null, version: a.version }, { engineerSeconds: b.engineerSeconds ?? null, version: b.version });
  };
  return [...eligible].sort(rank)[0].version;
}

// ---- the A/A margin ----

/** S7-R13: the margin is 2 to 4 and only rises */
export function nextMargin(flipCount: number, current: number | null): number {
  return Math.min(POPULATION.marginMax, Math.max(POPULATION.marginMin, flipCount, current ?? 0));
}

/** a task is solved when it was solved in either run */
export function mergeAA(a: Map<string, boolean>, b: Map<string, boolean>): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const id of new Set([...a.keys(), ...b.keys()])) out.set(id, a.get(id) === true || b.get(id) === true);
  return out;
}

/** the number of tasks whose result differs between two runs (a task missing from one run is unsolved there) */
export function flips(a: Map<string, boolean>, b: Map<string, boolean>): number {
  let n = 0;
  for (const id of new Set([...a.keys(), ...b.keys()])) if ((a.get(id) === true) !== (b.get(id) === true)) n++;
  return n;
}

// ---- courtesy and budget ----

/**
 * a quota line in the last `quotaCourtesyMs` (a usage-limit or rate-limit error in a line's `reason` or `error`, or an `event` of
 * `quota`): the newest one's reason text, else null. The cycle then does not start.
 */
export function quotaCourtesy(h: HistoryEntry[], now: number): string | null {
  let best: { at: number; text: string } | null = null;
  for (const e of h) {
    const at = Date.parse(e.at);
    if (!Number.isFinite(at) || at <= now - POPULATION.quotaCourtesyMs) continue;
    const error = (e as { error?: unknown }).error;
    const texts = [e.reason, typeof error === 'string' ? error : undefined].filter((t): t is string => typeof t === 'string');
    const isQuotaEvent = (e.event as string) === 'quota';
    const hit = texts.find((t) => isQuotaError(t));
    if (!hit && !isQuotaEvent) continue;
    if (!best || at >= best.at) best = { at, text: hit ?? e.reason ?? 'the usage limit was reached' };
  }
  return best ? best.text : null;
}

/**
 * §6, S7-R17: a normal cycle over the weekly engineer minutes, or one-off work (A/A, seeding) over its own cap, is refused; the
 * reason is recorded as outcome `budget`. `oneOffSeconds` counts completed one-off runs only; one-off work is outside the weekly
 * minutes.
 */
export function budgetCheck(o: { weekSeconds: number; oneOffSeconds: number; oneOff: boolean }): string | null {
  const min = (s: number) => Math.round(s / 6) / 10;
  if (o.oneOff) {
    return o.oneOffSeconds > POPULATION.oneOffEngineerMin * 60
      ? `the one-off work has used ${min(o.oneOffSeconds)} engineer minutes (cap ${POPULATION.oneOffEngineerMin})` : null;
  }
  return o.weekSeconds > POPULATION.weeklyEngineerMin * 60
    ? `this week's engineer time is ${min(o.weekSeconds)} minutes (cap ${POPULATION.weeklyEngineerMin})` : null;
}

/** only the runs of that bench base: a score of another base is never comparable */
export function membersOf(runs: BenchRunRow[], benchBase: string): BenchRunRow[] {
  return runs.filter((r) => r.benchBase === benchBase);
}

// ---- step 8: the mean score (design §5.1-§5.3, S8-R11, S8-R13). Counts and means only in every reason. ----

/** runs that cover every train task / runs that cover a subset; compared as strings: `BenchPurpose` gains the subset values in a later task */
export const FULL_PURPOSES = ['cycle', 'manual', 'aa', 'seed'] as const;
export const SUBSET_PURPOSES = ['repeat', 'rejudge'] as const;
const isFull = (purpose: string): boolean => (FULL_PURPOSES as readonly string[]).includes(purpose);
const isSubset = (purpose: string): boolean => (SUBSET_PURPOSES as readonly string[]).includes(purpose);

/** Σ over `trainIds` of (solved / the runs that include the task); a task no run includes adds 0 */
export function meanOf(trainIds: string[], runs: Map<string, boolean>[]): number {
  let sum = 0;
  for (const id of trainIds) {
    let solved = 0;
    let of = 0;
    for (const r of runs) {
      if (!r.has(id)) continue;
      of++;
      if (r.get(id)) solved++;
    }
    if (of > 0) sum += solved / of;
  }
  return sum;
}

export type MeanScore = {
  /** the runs the mean is over: the used full runs + repeatRuns + rejudgeRuns */
  runs: number;
  /** every complete full train run of the version on the base (S8-R11's "exactly one") */
  fullRuns: number;
  repeatRuns: number;
  rejudgeRuns: number;
  mean: number;
  /** the oldest used full run's solved count, and its per-task map and id */
  firstSolved: number;
  /** the mean of the used full runs' engineer seconds */
  engineerSeconds: number;
  first: Map<string, boolean>;
  firstRun: string;
};

const startedMs = (r: BenchRunRow): number => Date.parse(r.startedAt);
const oldestFirst = (a: BenchRunRow, b: BenchRunRow): number => startedMs(a) - startedMs(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const resultMap = (r: BenchRunRow): Map<string, boolean> => new Map((r.results ?? []).map((x) => [x.taskId, x.solved] as [string, boolean]));

/**
 * §5.1: the version's score on the base from its `done` train runs. Full runs: a full purpose and results naming exactly `trainIds`.
 * With 2 or more full `aa` runs the two newest `aa` runs are used (the active, also after it retired); otherwise the oldest full run
 * (a later manual run never orphans a child's repeats). Subset runs (`repeat`, `rejudge`): results all in `trainIds`, started after the
 * oldest used full run; the oldest 2. null without a full run.
 */
export function meanScore(runs: BenchRunRow[], o: { version: number; benchBase: string; trainIds: string[] }): MeanScore | null {
  const mine = runs.filter((r) => r.strategyVersion === o.version && r.benchBase === o.benchBase && r.split === 'train' && r.state === 'done' && r.results !== null);
  const train = new Set(o.trainIds);
  const exact = (r: BenchRunRow): boolean => {
    const ids = r.results!.map((x) => x.taskId);
    return ids.length === train.size && new Set(ids).size === ids.length && ids.every((id) => train.has(id));
  };
  const full = mine.filter((r) => isFull(r.purpose) && exact(r)).sort(oldestFirst);
  if (full.length === 0) return null;
  const aa = full.filter((r) => r.purpose === 'aa');
  const usedFull = aa.length >= 2 ? aa.slice(-2) : [full[0]!];
  const firstRun = usedFull[0]!;
  const subsets = mine
    .filter((r) => isSubset(r.purpose) && r.results!.length > 0 && r.results!.every((x) => train.has(x.taskId)) && startedMs(r) > startedMs(firstRun))
    .sort(oldestFirst)
    .slice(0, 2);
  const used = [...usedFull, ...subsets];
  const first = resultMap(firstRun);
  return {
    runs: used.length,
    fullRuns: full.length,
    repeatRuns: subsets.filter((r) => r.purpose === 'repeat').length,
    rejudgeRuns: subsets.filter((r) => r.purpose === 'rejudge').length,
    mean: meanOf(o.trainIds, used.map(resultMap)),
    firstSolved: o.trainIds.filter((id) => first.get(id) === true).length,
    engineerSeconds: usedFull.reduce((s, r) => s + r.engineerSeconds, 0) / usedFull.length,
    first,
    firstRun: firstRun.id,
  };
}

/** §5.3: T1's `repeatSubset` over `trainIds`; a task's known record is its share across `others` (every complete full train run on the base but the child's run 1); sorted */
export function repeatSubsetOf(o: { trainIds: string[]; others: Map<string, boolean>[]; first: Map<string, boolean> }): string[] {
  const known = (id: string): { solved: number; of: number } => {
    let solved = 0;
    let of = 0;
    for (const r of o.others) {
      if (!r.has(id)) continue;
      of++;
      if (r.get(id)) solved++;
    }
    return { solved, of };
  };
  return repeatSubset(o.trainIds, known, (id) => o.first.get(id) === true).sort();
}

/** §5.2: the sequential step after run k and its reason (counts and means only) */
export function sequentialDecision(o: { k: 1 | 2 | 3; childMean: number; activeMean: number; activeRuns: number }): { step: SeqStep; d: number; reason: string } {
  const d = o.childMean - o.activeMean;
  const step = sequentialStep(o.k, d);
  const C = o.childMean.toFixed(1);
  const A = o.activeMean.toFixed(1);
  const n = o.activeRuns;
  let reason: string;
  if (o.k === 1) {
    reason = step === 'refuse'
      ? `refused: mean ${C} over 1 run vs the active's ${A} over ${n} (+1 needed to continue)`
      : `continue: mean ${C} over 1 run vs the active's ${A} over ${n} (+1 reached; a repeat run follows)`;
  } else if (o.k === 2) {
    reason = step === 'refuse'
      ? `refused: mean ${C} over 2 runs vs the active's ${A} over ${n} (+2 needed to pass, +1 to continue)`
      : step === 'continue'
        ? `continue: mean ${C} over 2 runs vs the active's ${A} over ${n} (+1 reached, +2 needed to pass; a third run follows)`
        : `train passed: mean ${C} over 2 runs vs ${A} (+2 needed)`;
  } else {
    reason = step === 'pass'
      ? `train passed: mean ${C} over 3 runs vs ${A} (+1.33 needed)`
      : `refused: mean ${C} over 3 runs vs the active's ${A} over ${n} (+1.33 needed to pass)`;
  }
  return { step, d, reason };
}

/** §5.2 step 4 (promoteCheck's second half): the same holdout task set, a holdout not worse, engineer minutes at most 1.5 × the active's */
export function finalCheck(o: {
  child: { holdout: number; holdoutTotal: number; minutes: number };
  active: { holdout: number; holdoutTotal: number; minutes: number };
}): { promote: boolean; reason: string } {
  const { child, active } = o;
  if (child.holdoutTotal !== active.holdoutTotal) {
    return { promote: false, reason: `refused: the holdout totals differ (${child.holdoutTotal} vs ${active.holdoutTotal}): not the same task set` };
  }
  if (child.holdout < active.holdout) {
    return { promote: false, reason: `refused: holdout ${child.holdout} vs the active's ${active.holdout} (not worse needed)` };
  }
  if (!(child.minutes <= 1.5 * active.minutes)) {
    return { promote: false, reason: `refused: engineer ${fmt(child.minutes)} min vs the active's ${fmt(active.minutes)} min (at most 1.5×)` };
  }
  return { promote: true, reason: `holdout ${child.holdout} vs ${active.holdout}, engineer ${fmt(child.minutes)} vs ${fmt(active.minutes)} min` };
}

export const oneDecimal = (x: number): number => Math.round(x * 10) / 10;

/** the pool row's aggregates from a mean score: `fitness` = mean / N clamped to 0..1 */
export function poolAggregates(ms: MeanScore, trainTotal: number): {
  fitness: number; trainSolved: number; trainTotal: number; engineerSeconds: number; runs: number; meanSolved: number;
} {
  const fitness = trainTotal > 0 ? Math.min(1, Math.max(0, ms.mean / trainTotal)) : 0;
  return { fitness, trainSolved: ms.firstSolved, trainTotal, engineerSeconds: Math.round(ms.engineerSeconds), runs: ms.runs, meanSolved: ms.mean };
}

/**
 * S8-R11: the pool members the re-judge goes over: in the pool, not the active, never re-judged, exactly one full run and no repeat
 * run (a child already judged by the sequential rule is not re-judged), and a first run that clears run 1 of the rule. Highest d1
 * first, then the lower version.
 */
export function rejudgeQueue(
  members: { version: number; inPool: boolean; active: boolean; score: MeanScore | null; rejudgedAt: string | null }[],
  activeMean: number,
): { version: number; d1: number }[] {
  const out: { version: number; d1: number }[] = [];
  for (const m of members) {
    if (!m.inPool || m.active || m.rejudgedAt !== null || m.score === null) continue;
    if (m.score.fullRuns !== 1 || m.score.repeatRuns !== 0) continue;
    const d1 = m.score.firstSolved - activeMean;
    if (sequentialStep(1, d1) === 'continue') out.push({ version: m.version, d1 });
  }
  return out.sort((a, b) => b.d1 - a.d1 || a.version - b.version);
}

/** S8-R13: a cycle reserves `cycleReserveMin` more engineer minutes; over the week's cap it does not start */
export function cycleBudget(weekSeconds: number): string | null {
  const min = (s: number) => fmt(s / 60);
  return weekSeconds + POPULATION.cycleReserveMin * 60 > POPULATION.weeklyEngineerMin * 60
    ? `this week's engineer time is ${min(weekSeconds)} minutes; a cycle reserves ${POPULATION.cycleReserveMin} more (cap ${POPULATION.weeklyEngineerMin})` : null;
}

/** S8-R13: before a re-judge member starts (a started one finishes): the week's cap, then the re-judge's own cap on the base */
export function rejudgeBudget(o: { weekSeconds: number; rejudgeSeconds: number; started: boolean }): { stop: 'week' | 'cap'; reason: string } | null {
  if (o.started) return null;
  const min = (s: number) => fmt(s / 60);
  if (o.weekSeconds + POPULATION.rejudgeReserveMin * 60 > POPULATION.weeklyEngineerMin * 60) {
    return {
      stop: 'week',
      reason: `this week's engineer time is ${min(o.weekSeconds)} minutes; a re-judge member reserves ${POPULATION.rejudgeReserveMin} more (cap ${POPULATION.weeklyEngineerMin})`,
    };
  }
  if (o.rejudgeSeconds + POPULATION.rejudgeReserveMin * 60 > POPULATION.rejudgeCapMin * 60) {
    return {
      stop: 'cap',
      reason: `the re-judge has used ${min(o.rejudgeSeconds)} of its ${POPULATION.rejudgeCapMin} engineer-minutes on this base; a member reserves ${POPULATION.rejudgeReserveMin}`,
    };
  }
  return null;
}
