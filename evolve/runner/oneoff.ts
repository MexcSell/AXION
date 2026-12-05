// Evolution step 7 (Task 4a, design §5.2, §5.5, §6; rulings S7-R12, S7-R13, S7-R17, S7-R19): the one-off go-live work on a new bench
// base, one bench run per idle tick, before any population cycle:
//   the active's two A/A runs (train, purpose `aa`) → the promotion margin M = nextMargin(flips) (`bench-margin`, raise-only) →
//   seeding (purpose `seed`): a train run of every version in `strategy-list` that is not a candidate and not the active, at most 3:
//   the versions that were ever active first (v1 always), then the refused ones, newest first within each (final review F2); on a
//   version 3 or 4 task set (step 12, S12-R6; step 13, S13-R4: the previous set's base) first the non-active members of the previous base's pool, highest mean first (seedTargets); each
//   joining the pool (`population-set`) → one holdout run of the active → the active joins the pool with
//   its merged A/A result (the last write: the one-off work is over once the margin is set and the active is a pool member).
// Completion is read from the mission CLI on every call (`bench-margin`, `population-list`, `bench-results`, `bench-cached`),
// never from runner-history, so a restart continues with the next missing item and never repeats a completed one.
// The one-off cap (S7-R17): over 180 engineer-minutes (step 12, S12-R6; 150 before) of completed `aa`/`seed` runs on the base (`bench-usage` oneOffSeconds), the
// work ends as it is: one A/A run → its result is the active's, M = 3; none → the active's newest `done` train run, M = 3; versions
// not yet seeded stay out. A stopped or failed one-off run counts toward the weekly budget instead (the CLI's bench-usage; step 9: benchWeeklyMinutes, 240 by default).
// The cap branch runs once, also when the cap is crossed by the last seed run: it is over only once it joined the A/A's active
// (oneOffOver, final review I1); its `ended` line is written once.
// S7-R12: after 2 stopped (or failed) runs of one purpose in a UTC day (runner-history), that purpose waits for the next day.
// Step 8 (S8-R2): a pool row's aggregates are the version's mean score over its runs (poolAggregates: fitness = mean / N, the
// first run's count, runs, the mean), as the cycle writes them; the behaviour (novelty) stays step 7's (S8-R14).
// Anti-gaming: per-task results are read here only to compute aggregates, flips and the novelty (population.ts); no history
// line, population reason or log names a task. Everything goes through RunnerEffects; oneOffStep never throws.

import { budgetCheck, flips, FULL_PURPOSES, meanScore, mergeAA, membersOf, nextMargin, novelty, oneDecimal, outcomeOf, POPULATION, poolAggregates, quotaCourtesy, wordSet } from './population.ts';
import type { MeanScore, Member, TaskOutcome } from './population.ts';
import { APPROVE_WAITING, MISSION_CLAIMABLE, parseTaskSet, runBench } from './bench.ts';
import type { BenchOutcome, BenchPurpose, BenchRunRow, BenchTaskSet, CliStrategyRow } from './bench.ts';
import type { HistoryEntry, RunnerEffects, WriteResult } from './loop.ts';
import type { StrategyBench } from './selfimprove.ts';
import { redactSecrets } from './gates.ts';
import { storable } from './loop.ts';
import { isQuotaError } from './limits.ts';

// ---- the mission CLI's population commands (MissionCli extends these; effects.ts; only to an image with `population: true`) ----

/** `population-list`'s member (PopulationMemberDto): aggregates only, never a descriptor or a per-task result */
export type PopulationMember = {
  version: number; inPool: boolean; joinedAt: string; leftAt: string | null; leftReason: string | null;
  fitness: number | null; novelty: number | null; trainSolved: number | null; trainTotal: number | null; engineerSeconds: number;
  /** step 8: the train runs behind the row, their mean solved count, and the member's one re-judge (null on an older row) */
  runs: number | null; meanSolved: number | null; rejudgedAt: string | null; rejudgeReason: string | null;
};
/** `population-set`: an upsert of one version's row on one base; a number left out keeps its stored value; `reason` 1..300 characters */
export type PopulationSetBody = {
  benchBase: string; version: number; inPool: boolean; reason: string;
  fitness?: number; novelty?: number; trainSolved?: number; trainTotal?: number; engineerSeconds?: number;
  /** step 8: sent only when given */
  runs?: number; meanSolved?: number;
};
/** `strategy-rejudge` (S8-R10): the one re-judge of an in-pool refused or retired member */
export type RejudgeBody = { version: number; benchBase: string; againstVersion: number; outcome: 'active' | 'refused'; reason: string; bench: StrategyBench };
/** `selection-record`: one parent draw (Task 4b) */
export type SelectionBody = {
  id: string; benchBase: string; cycleId: string; seed: string;
  weights: { version: number; fitness: number | null; novelty: number; weight: number }[]; chosenVersion: number; neighbours: number[];
};

