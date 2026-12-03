// Evolution step 8 (Task 6, design §5.4; rulings S8-R10, S8-R11, S8-R13): the re-judge. A pool member that is not the active, has
// exactly one complete full train run whose count clears run 1 of the sequential rule against the active's mean, and was never
// re-judged on the base (rejudgeQueue) gets the rest of the sequential decision of a cycle (§5.2 from run 2 on), highest d1 first:
//   loadPopulation → the stored rows rewritten (tag `rejudge`: the rows show runs and means before any cycle) → the queue →
//   the budget (a member that has not started reserves 45 minutes in the week's 240 and in the base's 60 re-judge minutes; a started
//   member is never cut) → 2 stopped or failed `rejudge` runs today wait for tomorrow (S7-R12) → repeat runs of purpose `rejudge` on
//   the informative tasks (repeatSubsetOf, the member's first run left out of the known records) → sequentialDecision → the 1.5×
//   rule → the member's holdout and the active's (bench-cached, else a `rejudge` run; both in the same call: a holdout cannot be
//   read back later) → finalCheck → `strategy-rejudge` (active or refused; it never starts a cooling-off) → the member's pool row
//   (poolAggregates) and one `population` line `rejudge`.
// One member per call, its whole sequence in that call (a started member is never cut, S8-R13); its done runs are kept and counted
// by the next call after a stop or a restart (meanScore reads them back), so a run is never repeated. The tick (selfimprove.ts) runs
// it in idle ticks before any cycle; it never writes a `self-improve` line and never uses the day's cycle slot (S8-R11).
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

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** per base: when a call last returned `none` (in memory: a restart reads the CLI again) */
const noneAt = new WeakMap<RunnerEffects, Map<string, number>>();
/** per base: the UTC day the re-judge waits out (2 stopped runs today, or a failed write), so a waiting tick reads no CLI */
const waitDay = new WeakMap<RunnerEffects, Map<string, string>>();

/** `none` within REJUDGE_QUIET_MS of a call on `base` that returned `none`; else null (unknown: rejudgeStep reads the CLI) */
export function rejudgeKnown(fx: RunnerEffects, base: string): 'none' | null {
  const at = noneAt.get(fx)?.get(base);
  return at !== undefined && fx.now() - at < REJUDGE_QUIET_MS ? 'none' : null;
}

/**
 * One re-judge call on `set`'s base (see the header). `o.ownerStop` is read right before a promotion is written (S4-R30): a stop
 * then writes nothing (`skipped`). Never throws.
 */
