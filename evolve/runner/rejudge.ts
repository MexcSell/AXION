// Evolution step 8 (Task 6, design §5.4; rulings S8-R10, S8-R11, S8-R13): the re-judge. A pool member that is not the active, has
// exactly one complete full train run whose count clears run 1 of the sequential rule against the active's mean, and was never
// re-judged on the base (rejudgeQueue) gets the rest of the sequential decision of a cycle (§5.2 from run 2 on), highest d1 first:
//   loadPopulation → the stored rows rewritten (tag `rejudge`: the rows show runs and means before any cycle) → the queue, the
//   started members first (final review F1: a member has started once runner-history holds a `bench` start line of purpose `rejudge`
//   of its version on the base, in any outcome, or it has a done `rejudge` run) → a started member whose first such start line is
//   2 UTC days old or more is given up (final review F2: `strategy-rejudge` refused with a counts-only reason, durable; if that write
//   fails the member is skipped for the UTC day and the queue moves on) → the budget (a member that has not started reserves
//   POPULATION.rejudgeReserveMin minutes (80 since S13-R6) in the week's budget (the setting, default 240; none at 0) and in the base's
//   re-judge minutes (POPULATION.rejudgeCapMin, 320 since S13-R6); a started member is never cut) → 2 stopped or failed `rejudge`
//   runs today wait for tomorrow (S7-R12) → repeat runs of purpose `rejudge` on the informative tasks (repeatSubsetOf, the member's
//   first run left out of the known records) → sequentialDecision → the 1.5× rule → the member's holdout and the active's
//   (bench-cached, else a `rejudge` run; bench-cached never returns a rejudge run, so a done holdout is kept in memory for the UTC
//   day and reused by the next call, final review F3; a restart may still run it again) → finalCheck → `strategy-rejudge` (active or
//   refused; it never starts a cooling-off) → the member's pool row (poolAggregates) and one `population` line `rejudge`.
// One member per call, its whole sequence in that call (a started member is never cut, S8-R13); its done runs are kept and counted
// by the next call after a stop or a restart (meanScore reads them back), so a run is never repeated. The tick (selfimprove.ts) runs
// it in idle ticks before any cycle; it never writes a `self-improve` line and never uses the day's cycle slot (S8-R11).
// Every way it can fail to progress ends (final review F2, as the controller clarified it): a throw in a call, a run that fails
// before its start line, an unknown or thrown write refusal: the re-judge pauses for the UTC day (in memory; it answers `none`, so
// the day's cycle may run; only S7-R12's wait holds cycles) and, once a member is known, writes one `population` line
// `rejudge-error` (the version, a counts-only reason); a member with such lines on 2 UTC days, or started 2 UTC days ago and not
// decided, is given up durably (above).
// The decision flow is popcycle.ts afterScreen's, through the same pure functions (sequentialDecision, repeatSubsetOf, finalCheck,
// minutesRefusal, judgedReason); the reasons are T5's with `re-judged: ` in front.
// Anti-gaming: the per-task results and the repeat subset live here, in memory; every reason, history line and pool row holds
// versions, counts and means only. A bench run's error text (it can name a task) never reaches a reason or a log here.

import { finalCheck, meanScore, oneDecimal, POPULATION, poolAggregates, rejudgeBudget, rejudgeQueue, repeatSubsetOf, sequentialDecision } from './population.ts';
import type { MeanScore } from './population.ts';
import { runBench } from './bench.ts';
import type { BenchDeadline, BenchOutcome, BenchRunRow, BenchTaskSet } from './bench.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import { storable } from './loop.ts';
import { redactSecrets } from './gates.ts';
import { SELF_IMPROVE_WALL_MS } from './limits.ts';
import { judgedReason, loadPopulation, minutesRefusal, rewriteStored } from './popcycle.ts';
import type { Population } from './popcycle.ts';
import { meanText, onceADay, quietLog, stoppedToday } from './oneoff.ts';
import { cachedOrRun } from './selfimprove.ts';
import type { StrategyBench } from './selfimprove.ts';