export interface PopulationCli {
  /** `bench-results`: every `done` and `raced-out` train run of that version on that base, newest first (at most 20), with per-task results */
  benchResults(q: { strategyVersion: number; benchBase: string; split: 'train' }): Promise<BenchRunRow[]>;
  /** `bench-usage` (S7-R17): weekSeconds = the last 7 days' cycle/manual runs in any state and aa/seed runs not done; oneOffSeconds = done aa/seed runs on the base; step 8: rejudgeSeconds = rejudge runs' engineer seconds on the base (read only on a sequential image) */
  benchUsage(q: { benchBase: string }): Promise<{ weekSeconds: number; oneOffSeconds: number; rejudgeSeconds: number }>;
  populationList(q: { benchBase: string }): Promise<PopulationMember[]>;
  /** exit 1 refusals (active_stays, no_such_strategy) come back as { ok: false } */
  populationSet(p: PopulationSetBody): Promise<WriteResult>;
  /** `strategy-rejudge` (step 8): exit 1 refusals (not_in_pool, already_rejudged, not_rejudgeable, cooling_off, active_changed, idea_changed, …) come back as { ok: false } */
  strategyRejudge(r: RejudgeBody): Promise<WriteResult>;
  selectionRecord(s: SelectionBody): Promise<WriteResult>;
  /** `bench-margin`: raise-only (raiseTo 2..4 sent with flips); neither → a read. margin null while unset */
  benchMargin(q: { benchBase: string; raiseTo?: number; flips?: number }): Promise<{ margin: number | null; flips: number }>;
}

// ---- the stopped-runs rule (S7-R12) and the quota courtesy (S7-R6) ----

const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** the purposes whose stops for a claimable mission or a waiting approve are not counted: the cycle's runs and (step 13) screening */
const CYCLE_PURPOSES: string[] = ['cycle', 'repeat', 'screen'];

/**
 * S7-R12: the bench runs of `purpose` that ended `stopped` or `error` on the UTC day of `now` (runner-history: an end line joined to
 * its run's start line, which names the purpose). An error counts as well: a run that fails every time must not repeat every tick.
 * S10-R7: for the cycle's runs (`cycle`, `repeat`: the "2 stopped cycle runs a day" rule) a stop because a mission was claimable (the
 * loop's change takes the slot; not a fault) is not counted. S11-R2: nor is a stop because an approve waits for the runner lock. Step 13
 * (S13-R2): the same holds for screening runs (`screen`). The A/A, seed and re-judge runs keep counting every stop.
 */
export function stoppedToday(h: HistoryEntry[], purpose: BenchPurpose, now: number): number {
  const day = dayOf(now);
  const purposeOf = new Map<string, string>();
  let n = 0;
  for (const e of h) {
    if (e.event !== 'bench' || typeof e.run !== 'string') continue;
    if (e.outcome === 'start') { if (typeof e.purpose === 'string') purposeOf.set(e.run, e.purpose); continue; }
    if (e.task !== undefined) continue;
    if (CYCLE_PURPOSES.includes(purpose) && e.outcome === 'stopped' && typeof e.reason === 'string'
      && (e.reason.includes(MISSION_CLAIMABLE) || e.reason.includes(APPROVE_WAITING))) continue;
    if ((e.outcome === 'stopped' || e.outcome === 'error') && purposeOf.get(e.run) === purpose && typeof e.at === 'string' && e.at.slice(0, 10) === day) n++;
  }
  return n;
}

/** the runner's own words for Claude 1's usage limit (loop.ts, bench.ts, ideas.ts, selfimprove.ts), which QUOTA_PATTERNS does not match */
const RUNNER_QUOTA = /usage limit was reached/i;
/** S7-R23: a usage-limit text in a runner line's reason: the CLI's and the API's own words (QUOTA_PATTERNS) or the runner's */
export const isUsageLimitReason = (text: string): boolean => isQuotaError(text) || RUNNER_QUOTA.test(text);

/**
 * S7-R6: the quota courtesy: no self-improvement bench run within 24 h of a usage-limit error on the account. population.ts's
 * quotaCourtesy (the CLI's and the API's own error texts), plus the lines the runner writes itself: an idea line with outcome
 * `quota`, a requeued change, any reason with "usage limit was reached". The newest such text, or null. The courtesy's own
 * `population` lines never count (they would extend it forever).
 * S7-R22: the owner may end it early (`axion-evolve self-improve --clear-courtesy` writes a `population` line with outcome
 * `courtesy-cleared`): quota lines at or before the newest such line no longer count; a later quota line starts it again.
 */