export async function rejudgeStep(fx: RunnerEffects, set: BenchTaskSet, o: { ownerStop: () => Promise<string | null> }): Promise<RejudgeResult> {
  const base = set.benchBase;
  const secrets = await fx.secrets().catch(() => [] as string[]);
  const red = (s: string) => storable(secrets.length ? redactSecrets(s, secrets) : s);
  const log = (m: string) => fx.log(`rejudge ${base.slice(0, 12)}: ${red(m).slice(0, 400)}`);
  let r: RejudgeResult | 'unread';
  try {
    r = await step(fx, set, o, { red, log });
  } catch (e) {
    quietLog(fx, 'rejudge-failed', `rejudge ${base.slice(0, 12)}: not finished: ${red(msg(e)).slice(0, 300)}; tried again at the next idle tick`);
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

async function step(fx: RunnerEffects, set: BenchTaskSet, o: { ownerStop: () => Promise<string | null> }, io: Io): Promise<RejudgeResult | 'unread'> {
  const { red, log } = io;
  const base = set.benchBase;
  const waiting = waitDay.get(fx) ?? new Map<string, string>();
  waitDay.set(fx, waiting);
  if (waiting.get(base) === dayOf(fx.now())) return 'skipped';
  const waitForTomorrow = () => waiting.set(base, dayOf(fx.now()));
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
  const A = pop.means.get(pop.active.version);
  if (!A) return 'none';
  await rewriteStored(fx, { base, tag: 'rejudge', log }, pop);

  // ---- 2. the queue (S8-R11); strategy-rejudge takes only a refused or retired member, so no other is ever queued (never re-run) ----
  const rowOf = new Map(pop.rows.map((r) => [r.version, r]));
  const listed = new Map(pop.list.map((s) => [s.version, s]));
  const queue = rejudgeQueue(pop.members.filter((m) => ['refused', 'retired'].includes(listed.get(m.version)?.state ?? '')).map((m) => ({
    version: m.version, inPool: m.inPool, active: m.active, score: pop.means.get(m.version) ?? null, rejudgedAt: rowOf.get(m.version)?.rejudgedAt ?? null })), A.mean);
  if (queue.length === 0) return 'none';
  const v = queue[0]!.version;
  const first = pop.means.get(v)!;
  const started = first.rejudgeRuns >= 1;
  const usage = await fx.missions.benchUsage({ benchBase: base });
  const over = rejudgeBudget({ weekSeconds: usage.weekSeconds, rejudgeSeconds: usage.rejudgeSeconds, started });
  if (over !== null) {
    if (over.stop === 'cap') {
      // one line per base: the cap never falls (rejudge minutes of any age count)
      const h = await fx.readHistory();
      if (!h.some((e) => e.event === 'population' && e.outcome === 'rejudge-ended' && e.base === base)) {
        await line({ outcome: 'rejudge-ended', reason: red(`the re-judge ended at its cap: ${over.reason}; members not yet re-judged keep their one run`).slice(0, 300) });
      }
    }
    // the week: the cycle's own 70-minute reserve records `budget`
    onceADay(fx, `rejudge-${over.stop}`, `rejudge ${base.slice(0, 12)}: no member starts: ${over.reason}`);
    return 'none';
  }

  // ---- 3. S7-R12: 2 stopped or failed rejudge runs today wait for tomorrow (cycles wait too) ----
  const stopped = stoppedToday(await fx.readHistory(), 'rejudge', fx.now());
  if (stopped >= POPULATION.stoppedPerPurposePerDay) {
    waitForTomorrow();
    onceADay(fx, 'rejudge-wait', `rejudge ${base.slice(0, 12)}: waits for tomorrow: ${stopped} rejudge runs stopped or failed today (at most ${POPULATION.stoppedPerPurposePerDay}, S7-R12)`);
    return 'skipped';
  }

  // ---- 4. the sequential decision from run k = 1 + its done rejudge runs (afterScreen's flow, purpose rejudge) ----
  const memberRow = listed.get(v)!;
  const activeRow = listed.get(pop.active.version)!;
  const member = { version: v, engineerGuidance: memberRow.engineerGuidance, ideaGuidance: memberRow.ideaGuidance };
  const activeS = { version: activeRow.version, engineerGuidance: activeRow.engineerGuidance, ideaGuidance: activeRow.ideaGuidance };
  const deadline: BenchDeadline = { at: fx.now() + SELF_IMPROVE_WALL_MS, reason: `the re-judge reached its wall-time limit of ${SELF_IMPROVE_WALL_MS / 3_600_000} h` };
  /** the member's score and its rejudge run ids, read back from its runs on the base (what the next call would read) */
  const readBack = async (): Promise<{ ms: MeanScore; rejudgeIds: string[] }> => {
    const rows = await fx.missions.benchResults({ strategyVersion: v, benchBase: base, split: 'train' });
    const ms = meanScore(rows, { version: v, benchBase: base, trainIds: pop.trainIds });
    if (!ms) throw new Error(`the runs of v${v} cannot be read back`);
    // the bench's run ids (informational, bench.runIds): its done rejudge runs, oldest first, as many as the mean uses
    const ids = rows.filter((r) => r.strategyVersion === v && r.benchBase === base && r.purpose === 'rejudge' && r.state === 'done')
      .sort((a: BenchRunRow, b: BenchRunRow) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).map((r) => r.id).slice(0, ms.rejudgeRuns);
    return { ms, rejudgeIds: ids };
  };
  let { ms, rejudgeIds } = started ? await readBack() : { ms: first, rejudgeIds: [] as string[] };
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
    const r = await runBench(fx, { strategy: member, split: 'train', purpose: 'rejudge', tasks: subset, deadline });
    if (r.kind !== 'done') return notDone(log, `v${v}'s re-judge run`, r);
    const back = await readBack();
    // never a further run on a read that does not show this one (it would repeat it)
    if (back.ms.runs <= ms.runs) {
      waitForTomorrow();
      throw new Error(`the re-judge run of v${v} is not in its runs read back; the re-judge waits for tomorrow`);
    }
    ({ ms, rejudgeIds } = back);
    dec = decideNow(kOf(ms));
  }

  /** the strategy-rejudge bench (T5 step 5): the first run's count, the runs and means on both sides, the run ids (≤ 8) */
  const holdRuns: string[] = [];
  const benchOf = (hold: Extract<BenchOutcome, { kind: 'done' }> | null): StrategyBench => ({
    benchBase: base, trainSolved: ms.firstSolved, trainTotal: N, holdoutSolved: hold ? hold.solved : null, holdoutTotal: hold ? hold.total : null,
    engineerSeconds: Math.round(ms.engineerSeconds + (hold ? hold.engineerSeconds : 0)), runIds: [ms.firstRun, ...rejudgeIds, ...holdRuns].filter((x) => x).slice(0, 8),
    againstVersion: pop.active.version, runs: ms.runs, meanSolved: oneDecimal(ms.mean), againstMean: oneDecimal(A.mean) });

  /** 6-7: strategy-rejudge, then the member's pool row and the `rejudge` line */
  const write = async (outcome: 'active' | 'refused', reason: string, bench: StrategyBench): Promise<RejudgeResult> => {
    const text = red(`re-judged: ${reason}`).slice(0, 600);
    let w;
    try {
      w = await fx.missions.strategyRejudge({ version: v, benchBase: base, againstVersion: pop.active.version, outcome, reason: text, bench });
    } catch (e) {
      // the outcome is unknown: no second decision today (it would run the holdouts again)
      waitForTomorrow();
      log(`strategy-rejudge ${outcome} v${v} failed (${msg(e).slice(0, 200)}); the re-judge waits for tomorrow`);
      return 'skipped';
    }
    if (!w.ok) {
      const err = w.refusal.error;
      // a rollback or a promotion since the call began: nothing written; the next call judges the member from its done runs
      if (err === 'cooling_off' || err === 'active_changed') {
        log(`strategy-rejudge ${outcome} v${v} was refused (${err}); nothing written; it would have been ${reason}`);
        return 'skipped';
      }
      if (err === 'idea_changed' && outcome === 'active') return write('refused', `refused at the decision (idea_changed); it would have been ${reason}`, bench);
      // the member left the pool, was re-judged or is gone (the next load leaves it out of the queue); anything else waits a day
      if (!['not_in_pool', 'already_rejudged', 'no_such_strategy', 'not_rejudgeable'].includes(err)) waitForTomorrow();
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

  if (dec.step !== 'pass') return write('refused', dec.reason, benchOf(null));
  // ---- 5. the 1.5× rule on train before any holdout (the member's first full run vs the active's A/A mean) ----
  const minutes = { child: ms.engineerSeconds / 60, active: A.engineerSeconds / 60 };
  const slow = minutesRefusal(minutes, dec.reason);
  if (slow !== null) return write('refused', slow, benchOf(null));
  const holdIds = set.tasks.filter((t) => t.split === 'holdout').map((t) => t.id);
  const mHold = await cachedOrRun(fx, { strategy: member, split: 'holdout', set, tasks: holdIds, deadline, purpose: 'rejudge', who: `rejudge ${base.slice(0, 12)}: the member` });
  if (mHold.kind !== 'done') return notDone(log, `v${v}'s holdout run`, mHold);
  if (mHold.run) holdRuns.push(mHold.run);
  const aHold = await cachedOrRun(fx, { strategy: activeS, split: 'holdout', set, tasks: holdIds, deadline, purpose: 'rejudge', who: `rejudge ${base.slice(0, 12)}: the active` });
  if (aHold.kind !== 'done') return notDone(log, `the active v${activeS.version}'s holdout run`, aHold);
  const fc = finalCheck({ child: { holdout: mHold.solved, holdoutTotal: mHold.total, minutes: minutes.child }, active: { holdout: aHold.solved, holdoutTotal: aHold.total, minutes: minutes.active } });
  const reason = judgedReason(dec.reason, fc);
  if (!fc.promote) return write('refused', reason, benchOf(mHold));
  // ---- 6. S4-R30: the owner's switches read again right before the write that changes the agents ----
  const stopNow = await o.ownerStop();
  if (stopNow !== null) {
    log(`v${v} not promoted: ${stopNow}; nothing written (it would have been ${reason})`);
    return 'skipped';
  }
  return write('active', reason, benchOf(mHold));
}

/** a run that did not end done: no write (its done runs are kept and counted by the next call). Never the bench's error text */
function notDone(log: (m: string) => void, who: string, r: Exclude<BenchOutcome, { kind: 'done' }>): 'stopped' {
  log(`${who} ${r.kind === 'error' ? 'failed (see the bench run\'s lines)' : r.kind}; no decision`);
  return 'stopped';
}