/** what one call did: `none` (no member qualifies, or the budget does not let one start: the cycle may run), `decided` (a
 * `strategy-rejudge` was written), `stopped` (a run did not complete: no write), `skipped` (nothing could be decided now) */
export type RejudgeResult = 'none' | 'decided' | 'stopped' | 'skipped';

/** after a call that returned `none`, rejudgeKnown answers `none` for this long (an idle tick with the day's cycle used reads no CLI) */
export const REJUDGE_QUIET_MS = 3_600_000;

/** final review F2: a started member not decided this many UTC days after its first rejudge start line is given up */
export const REJUDGE_GIVE_UP_DAYS = 2;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayIndex = (t: number) => Math.floor(t / 86_400_000);

/** per base: when a call last returned `none` (in memory: a restart reads the CLI again) */
const noneAt = new WeakMap<RunnerEffects, Map<string, number>>();
/**
 * per base: the UTC day the re-judge waits out, so a waiting tick reads no CLI. `hold` (S7-R12: 2 stopped or failed rejudge runs
 * today): the call answers `skipped` and cycles wait too; otherwise (a throw, a run that failed before it started, a failed write;
 * final review F2 as the controller clarified it) the re-judge only pauses: the call answers `none` and the day's cycle may run
 */
const waitDay = new WeakMap<RunnerEffects, Map<string, { day: string; hold: boolean }>>();
/** per `base|version`: the UTC day a member is skipped (its give-up write failed, final review F2) */
const skipDay = new WeakMap<RunnerEffects, Map<string, string>>();
/** final review F3: per `base|version|day`: a done re-judge holdout (the member's or the active's), reused within the UTC day */
const holdMemo = new WeakMap<RunnerEffects, Map<string, Extract<BenchOutcome, { kind: 'done' }>>>();
const mapOf = <V>(w: WeakMap<RunnerEffects, Map<string, V>>, fx: RunnerEffects): Map<string, V> => {
  const m = w.get(fx) ?? new Map<string, V>();
  w.set(fx, m);
  return m;
};
/** the re-judge on `base` waits for the next UTC day (`hold`: cycles wait too) */
const waitForTomorrow = (fx: RunnerEffects, base: string, hold = false) => mapOf(waitDay, fx).set(base, { day: dayOf(fx.now()), hold });

/**
 * final review F1: the first `bench` start line of purpose `rejudge` per version on `base` (runner-history, any outcome; the bench's
 * start line names its base by the first 12 characters at the end of its reason, `<n> tasks on <base>`)
 */
export function rejudgeStarts(h: HistoryEntry[], base: string): Map<number, number> {
  const tag = ` on ${base.slice(0, 12)}`;
  const out = new Map<number, number>();
  for (const e of h) {
    if (e.event !== 'bench' || e.outcome !== 'start' || e.purpose !== 'rejudge' || typeof e.strategyVersion !== 'number') continue;
    if (typeof e.reason !== 'string' || !e.reason.endsWith(tag)) continue;
    const at = Date.parse(e.at);
    if (!Number.isFinite(at)) continue;
    const was = out.get(e.strategyVersion);
    if (was === undefined || at < was) out.set(e.strategyVersion, at);
  }
  return out;
}

/** `none` within REJUDGE_QUIET_MS of a call on `base` that returned `none`; else null (unknown: rejudgeStep reads the CLI) */
export function rejudgeKnown(fx: RunnerEffects, base: string): 'none' | null {
  const at = noneAt.get(fx)?.get(base);
  return at !== undefined && fx.now() - at < REJUDGE_QUIET_MS ? 'none' : null;
}

type RejudgeOpts = { ownerStop: () => Promise<string | null>; weeklyMin: number | null };

/**
 * One re-judge call on `set`'s base (see the header). `o.ownerStop` is read right before a promotion is written (S4-R30): a stop
 * then writes nothing (`skipped`). `o.weeklyMin` (step 9): the weekly bench budget in force (limits.ts weeklyBudgetMin; null = none:
 * no week check, the re-judge's own cap stays). Never throws.
 */