export function courtesyOf(h: HistoryEntry[], now: number): string | null {
  const cleared = h.reduce((m, e) => (e.event === 'population' && e.outcome === COURTESY_CLEARED && Number.isFinite(Date.parse(e.at)) ? Math.max(m, Date.parse(e.at)) : m), -Infinity);
  const lines = h.filter((e) => e.event !== 'population' && !(Date.parse(e.at) <= cleared));
  const known = quotaCourtesy(lines, now);
  if (known !== null) return known;
  let best: { at: number; text: string } | null = null;
  for (const e of lines) {
    const at = Date.parse(e.at);
    if (!Number.isFinite(at) || at <= now - POPULATION.quotaCourtesyMs) continue;
    const hit = (e.event === 'idea' && e.outcome === 'quota') || (e.event === 'end' && e.outcome === 'requeued') || (typeof e.reason === 'string' && RUNNER_QUOTA.test(e.reason));
    if (hit && (!best || at >= best.at)) best = { at, text: e.reason ?? 'Claude 1\'s usage limit was reached' };
  }
  return best ? best.text : null;
}

/** S7-R22: the outcome of the owner's line that ends the courtesy early, and its fixed reason (no quota text, so it cannot extend it) */
export const COURTESY_CLEARED = 'courtesy-cleared';
export const COURTESY_CLEARED_REASON = 'the owner ended the quota courtesy early (axion-evolve self-improve --clear-courtesy); a new limit error starts it again';

/** the courtesy line's reason: never a quota text itself (isQuotaError false, no "usage limit was reached"), so it cannot extend the courtesy */
export const COURTESY_REASON = 'quota courtesy: Claude 1 hit its limit less than 24 h ago; no self-improvement bench run until a day has passed (live chat recovers first)';

/**
 * 4a review M3: a log line that repeats every idle tick (a broken CLI) is written again only when its text changes or an hour has
 * passed (per key)
 */
const quietLogged = new WeakMap<RunnerEffects, Map<string, { text: string; at: number }>>();
export const QUIET_LOG_MS = 3_600_000;
export function quietLog(fx: RunnerEffects, key: string, text: string): void {
  const m = quietLogged.get(fx) ?? new Map<string, { text: string; at: number }>();
  quietLogged.set(fx, m);
  const last = m.get(key);
  const now = fx.now();
  if (last && last.text === text && now - last.at < QUIET_LOG_MS) return;
  m.set(key, { text, at: now });
  fx.log(text);
}

/** one log line per key per UTC day (the tick runs every 30 s; a waiting state must not flood the journal) */
const logged = new WeakMap<RunnerEffects, Map<string, string>>();
export function onceADay(fx: RunnerEffects, key: string, text: string): void {
  const day = dayOf(fx.now());
  const m = logged.get(fx) ?? new Map<string, string>();
  logged.set(fx, m);
  if (m.get(key) === day) return;
  m.set(key, day);
  fx.log(text);
}

// ---- scores (aggregates out of per-task results; nothing here leaves the runner but counts, flips and the novelty) ----

export type Score = { perTask: Map<string, boolean>; behaviour: Map<string, TaskOutcome>; engineerSeconds: number; how: string };

export const perTaskOf = (r: BenchRunRow): Map<string, boolean> => new Map((r.results ?? []).map((x) => [x.taskId, x.solved]));
export const behaviourOfRun = (r: BenchRunRow): Map<string, TaskOutcome> => new Map((r.results ?? []).map((x) => [x.taskId, outcomeOf(x)]));
export const scoreOfRun = (r: BenchRunRow, how: string): Score => ({ perTask: perTaskOf(r), behaviour: behaviourOfRun(r), engineerSeconds: r.engineerSeconds, how });

/** S7-R13: the active's train result is the merge of its two A/A runs (solved in either); the behaviour: solved, else the newer run's outcome */
export function scoreOfAA(newer: BenchRunRow, older: BenchRunRow): Score {
  const perTask = mergeAA(perTaskOf(newer), perTaskOf(older));
  const nb = behaviourOfRun(newer);
  const behaviour = new Map<string, TaskOutcome>([...perTask].map(([id, ok]) => [id, ok ? 'solved' : nb.get(id) ?? 'other']));
  return { perTask, behaviour, engineerSeconds: Math.round((newer.engineerSeconds + older.engineerSeconds) / 2), how: 'its two A/A runs merged' };
}

export const sameIds = (r: BenchRunRow, ids: string[]): boolean => {
  if (!r.results || r.results.length !== ids.length) return false;
  const got = r.results.map((x) => x.taskId).sort();
  return got.every((x, i) => x === ids[i]);
};

/**
 * the complete train runs (done, every train task judged) of `version` among `runs`, newest first; step 8: of a full-set purpose
 * only (a `repeat` or `rejudge` run that happens to cover every train task never stands in for a full run, §5.3)
 */
export function completeRuns(runs: BenchRunRow[], version: number, base: string, trainIds: string[]): BenchRunRow[] {
  return membersOf(runs, base).filter((r) => r.strategyVersion === version && r.split === 'train' && r.state === 'done' && (FULL_PURPOSES as readonly string[]).includes(r.purpose)
    && sameIds(r, trainIds))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/** step 8: the mean score of one complete train run that is not read back (yet): its count over 1 run */
export function runScore(trainIds: string[], r: { perTask: Map<string, boolean>; engineerSeconds: number; run?: string }): MeanScore {
  const solved = trainIds.filter((id) => r.perTask.get(id) === true).length;
  return { runs: 1, fullRuns: 1, repeatRuns: 0, rejudgeRuns: 0, mean: solved, firstSolved: solved, engineerSeconds: r.engineerSeconds, first: r.perTask, firstRun: r.run ?? '' };
}

/** step 8: "mean 2.5 over 2 runs" (counts only) */
export const meanText = (ms: { mean: number; runs: number }): string => `mean ${ms.mean.toFixed(1)} over ${ms.runs} run${ms.runs === 1 ? '' : 's'}`;

/**
 * a strategy's train result on a base from its complete runs (newest first): for the active (S7-R13, S7-R19) its two A/A runs merged,
 * else its one A/A run, else its newest done train run; for any other version its newest done train run. null without one.
 */
export function trainScoreOf(complete: BenchRunRow[], active: boolean): Score | null {
  if (active) {
    const aa = complete.filter((r) => r.purpose === 'aa').slice(0, 2);
    if (aa.length >= 2) return scoreOfAA(aa[0], aa[1]);
    if (aa.length === 1) return scoreOfRun(aa[0], 'its one A/A run');
  }
  return complete.length > 0 ? scoreOfRun(complete[0], active ? 'its newest done train run' : 'its train run') : null;
}

/**
 * THE definition of "the one-off work on this base is over", durable (read from the mission CLI only, never from memory or
 * runner-history), shared by oneOffStep and the tick's pre-join (popcycle.ts activeJoinsPool):
 *   the margin is set AND the pool has a row AND
 *   ( a version with two complete A/A runs on the base has a population row (the one-off joins the A/A's active last, S7-R13)
 *     OR the one-off ended at its cap (bench-usage's one-off total over 180 minutes, which never falls, S7-R17) and the cap branch
 *        joined the A/A's active: a version with a complete A/A run on the base has a row, or the current active has one ).
 * Final review I1: the cap clause needs that row, not just any row: a cap crossed by the last seed run (the seeded versions have
 * rows, the A/A's active none yet) is not over, so the next call runs the cap branch once (the active joins, one `ended` line).
 * Once over, oneOffStep never joins anyone again: later joins go only through admit/evictee and S7-R21 (popcycle.ts).
 * `known.active`: the current active's version when the caller has it (else read here, only when the cap clause needs it).
 * Residual: a cap end with no A/A run at all (practically unreachable: seeding needs the margin, the margin two A/A runs or the
 * cap) followed by a rollback to a rowless version and a restart is not over: the cap branch would run once more.
 */
export async function oneOffOver(fx: RunnerEffects, set: BenchTaskSet, known: { margin?: number | null; rows?: PopulationMember[]; active?: number | null } = {}): Promise<boolean> {
  const base = set.benchBase;
  const margin = known.margin !== undefined ? known.margin : (await fx.missions.benchMargin({ benchBase: base })).margin;
  if (margin === null) return false;
  const rows = known.rows ?? await fx.missions.populationList({ benchBase: base });
  if (rows.length === 0) return false;
  const trainIds = set.tasks.filter((t) => t.split === 'train').map((t) => t.id).sort();
  let aaRow = false;
  for (const r of rows) {
    const aa = completeRuns(await fx.missions.benchResults({ strategyVersion: r.version, benchBase: base, split: 'train' }), r.version, base, trainIds).filter((x) => x.purpose === 'aa');
    if (aa.length >= 2) return true;
    if (aa.length >= 1) aaRow = true;
  }
  if (budgetCheck(await fx.missions.benchUsage({ benchBase: base })) === null) return false;
  if (aaRow) return true;
  const active = known.active !== undefined ? known.active : (await fx.missions.strategyActive())?.version ?? null;
  return active !== null && rows.some((r) => r.version === active);
}

// ---- the seeding order (step 12, S12-R6) ----

/** the one-off seeds at most this many versions */
const SEED_MAX = 3;

/** today's order: the versions that were ever active (any state but candidate and refused: the seed v1, retired ones) first, then the refused ones; newest first within each; never the active */
const todaysOrder = (list: CliStrategyRow[], active: { version: number }): CliStrategyRow[] => {
  const everActive = (x: { state: string }) => x.state !== 'candidate' && x.state !== 'refused';
  return list.filter((s) => s.state !== 'candidate' && s.version !== active.version)
    .sort((a, b) => Number(everActive(b)) - Number(everActive(a)) || b.version - a.version);
};

/**
 * S12-R6: the versions the one-off seeds, at most 3. On a new base: first the non-active members of the old base's pool that are
 * still listed (not candidates), by their mean solved count (else the first run's count) highest first, ties newest; fewer than
 * 3 → the rest by today's rule (ever active, then refused, newest first), no repeats. `oldPool` null (no old base, or its read failed)
 * → today's rule alone. Pure.
 */
export function seedTargets(list: CliStrategyRow[], active: { version: number }, oldPool: PopulationMember[] | null): CliStrategyRow[] {
  const today = todaysOrder(list, active);
  if (oldPool === null) return today.slice(0, SEED_MAX);
  const byVersion = new Map(today.map((s) => [s.version, s]));
  const score = (m: PopulationMember) => m.meanSolved ?? m.trainSolved ?? -1;
  const best = oldPool.filter((m) => m.inPool && byVersion.has(m.version))
    .sort((a, b) => score(b) - score(a) || b.version - a.version)
    .map((m) => byVersion.get(m.version)!);
  const first = best.slice(0, SEED_MAX);
  return [...first, ...today.filter((s) => !first.includes(s))].slice(0, SEED_MAX);
}

// ---- the one-off step ----

export type OneOffResult = 'done' | 'ran' | 'stopped' | 'skipped';

/** the bases whose one-off work this runner saw done (in memory: after a restart it is read again from the CLI) */
const doneBases = new WeakMap<RunnerEffects, Set<string>>();
/** the one-off runs of this process that did not complete, per UTC day and purpose (a run whose bench-end threw has no end line) */
const notDoneToday = new WeakMap<RunnerEffects, Map<string, number>>();
/** a purpose waiting for the next UTC day (S7-R12), so a waiting tick reads no CLI */
const waitingDay = new WeakMap<RunnerEffects, { base: string; day: string }>();

/**
 * what this runner already knows about the one-off work on `base` without asking the CLI: `done`, `waiting` (until the next UTC
 * day, S7-R12) or null (unknown: oneOffStep reads the CLI). The tick uses it to skip the bench-stop checks on an idle tick.
 */
export function oneOffKnown(fx: RunnerEffects, base: string): 'done' | 'waiting' | null {
  if (doneBases.get(fx)?.has(base)) return 'done';
  const w = waitingDay.get(fx);
  return w && w.base === base && w.day === dayOf(fx.now()) ? 'waiting' : null;
}

/**
 * One call = at most one bench run of the next missing one-off item on `set`'s base (see the header). 'done': the one-off work is
 * over (finished, or ended at the cap) and the cycle may start; 'ran': a run completed; 'stopped': a run started and did not
 * complete (stopped or failed); 'skipped': nothing could run now (the stopped-runs rule, a CLI failure, no active strategy).
 * Done once the margin is set and the active is a pool member: a later version, a promoted active without A/A runs, an aged
 * holdout or a trimmed history never reopens it. Never throws.
 */
export async function oneOffStep(fx: RunnerEffects, set: BenchTaskSet): Promise<OneOffResult> {
  const base = set.benchBase;
  const known = oneOffKnown(fx, base);
  if (known !== null) return known === 'done' ? 'done' : 'skipped';
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const red = (s: string) => storable(secrets.length ? redactSecrets(s, secrets) : s);
  const log = (m: string) => fx.log(`one-off ${base.slice(0, 12)}: ${red(m).slice(0, 400)}`);
  /** 4a review M3: a line that may repeat every idle tick (a broken CLI, a missing active) is written at most hourly while unchanged */
  const quiet = (key: string, m: string) => quietLog(fx, `one-off:${key}`, `one-off ${base.slice(0, 12)}: ${red(m).slice(0, 400)}`);
  const line = (e: Omit<HistoryEntry, 'at' | 'event' | 'base'>) => fx.appendHistory({ event: 'population', base, ...e })
    .catch((x: unknown) => log(`the history line failed (${msg(x).slice(0, 160)})`));
  const markDone = () => { const s = doneBases.get(fx) ?? new Set<string>(); s.add(base); doneBases.set(fx, s); };
  const trainIds = set.tasks.filter((t) => t.split === 'train').map((t) => t.id).sort();
  const holdoutTotal = set.tasks.filter((t) => t.split === 'holdout').length;
  const N = trainIds.length;
  try {
    if (N === 0) { quiet('no-train', 'the task set has no train task; nothing to do'); return 'skipped'; }
    const activeRaw = await fx.missions.strategyActive();
    if (!activeRaw) { quiet('no-active', 'the database holds no active strategy'); return 'skipped'; }
    const active = { version: activeRaw.version, engineerGuidance: activeRaw.engineerGuidance };
    let margin = await fx.missions.benchMargin({ benchBase: base });
    const members = await fx.missions.populationList({ benchBase: base });
    const has = (v: number) => members.some((m) => m.version === v);
    // the terminal state (oneOffOver, durable): once over, nothing here joins anyone again (a rowless active after a rollback or a
    // restart joins through the tick's pre-join or the cycle, under the pool rules)
    if (await oneOffOver(fx, set, { margin: margin.margin, rows: members, active: active.version })) { markDone(); return 'done'; }

    const list = await fx.missions.strategyList();
    const h = await fx.readHistory();
    const usage = await fx.missions.benchUsage({ benchBase: base });
    const over = budgetCheck(usage);
    const cache = new Map<number, BenchRunRow[]>();
    /** the complete train runs (done, every train task judged) of v on this base, newest first */
    const runsOf = async (v: number): Promise<BenchRunRow[]> => {
      const hit = cache.get(v);
      if (hit) return hit;
      const rs = completeRuns(await fx.missions.benchResults({ strategyVersion: v, benchBase: base, split: 'train' }), v, base, trainIds);
      cache.set(v, rs);
      return rs;
    };
    const activeRuns = await runsOf(active.version);
    const aa = activeRuns.filter((r) => r.purpose === 'aa').slice(0, 2);
    const activeScore = (): Score | null => trainScoreOf(activeRuns, true);
    /** step 8: a version's mean score from its complete runs here */
    const meanOfRuns = (v: number, rs: BenchRunRow[]): MeanScore | null => meanScore(rs, { version: v, benchBase: base, trainIds });

    /** the margin from the two A/A runs' flips (raise-only, S7-R13), or M = 3 when the cap ended the A/A (S7-R17) */
    const writeMargin = async (f: number | null): Promise<boolean> => {
      const raiseTo = f === null ? 3 : nextMargin(f, margin.margin);
      try {
        margin = await fx.missions.benchMargin({ benchBase: base, raiseTo, flips: f ?? 0 });
      } catch (e) { quiet('margin', `bench-margin failed (${msg(e).slice(0, 200)}); tried again at the next call`); return false; }
      // 4a review M2: a write answered with no margin did not take: a failure (never a margin line, never the seeding)
      if (margin.margin === null) { quiet('margin', 'bench-margin answered no margin after the write; tried again at the next call'); return false; }
      await line({ outcome: 'margin', version: active.version, margin: margin.margin, flips: f ?? 0,
        reason: f === null ? 'the one-off cap ended the A/A: M = 3 (S7-R17)' : `${f} of ${N} train tasks flipped between the two A/A runs: M = ${raiseTo}` });
      log(`the margin is ${margin.margin} (${f === null ? 'the cap ended the A/A' : `${f} flips`})`);
      return true;
    };

    /** S7-R10: the novelty of `version` against the archive so far (the pool rows, the active, the joiner); text and behaviour; null when unknown */
    const noveltyOf = async (version: number, score: Score): Promise<number | null> => {
      const versions = [...new Set([...members.map((m) => m.version), active.version, version])];
      const archive: Member[] = [];
      for (const v of versions) {
        const s = list.find((x) => x.version === v);
        if (!s) continue;
        let behaviour: Map<string, TaskOutcome> | null;
        if (v === version) behaviour = score.behaviour;
        else if (v === active.version) behaviour = activeScore()?.behaviour ?? null;
        else { const rs = await runsOf(v); behaviour = rs.length > 0 ? behaviourOfRun(rs[0]) : null; }
        archive.push({ version: v, parent: null, text: wordSet(s.engineerGuidance), behaviour, fitness: null, engineerSeconds: null, inPool: true, joinedAt: null, active: v === active.version });
      }
      const me = archive.find((m) => m.version === version);
      if (!me) return null;
      const n = novelty(me, archive, trainIds);
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
    };

    /** a pool join with the aggregates (step 8: poolAggregates of the mean score, fitness = mean / N) and the novelty (the behaviour); true when the CLI took it */
    const join = async (version: number, score: Score | null, ms: MeanScore | null, reason: string): Promise<boolean> => {
      const body: PopulationSetBody = { benchBase: base, version, inPool: true, reason: red(reason).slice(0, 300) || 'one-off' };
      let solved: number | undefined;
      if (score && ms) {
        const a = poolAggregates(ms, N);
        solved = a.trainSolved;
        Object.assign(body, { ...a, engineerSeconds: Math.max(0, a.engineerSeconds) });
        const nv = await noveltyOf(version, score);
        if (nv !== null) body.novelty = nv;
      }
      const w = await fx.missions.populationSet(body);
      if (!w.ok) { quiet(`join-${version}`, `population-set v${version} was refused (${w.refusal.error})`); return false; }
      members.push({ version, inPool: true, joinedAt: new Date(fx.now()).toISOString(), leftAt: null, leftReason: null, fitness: body.fitness ?? null,
        novelty: body.novelty ?? null, trainSolved: body.trainSolved ?? null, trainTotal: body.trainTotal ?? null, engineerSeconds: body.engineerSeconds ?? 0,
        runs: body.runs ?? null, meanSolved: body.meanSolved ?? null, rejudgedAt: null, rejudgeReason: null });
      const scored = solved !== undefined && body.runs !== undefined && body.meanSolved !== undefined ? { runs: body.runs, mean: body.meanSolved } : null;
      await line({ outcome: 'joined', version, ...(scored ? { solved, total: N, runs: scored.runs, mean: oneDecimal(scored.mean) } : {}), reason: body.reason });
      log(`v${version} joined the pool (${scored ? meanText(scored) : 'no train result'})`);
      return true;
    };
    const joinActive = async (why: string): Promise<boolean> => {
      const s = activeScore();
      return join(active.version, s, meanOfRuns(active.version, activeRuns), `one-off: the active strategy, ${s ? s.how : 'no train result on this base yet'}${why}`);
    };
    /** S7-R12: a purpose with 2 stopped or failed runs today waits for the next day */
    const waits = (p: BenchPurpose): boolean => {
      // runner-history's count, or this process's own when larger (a run whose end line is missing still counts)
      const n = Math.max(stoppedToday(h, p, fx.now()), notDoneToday.get(fx)?.get(`${dayOf(fx.now())}:${p}`) ?? 0);
      if (n < POPULATION.stoppedPerPurposePerDay) return false;
      waitingDay.set(fx, { base, day: dayOf(fx.now()) });
      onceADay(fx, `one-off-wait-${p}`, `one-off ${base.slice(0, 12)}: waits for tomorrow: ${n} ${p} runs stopped or failed today (at most ${POPULATION.stoppedPerPurposePerDay} per purpose, S7-R12)`);
      return true;
    };
    /** the run's outcome when it did not complete; `started`: its start line was written (M1: a run that never started never counts) */
    const notDone = (what: string, r: BenchOutcome, p: BenchPurpose, started: boolean): OneOffResult => {
      if (!started) {
        quiet(`not-started-${p}`, `${what} did not start (${r.kind}); it runs in a later idle tick`);
        return 'skipped';
      }
      const m = notDoneToday.get(fx) ?? new Map<string, number>();
      notDoneToday.set(fx, m);
      const k = `${dayOf(fx.now())}:${p}`;
      m.set(k, (m.get(k) ?? 0) + 1);
      // M6: never the error text (it can name a task); the bench's own lines carry it
      log(`${what} ${r.kind === 'error' ? 'failed (see the bench run\'s lines)' : r.kind}; it runs again in a later idle tick`);
      return 'stopped';
    };
    let started = false;
    const onStart = () => { started = true; };
    // the versions to seed (S12-R6 on a version 3 or 4 task set: the old pool's best first; else, and when the old pool cannot be read,
    // final review F2's rule); read once per call, and only when the seeding or the cap branch needs it
    let targetsMemo: CliStrategyRow[] | null = null;
    const seedList = async (): Promise<CliStrategyRow[]> => {
      if (targetsMemo) return targetsMemo;
      let oldPool: PopulationMember[] | null = null;
      if (set.version !== undefined && set.version >= 3) {
        // anti-gaming: a failed read says so in one fixed line, never an error text (it can name a task)
        try {
          const raw = await fx.benchTasksOld(set.version - 1);
          const oldBase = raw === null ? null : parseTaskSet(raw).benchBase;
          if (oldBase === null || oldBase === base) quiet('old-pool', 'the old base\'s pool is not available; seeding by the usual rule');
          else oldPool = await fx.missions.populationList({ benchBase: oldBase });
        } catch { quiet('old-pool', 'the old base\'s pool could not be read; seeding by the usual rule'); }
      }
      return (targetsMemo = seedTargets(list, active, oldPool));
    };

    // the target list can differ between ticks (the old pool's read can succeed on one and fail on the next), so the "at most 3" is
    // also kept from the pool itself: no more seeds once the base holds 3 non-active members
    const seedsFull = (): boolean => members.filter((m) => m.inPool && m.version !== active.version).length >= SEED_MAX;

    // ---- the A/A's margin, once both runs exist (a failed write waits: never a third A/A run) ----
    if (margin.margin === null && aa.length >= 2 && !(await writeMargin(flips(perTaskOf(aa[0]), perTaskOf(aa[1]))))) return 'skipped';

    // ---- the one-off cap (S7-R17): the work ends as it is ----
    if (over !== null) {
      if (margin.margin === null && !(await writeMargin(null))) return 'skipped';
      for (const t of await seedList()) {
        if (has(t.version)) continue;
        if (seedsFull()) break;
        const rs = await runsOf(t.version);
        if (rs.length > 0) await join(t.version, scoreOfRun(rs[0], 'seeded before the one-off cap'), meanOfRuns(t.version, rs), `one-off seeding: v${t.version}, its train run on this base`);
      }
      if (!has(active.version) && !(await joinActive(' (the one-off cap ended the work)'))) return 'skipped';
      await line({ outcome: 'ended', reason: red(`the one-off work ended at its cap: ${over}; versions not seeded stay out of the pool`).slice(0, 300) });
      log(`ended at the cap (${over})`);
      markDone();
      return 'done';
    }

    // ---- the A/A: two train runs of the active (purpose aa) ----
    if (margin.margin === null) {
      if (waits('aa')) return 'skipped';
      const r = await runBench(fx, { strategy: active, split: 'train', purpose: 'aa', onStart });
      if (r.kind !== 'done') return notDone(`the active v${active.version}'s A/A run ${aa.length + 1}`, r, 'aa', started);
      if (aa.length === 1) await writeMargin(flips(perTaskOf(aa[0]), r.perTask));
      return 'ran';
    }

    // ---- seeding: the train runs (seedTargets: the old pool's best on a version 3 set, else ever active first, then refused; at most 3); a version with a complete train run here joins without a new run ----
    for (const t of await seedList()) {
      if (has(t.version)) continue;
      if (seedsFull()) break;
      const rs = await runsOf(t.version);
      if (rs.length > 0) {
        if (!(await join(t.version, scoreOfRun(rs[0], 'its train run'), meanOfRuns(t.version, rs), `one-off seeding: v${t.version}, its train run on this base`))) return 'skipped';
        continue;
      }
      if (waits('seed')) return 'skipped';
      const r = await runBench(fx, { strategy: { version: t.version, engineerGuidance: t.engineerGuidance }, split: 'train', purpose: 'seed', onStart });
      if (r.kind !== 'done') return notDone(`the seeding run of v${t.version}`, r, 'seed', started);
      const score: Score = { perTask: r.perTask, behaviour: new Map(), engineerSeconds: r.engineerSeconds, how: 'its seeding run' };
      // the run's per-task outcomes for the behaviour (read back: runBench returns solved/unsolved only)
      cache.delete(t.version);
      const back = await runsOf(t.version);
      if (back[0]) score.behaviour = behaviourOfRun(back[0]);
      else score.behaviour = new Map([...r.perTask].map(([id, ok]) => [id, ok ? 'solved' : 'other']));
      await join(t.version, score, meanOfRuns(t.version, back) ?? runScore(trainIds, r), `one-off seeding: v${t.version}, a train run on this base`);
      return 'ran';
    }

    // ---- the active's holdout (purpose seed), then the active joins: the last write ----
    let ran = false;
    if (holdoutTotal > 0) {
      let cached = null;
      // an unreadable cache waits for the next tick: never a second holdout run because a read failed
      try { cached = await fx.missions.benchCached({ strategyVersion: active.version, split: 'holdout', benchBase: base, maxAgeDays: 7 }); } catch (e) { quiet('cached', `bench-cached failed (${msg(e).slice(0, 160)}); tried again at the next call`); return 'skipped'; }
      const have = cached !== null && cached.state === 'done' && cached.strategyVersion === active.version && cached.benchBase === base && cached.split === 'holdout' && cached.total === holdoutTotal;
      if (!have) {
        if (waits('seed')) return 'skipped';
        const r = await runBench(fx, { strategy: active, split: 'holdout', purpose: 'seed', onStart });
        if (r.kind !== 'done') return notDone(`the active v${active.version}'s holdout run`, r, 'seed', started);
        ran = true;
      }
    }
    if (!(await joinActive(''))) return ran ? 'ran' : 'skipped';
    await line({ outcome: 'done', reason: `the one-off work is done: the margin is ${margin.margin}, the pool holds ${members.filter((m) => m.inPool).length} strategies` });
    log('done');
    markDone();
    return ran ? 'ran' : 'done';
  } catch (e) {
    quiet('not-finished', `not finished: ${msg(e).slice(0, 300)}; tried again at the next idle tick`);
    return 'skipped';
  }
}