export async function rejudgeStep(fx: RunnerEffects, set: BenchTaskSet, o: RejudgeOpts): Promise<RejudgeResult> {
  const base = set.benchBase;
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const red = (s: string) => storable(secrets.length ? redactSecrets(s, secrets) : s);
  const log = (m: string) => fx.log(`rejudge ${base.slice(0, 12)}: ${red(m).slice(0, 400)}`);
  let r: RejudgeResult | 'unread';
  try {
    r = await step(fx, set, o, { red, log });
  } catch (e) {
    // final review F2: a throw before a member is chosen (a member's own throw is step's `failed`): paused for this UTC day
    waitForTomorrow(fx, base);
    quietLog(fx, 'rejudge-failed', `rejudge ${base.slice(0, 12)}: not finished: ${red(msg(e)).slice(0, 300)}; the re-judge waits for tomorrow`);
    r = 'skipped';
  }
  const m = noneAt.get(fx) ?? new Map<string, number>();
  noneAt.set(fx, m);
  if (r === 'none') m.set(base, fx.now());
  else m.delete(base);
  // an unreadable population: the cycle reads it too and records its own error; never remembered as `none`
  return r === 'unread' ? 'none' : r;
}

type Io = { red: (s: string) => string; log: (m: string) => void };

async function step(fx: RunnerEffects, set: BenchTaskSet, o: RejudgeOpts, io: Io): Promise<RejudgeResult | 'unread'> {
  const { red, log } = io;
  const base = set.benchBase;
  const waiting = mapOf(waitDay, fx).get(base);
  if (waiting?.day === dayOf(fx.now())) return waiting.hold ? 'skipped' : 'none';
  const line = (e: Omit<HistoryEntry, 'at' | 'event' | 'base'>) => fx.appendHistory({ event: 'population', base, ...e })
    .catch((x: unknown) => log(`the population line failed (${msg(x).slice(0, 160)})`));

  // ---- 1. the population, and the stored rows rewritten with its runs and means (before any cycle) ----
  let pop: Population;
  try {
    pop = await loadPopulation(fx, set, { log });
  } catch (e) {
    quietLog(fx, 'rejudge-load', `rejudge ${base.slice(0, 12)}: the population cannot be read (${red(msg(e)).slice(0, 200)}); the cycle decides`);
    return 'unread';
  }
  const N = pop.trainIds.length;
  // an active with no score on the base (a rollback target) is benched by the cycle first, which then rewrites the rows itself
  const activeMean = pop.means.get(pop.active.version);
  if (!activeMean) return 'none';
  const A: MeanScore = activeMean;
  await rewriteStored(fx, { base, tag: 'rejudge', log }, pop);

  // ---- 2. the queue (S8-R11); strategy-rejudge takes only a refused or retired member, so no other is ever queued (never re-run) ----
  const rowOf = new Map(pop.rows.map((r) => [r.version, r]));
  const listed = new Map(pop.list.map((s) => [s.version, s]));
  const queue = rejudgeQueue(pop.members.filter((m) => ['refused', 'retired'].includes(listed.get(m.version)?.state ?? '')).map((m) => ({
    version: m.version, inPool: m.inPool, active: m.active, score: pop.means.get(m.version) ?? null, rejudgedAt: rowOf.get(m.version)?.rejudgedAt ?? null })), A.mean);
  if (queue.length === 0) return 'none';
  // final review F1 (S8-R13: a started member is never cut by a budget): started = a rejudge start line of its version on the base
  // (a stopped run's minutes count toward the cap, so "a done rejudge run" alone would leave it cut), or a done rejudge run
  const h = await fx.readHistory();
  const starts = rejudgeStarts(h, base);
  const isStarted = (version: number) => starts.has(version) || (pop.means.get(version)?.rejudgeRuns ?? 0) >= 1;
  const today = dayOf(fx.now());
  const skipped = mapOf(skipDay, fx);
  const order = [...queue.filter((q) => isStarted(q.version)), ...queue.filter((q) => !isStarted(q.version))]
    .filter((q) => skipped.get(`${base}|${q.version}`) !== today);

  /** the member's score and its rejudge run ids, read back from its runs on the base (what the next call would read) */
  const readBack = async (v: number): Promise<{ ms: MeanScore; rejudgeIds: string[] }> => {
    const rows = await fx.missions.benchResults({ strategyVersion: v, benchBase: base, split: 'train' });
    const ms = meanScore(rows, { version: v, benchBase: base, trainIds: pop.trainIds });
    if (!ms) throw new Error(`the runs of v${v} cannot be read back`);
    // the bench's run ids (informational, bench.runIds): its done rejudge runs, oldest first, as many as the mean uses
    const ids = rows.filter((r) => r.strategyVersion === v && r.benchBase === base && r.purpose === 'rejudge' && r.state === 'done')
      .sort((a: BenchRunRow, b: BenchRunRow) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).map((r) => r.id).slice(0, ms.rejudgeRuns);
    return { ms, rejudgeIds: ids };
  };
  /** the member's score so far: its done rejudge runs read back (the population's own score when it has none) */
  const scoreOf = async (v: number) => (pop.means.get(v)!.rejudgeRuns >= 1 ? readBack(v) : { ms: pop.means.get(v)!, rejudgeIds: [] as string[] });
  /** the strategy-rejudge bench (T5 step 5): the first run's count, the runs and means on both sides, the run ids (≤ 8) */
  const benchOf = (ms: MeanScore, ids: string[], hold: Extract<BenchOutcome, { kind: 'done' }> | null): StrategyBench => ({
    benchBase: base, trainSolved: ms.firstSolved, trainTotal: N, holdoutSolved: hold ? hold.solved : null, holdoutTotal: hold ? hold.total : null,
    engineerSeconds: Math.round(ms.engineerSeconds + (hold ? hold.engineerSeconds : 0)), runIds: [ms.firstRun, ...ids].filter((x) => x).slice(0, 8),
    againstVersion: pop.active.version, runs: ms.runs, meanSolved: oneDecimal(ms.mean), againstMean: oneDecimal(A.mean) });

  /**
   * 6-7: strategy-rejudge, then the member's pool row and the `rejudge` line. `giveUp` (final review F2): any failure of the write
   * skips the member for the UTC day (logged) and answers `failed`, so the queue moves on
   */
  const write = async (v: number, ms: MeanScore, outcome: 'active' | 'refused', reason: string, bench: StrategyBench, giveUp = false): Promise<RejudgeResult | 'failed'> => {
    const text = red(`re-judged: ${reason}`).slice(0, 600);
    const skipToday = (why: string): 'failed' => {
      skipped.set(`${base}|${v}`, dayOf(fx.now()));
      log(`v${v} could not be given up (${why}); skipped for today`);
      return 'failed';
    };
    let w;
    try {
      w = await fx.missions.strategyRejudge({ version: v, benchBase: base, againstVersion: pop.active.version, outcome, reason: text, bench });
    } catch (e) {
      if (giveUp) return skipToday(`strategy-rejudge failed: ${msg(e).slice(0, 160)}`);
      // the outcome is unknown: no second decision today (it would run the holdouts again)
      return failed(v, `strategy-rejudge ${outcome} for v${v} failed`, 'skipped', `strategy-rejudge ${outcome} v${v} failed (${msg(e).slice(0, 200)})`);
    }
    if (!w.ok) {
      const err = w.refusal.error;
      if (giveUp) return skipToday(`strategy-rejudge refused: ${err}`);
      // a rollback or a promotion since the call began: nothing written; the next call judges the member from its done runs
      if (err === 'cooling_off' || err === 'active_changed') {
        log(`strategy-rejudge ${outcome} v${v} was refused (${err}); nothing written; it would have been ${reason}`);
        return 'skipped';
      }
      if (err === 'idea_changed' && outcome === 'active') return write(v, ms, 'refused', `refused at the decision (idea_changed); it would have been ${reason}`, bench);
      // the member left the pool, was re-judged or is gone (the next load leaves it out of the queue); anything else waits a day
      if (!['not_in_pool', 'already_rejudged', 'no_such_strategy', 'not_rejudgeable'].includes(err)) {
        return failed(v, `strategy-rejudge ${outcome} for v${v} was refused (${err}); nothing written`, 'skipped');
      }
      log(`strategy-rejudge ${outcome} v${v} was refused (${err}); nothing written`);
      return 'skipped';
    }
    // the member stays in the pool with its runs and mean (after `active` the old active stays too)
    const a = poolAggregates(ms, N);
    const poolReason = red(`re-judged: ${outcome === 'active' ? 'promoted' : 'refused'} (${meanText(ms)} vs the active v${pop.active.version}'s ${A.mean.toFixed(1)})`).slice(0, 300);
    try {
      const p = await fx.missions.populationSet({ benchBase: base, version: v, inPool: true, reason: poolReason, ...a, engineerSeconds: Math.max(0, a.engineerSeconds) });
      if (!p.ok) log(`the pool row of v${v} was refused (${p.refusal.error})`);
    } catch (e) { log(`the pool row of v${v} could not be written (${msg(e).slice(0, 160)})`); }
    await line({ outcome: 'rejudge', version: v, runs: ms.runs, mean: oneDecimal(ms.mean), reason: text.slice(0, 300) });
    log(`v${v} re-judged: ${outcome === 'active' ? 'promoted' : 'refused'} (${meanText(ms)})`);
    return 'decided';
  };

  /** final review F2: the durable give-up (strategy-rejudge refused, counts only); `failed`: the member is skipped for the day */
  const giveUp = async (v: number): Promise<RejudgeResult | 'failed'> => {
    const { ms, rejudgeIds } = await scoreOf(v);
    const reason = `refused: the re-judge could not be completed in ${REJUDGE_GIVE_UP_DAYS} days (${ms.runs} of up to 3 runs done)`;
    log(`v${v} is given up: ${reason}`);
    return write(v, ms, 'refused', reason, benchOf(ms, rejudgeIds, null), true);
  };
  /** the UTC days with a `rejudge-error` line of version `v` on the base (runner-history: durable across restarts) */
  const errorDays = (v: number): Set<string> => new Set(h.filter((e) => e.event === 'population' && e.outcome === 'rejudge-error' && e.version === v && e.base === base)
    .map((e) => String(e.at).slice(0, 10)));
  /**
   * final review F2 (the controller's clarification): a failure that ends a call (a throw, a run that failed before its start line,
   * a failed or unknown write): the re-judge pauses for the UTC day (`none` until then: the day's cycle may run), one `population`
   * line `rejudge-error` (the version, a counts-only reason; never an error text), and on the member's second UTC day with such a
   * line it is given up at once. `logText` (redacted by `log`) may hold the error text.
   */
  const failed = async (v: number, reason: string, result: RejudgeResult, logText = reason): Promise<RejudgeResult> => {
    waitForTomorrow(fx, base);
    log(`${logText}; the re-judge waits for tomorrow (cycles may run)`);
    await line({ outcome: 'rejudge-error', version: v, reason: red(`${reason}; the re-judge waits for tomorrow`).slice(0, 300) });
    const days = errorDays(v).add(today);
    if (days.size < REJUDGE_GIVE_UP_DAYS) return result;
    const g = await giveUp(v);
    return g === 'failed' ? result : g;
  };

  // ---- final review F2: a member not decided 2 UTC days after its first rejudge start line, or with failures (`rejudge-error`)
  // on 2 UTC days, is given up (durable) ----
  let head: { version: number; d1: number } | undefined;
  for (const q of order) {
    const at = starts.get(q.version);
    const startedLong = at !== undefined && dayIndex(fx.now()) - dayIndex(at) >= REJUDGE_GIVE_UP_DAYS;
    if (!startedLong && errorDays(q.version).size < REJUDGE_GIVE_UP_DAYS) { head = q; break; }
    const r = await giveUp(q.version);
    if (r !== 'failed') return r;
  }
  if (head === undefined) return 'none';
  const v = head.version;
  try {
    return await judge(v);
  } catch (e) {
    // a throw while v is judged (a CLI read, a read-back that misses the run just done): v's failure (rejudgeStep's catch takes the rest)
    return await failed(v, `the re-judge of v${v} stopped on an error`, 'skipped', `not finished: ${msg(e).slice(0, 300)}`);
  }

  /** the rest of the call for the head member `v` (the budget, S7-R12, the runs, the holdouts, the decision) */
  async function judge(v: number): Promise<RejudgeResult> {
    /**
     * a run that did not end done: no write (its done runs are kept and counted by the next call). Never the bench's error text.
     * final review F2: an error before the run's start line (S7-R12 never counts it) is v's failure: the re-judge pauses for the day.
     */
    const notDone = async (who: string, r: Exclude<BenchOutcome, { kind: 'done' }>, began: boolean): Promise<RejudgeResult> => {
      if (r.kind === 'error' && !began) return failed(v, `${who} failed before it started`, 'stopped');
      log(`${who} ${r.kind === 'error' ? 'failed (see the bench run\'s lines)' : r.kind}; no decision`);
      return 'stopped';
    };
    const first = pop.means.get(v)!;
    const started = isStarted(v);
    const usage = await fx.missions.benchUsage({ benchBase: base });
    const over = rejudgeBudget({ weekSeconds: usage.weekSeconds, rejudgeSeconds: usage.rejudgeSeconds, started, weeklyMin: o.weeklyMin });
    if (over !== null) {
      if (over.stop === 'cap') {
        // one line per base: the cap never falls (rejudge minutes of any age count)
        if (!h.some((e) => e.event === 'population' && e.outcome === 'rejudge-ended' && e.base === base)) {
          await line({ outcome: 'rejudge-ended', reason: red(`the re-judge ended at its cap: ${over.reason}; members not yet re-judged keep their one run`).slice(0, 300) });
        }
      }
      // the week: since S14-R7 the re-judge's reserve (POPULATION.rejudgeReserveMin, 80) is smaller than a cycle's (cycleReserveMin,
      // 110), so with a 240-minute week a member starts while the week is at 160 minutes or less, and over 160 the cycle's own reserve
      // (it needs 130 or less) records `budget` in the same tick
      onceADay(fx, `rejudge-${over.stop}`, `rejudge ${base.slice(0, 12)}: no member starts: ${over.reason}`);
      return 'none';
    }

    // ---- 3. S7-R12: 2 stopped or failed rejudge runs today wait for tomorrow (cycles wait too) ----
    const stopped = stoppedToday(h, 'rejudge', fx.now());
    if (stopped >= POPULATION.stoppedPerPurposePerDay) {
      waitForTomorrow(fx, base, true);
      onceADay(fx, 'rejudge-wait', `rejudge ${base.slice(0, 12)}: waits for tomorrow: ${stopped} rejudge runs stopped or failed today (at most ${POPULATION.stoppedPerPurposePerDay}, S7-R12)`);
      return 'skipped';
    }

    // ---- 4. the sequential decision from run k = 1 + its done rejudge runs (afterScreen's flow, purpose rejudge) ----
    const memberRow = listed.get(v)!;
    const activeRow = listed.get(pop.active.version)!;
    const member = { version: v, engineerGuidance: memberRow.engineerGuidance, ideaGuidance: memberRow.ideaGuidance };
    const activeS = { version: activeRow.version, engineerGuidance: activeRow.engineerGuidance, ideaGuidance: activeRow.ideaGuidance };
    const deadline: BenchDeadline = { at: fx.now() + SELF_IMPROVE_WALL_MS, reason: `the re-judge reached its wall-time limit of ${SELF_IMPROVE_WALL_MS / 3_600_000} h` };
    let { ms, rejudgeIds } = first.rejudgeRuns >= 1 ? await readBack(v) : { ms: first, rejudgeIds: [] as string[] };
    const kOf = (s: MeanScore) => Math.min(3, Math.max(1, s.runs)) as 1 | 2 | 3;
    const decideNow = (k: 1 | 2 | 3) => sequentialDecision({ k, childMean: ms.mean, activeMean: A.mean, activeRuns: A.runs });
    let dec = decideNow(kOf(ms));
    log(`v${v} is re-judged against the active v${pop.active.version} (${meanText(ms)} vs ${meanText(A)})`);
    while (dec.step === 'continue') {
      // the member's own first run is no known record (by id): every other complete full train run on the base is
      const subset = repeatSubsetOf({ trainIds: pop.trainIds, others: pop.fullRuns.filter((r) => r.run !== ms.firstRun).map((r) => r.perTask), first: ms.first });
      if (subset.length === 0) {
        log('the repeat subset is empty; the train check is decided on the runs so far');
        dec = decideNow(3);
        break;
      }
      let began = false;
      const r = await runBench(fx, { strategy: member, split: 'train', purpose: 'rejudge', tasks: subset, deadline, onStart: () => { began = true; } });
      if (r.kind !== 'done') return await notDone(`v${v}'s re-judge run`, r, began);
      const back = await readBack(v);
      // never a further run on a read that does not show this one (it would repeat it); the throw is v's failure (below)
      if (back.ms.runs <= ms.runs) throw new Error(`the re-judge run of v${v} is not in its runs read back`);
      ({ ms, rejudgeIds } = back);
      dec = decideNow(kOf(ms));
    }

    /** the decision's write (the member's score as it stands; `written` never `failed`: only a give-up answers that) */
    const decide = async (outcome: 'active' | 'refused', reason: string, hold: Extract<BenchOutcome, { kind: 'done' }> | null): Promise<RejudgeResult> => {
      const r = await write(v, ms, outcome, reason, benchOf(ms, [...rejudgeIds, ...holdRuns], hold));
      return r === 'failed' ? 'skipped' : r;
    };
    const holdRuns: string[] = [];

    if (dec.step !== 'pass') return await decide('refused', dec.reason, null);
    // ---- 5. the 1.5× rule on train before any holdout (the member's first full run vs the active's A/A mean) ----
    const minutes = { child: ms.engineerSeconds / 60, active: A.engineerSeconds / 60 };
    const slow = minutesRefusal(minutes, dec.reason);
    if (slow !== null) return await decide('refused', slow, null);
    const holdIds = set.tasks.filter((t) => t.split === 'holdout').map((t) => t.id);
    /** final review F3: a holdout done today in this process is reused (bench-cached never returns a rejudge run); else cachedOrRun */
    const memo = mapOf(holdMemo, fx);
    const holdout = async (s: typeof member, who: string): Promise<{ r: BenchOutcome; began: boolean }> => {
      const key = `${base}|${s.version}|${dayOf(fx.now())}`;
      const kept = memo.get(key);
      if (kept) {
        log(`${who} v${s.version}'s holdout of today is reused (${kept.run ?? 'no run id'})`);
        return { r: kept, began: true };
      }
      let began = false;
      const r = await cachedOrRun(fx, { strategy: s, split: 'holdout', set, tasks: holdIds, deadline, purpose: 'rejudge', who, log, onStart: () => { began = true; } });
      if (r.kind === 'done') {
        for (const k of memo.keys()) if (!k.endsWith(`|${dayOf(fx.now())}`)) memo.delete(k);
        memo.set(key, r);
      }
      return { r, began };
    };
    const m = await holdout(member, 'the member');
    if (m.r.kind !== 'done') return await notDone(`v${v}'s holdout run`, m.r, m.began);
    const mHold = m.r;
    if (mHold.run) holdRuns.push(mHold.run);
    const a = await holdout(activeS, 'the active');
    if (a.r.kind !== 'done') return await notDone(`the active v${activeS.version}'s holdout run`, a.r, a.began);
    const aHold = a.r;
    const fc = finalCheck({ child: { holdout: mHold.solved, holdoutTotal: mHold.total, minutes: minutes.child }, active: { holdout: aHold.solved, holdoutTotal: aHold.total, minutes: minutes.active } });
    const reason = judgedReason(dec.reason, fc);
    if (!fc.promote) return await decide('refused', reason, mHold);
    // ---- 6. S4-R30: the owner's switches read again right before the write that changes the agents ----
    const stopNow = await o.ownerStop();
    if (stopNow !== null) {
      log(`v${v} not promoted: ${stopNow}; nothing written (it would have been ${reason})`);
      return 'skipped';
    }
    return await decide('active', reason, mHold);
  }
}

