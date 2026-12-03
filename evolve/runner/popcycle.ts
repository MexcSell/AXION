// Evolution step 7 (Task 4b, design §5.3-§5.6; rulings S7-R8, S7-R9, S7-R10, S7-R15, S7-R16, S7-R18, S7-R19): the population cycle's
// own steps. selfimprove.ts's runCycle keeps the shared frame (the task sets, the evidence, the proposer's tree and call, the
// pre-check and the screen, every guard of step 4) and calls these on an image whose `config` answers population: true:
//   loadPopulation (strategy-list, population-list, bench-margin, bench-results per version: fitness, behaviour and novelty
//   computed here, never stored) → the active joins the pool when it has no row → the stored fitness and novelty of every pool
//   member rewritten (S7-R10: they are recomputed at each cycle) → an active with no train result on the base is benched instead
//   of a child (a rollback target, §5.5) → the draw (drawParent, seed = the cycle id; `selection-record`) → the two neighbour
//   texts (text distance only, scrubbed like the parent's) → [runCycle: propose, candidate with the drawn parent, pre-check,
//   near-duplicate refusal, screen] → the child's train run, raced against the active (S7-R16) → promoteCheck against the active's
//   train result (its merged A/A, else its newest done train run: never re-run, S7-R19) with the margin M → the holdout only when
//   the train part passed → `strategy-decide` with bench.againstVersion (S7-R8) → a promoted child joins the pool as the active (the
//   old active stays); a child not promoted is admitted (admit) or not, a full pool evicts the lowest member older than 3 days or
//   refuses the child ("pool full", S7-R18). A raced-out child is refused and never admitted (its run keeps it in the archive).
// Step 8 (design §5.1-§5.5, S8-R2, S8-R3, S8-R9, S8-R14): a strategy's score is its mean over its runs on the base (meanScore: the
//   active's two A/A runs averaged, not merged; a child's run 1 and its repeat runs); fitness = mean / N in the draw, the admission,
//   the eviction and every stored row (poolAggregates); the behaviour descriptor stays step 7's. The child's train check is the
//   sequential rule (sequentialDecision) instead of paired wins − losses ≥ M (M stays recorded, no longer decides): run 1 raced
//   against the floor of the active's mean → after run 1 refuse or continue → repeat runs (purpose `repeat`) on the informative
//   tasks (repeatSubsetOf over every complete full train run on the base) → pass, refuse or a third run → the 1.5× rule, the
//   holdouts and finalCheck.
// Anti-gaming: behaviour descriptors, per-task results and the repeat subset live here, in memory; nothing sent to a model, written
// to runner-history or to `evolve_population` holds one (reasons and lines hold versions, counts and means only).

import { admit, drawParent, evictee, finalCheck, meanOf, meanScore, nearDuplicate, neighbours as nearestTexts, novelty, oneDecimal, outcomeOf, paired,
  poolAggregates, POPULATION, repeatSubsetOf, sequentialDecision, wordSet } from './population.ts';
import type { MeanScore, Member, TaskOutcome } from './population.ts';
import { runBench } from './bench.ts';
import type { BenchDeadline, BenchOutcome, BenchTaskSet, CliStrategyRow } from './bench.ts';
import type { HistoryEntry, RunnerEffects } from './loop.ts';
import type { Strategy } from './strategy.ts';
import { capGuidance } from './strategy.ts';
import { completeRuns, meanText, onceADay, oneOffOver, quietLog, runScore, trainScoreOf } from './oneoff.ts';
import type { PopulationMember, PopulationSetBody, Score } from './oneoff.ts';
import type { AggScore, CycleScores, Forbidden, SelfImproveOutcome, StrategyBench } from './selfimprove.ts';
import { cleanText, scrubber } from './selfimprove.ts';

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const same = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || b === null || b === undefined ? a === b : Math.abs(a - b) < 1e-9);

// ---- the population of a bench base ----

export type Population = {
  /** the archive (every strategy with a train run on the base, complete or raced-out) and every pool member, the active included */
  members: Member[];
  /** the train task ids of the set, sorted */
  trainIds: string[];
  /** the promotion margin M of the base (bench-margin) */
  margin: number;
  active: Member;
  /** each member's novelty against all the others (S7-R10: behaviour + text when both have a complete train result, else text only) */
  novelty: Map<number, number>;
  /** each member's complete train result (the active's: its merged A/A runs, else its newest done train run): the behaviour and the regressions count */
  scores: Map<number, Score>;
  /** step 8 (§5.1): each member's mean score on the base (meanScore); fitness, the race, the admission and the stored rows use it */
  means: Map<number, MeanScore>;
  /**
   * step 8 (§5.3): every complete full train run of every listed version on the base (a candidate without a row excepted), in memory
   * only; the repeat subset's known records. A caller leaves the judged version's own first run out (by id).
   */
  fullRuns: { run: string; perTask: Map<string, boolean> }[];
  /** population-list's rows on the base */
  rows: PopulationMember[];
  /** strategy-list (the texts) */
  list: CliStrategyRow[];
};

/**
 * The population of `set`'s base from the mission CLI: strategy-list, population-list, bench-margin and bench-results for every
 * listed version (candidates excepted). Descriptors, fitness and novelty are computed here and never stored. A pool row whose
 * version is not in strategy-list is skipped with a log line (Review Focus). Throws when the margin is unset (the one-off work is
 * not done), there is no active strategy or no train task.
 */
export async function loadPopulation(fx: RunnerEffects, set: BenchTaskSet, pre: { list?: CliStrategyRow[]; active?: Strategy | null; log?: (m: string) => void } = {})
  : Promise<Population> {
  const base = set.benchBase;
  const log = pre.log ?? ((m: string) => fx.log(`population ${base.slice(0, 12)}: ${m}`));
  const trainIds = set.tasks.filter((t) => t.split === 'train').map((t) => t.id).sort();
  const N = trainIds.length;
  if (N === 0) throw new Error('the task set has no train task');
  const list = pre.list ?? await fx.missions.strategyList();
  const activeRaw = pre.active !== undefined ? pre.active : await fx.missions.strategyActive();
  if (!activeRaw) throw new Error('the database holds no active strategy');
  if (!list.some((s) => s.version === activeRaw.version)) throw new Error(`the active strategy v${activeRaw.version} is not in strategy-list`);
  const m = await fx.missions.benchMargin({ benchBase: base });
  if (m.margin === null) throw new Error('the promotion margin of this bench base is not set (the one-off work is not done)');
  const rows = await fx.missions.populationList({ benchBase: base });
  const listed = new Set(list.map((s) => s.version));
  for (const r of rows) if (r.inPool && !listed.has(r.version)) log(`the pool member v${r.version} is not in strategy-list (its strategy row is gone): skipped`);
  const rowOf = new Map(rows.filter((r) => listed.has(r.version)).map((r) => [r.version, r]));
  const scores = new Map<number, Score>();
  const means = new Map<number, MeanScore>();
  const fullRuns: Population['fullRuns'] = [];
  const members: Member[] = [];
  for (const s of [...list].sort((a, b) => a.version - b.version)) {
    const isActive = s.version === activeRaw.version;
    const row = rowOf.get(s.version);
    // a leftover candidate has no result worth reading (the cycle refuses it first); any other version: its runs on this base only
    const runs = s.state === 'candidate' && !row ? [] : await fx.missions.benchResults({ strategyVersion: s.version, benchBase: base, split: 'train' });
    const ofBase = runs.filter((r) => r.benchBase === base && r.strategyVersion === s.version && r.split === 'train');
    const archived = ofBase.some((r) => r.state === 'done' || r.state === 'raced-out');
    const complete = completeRuns(ofBase, s.version, base, trainIds);
    for (const r of complete) fullRuns.push({ run: r.id, perTask: new Map(r.results!.map((x) => [x.taskId, x.solved] as [string, boolean])) });
    const sc = trainScoreOf(complete, isActive);
    if (sc) scores.set(s.version, sc);
    const ms = meanScore(ofBase, { version: s.version, benchBase: base, trainIds });
    if (ms) means.set(s.version, ms);
    const inPool = row?.inPool === true;
    if (!archived && !inPool && !isActive) continue;
    members.push({ version: s.version, parent: null, text: wordSet(s.engineerGuidance), behaviour: sc ? sc.behaviour : null,
      fitness: ms ? poolAggregates(ms, N).fitness : null, engineerSeconds: ms ? Math.round(ms.engineerSeconds) : null,
      inPool, joinedAt: inPool ? Date.parse(row!.joinedAt) : null, active: isActive });
  }
  const active = members.find((x) => x.active)!;
  const pop: Population = { members, trainIds, margin: m.margin, active, novelty: new Map(), scores, means, fullRuns, rows, list };
  recomputeNovelty(pop);
  return pop;
}

/** every member's novelty against all the others, in 0..1 */
export function recomputeNovelty(pop: Population): void {
  pop.novelty.clear();
  for (const x of pop.members) pop.novelty.set(x.version, clamp01(novelty(x, pop.members, pop.trainIds)));
}

/** the aggregates population-set takes for a member (never a descriptor): step 8's poolAggregates of its mean score, and its novelty */
function aggregates(pop: Population, v: number): Pick<PopulationSetBody, 'fitness' | 'novelty' | 'trainSolved' | 'trainTotal' | 'engineerSeconds' | 'runs' | 'meanSolved'> {
  const ms = pop.means.get(v);
  const nv = pop.novelty.get(v);
  const a = ms ? poolAggregates(ms, pop.trainIds.length) : null;
  return {
    ...(a ? { ...a, engineerSeconds: Math.max(0, a.engineerSeconds) } : {}),
    ...(nv !== undefined ? { novelty: clamp01(nv) } : {}),
  };
}

// ---- the cycle's context (runCycle's closures) ----

export type PopCycleCtx<R = unknown> = {
  cycle: string;
  set: BenchTaskSet;
  secrets: string[];
  forbidden: Forbidden;
  deadline: BenchDeadline;
  /** the DB's active strategy (the guidance capped) */
  active: Strategy;
  list: CliStrategyRow[];
  /** redact and make storable */
  red: (s: string) => string;
  /** the cycle's end line and result (runCycle's `end`) */
  end: (outcome: SelfImproveOutcome, reason: string) => Promise<R>;
  /** strategy-decide refused for the candidate (runCycle's `refuse`) */
  refuse: (reason: string, bench: StrategyBench | null) => Promise<boolean>;
  /** null, or the end of the cycle (`stopped`) when the owner's switches or the wall time stop it before `what` */
  gate: (what: string) => Promise<R | null>;
  overTime: () => boolean;
  ownerStop: () => Promise<string | null>;
  /** the version and the aggregate scores the end line carries; step 8: the repeat runs this cycle started */
  state: { version?: number; scores?: CycleScores; repeatRuns?: number };
  log: (m: string) => void;
  /** the active's holdout: from the 7-day cache, else a fresh `cycle` run (selfimprove.ts cachedOrRun) */
  activeHoldout: () => Promise<BenchOutcome & { cached?: true }>;
};

const line = (fx: RunnerEffects, ctx: PopCycleCtx, e: Omit<HistoryEntry, 'at' | 'event' | 'base'>) => fx.appendHistory({ event: 'population', base: ctx.set.benchBase, cycle: ctx.cycle, ...e })
  .catch((x: unknown) => ctx.log(`the population line failed (${ctx.red(msg(x)).slice(0, 160)})`));

type PoolEntry = { version: number; fitness: number | null; novelty: number; active: boolean; joinedAt: number; engineerSeconds?: number | null };

/**
 * who leaves a pool that must shrink: evictee() (never the active, never one under 3 days old); with `cap` (S7-R21: the active
 * must join or the pool is over P) and nobody eligible, the lowest f + λn of the non-active members whatever its age. null: nobody.
 */
export function leaver(pool: PoolEntry[], now: number, cap: boolean): { version: number; byCap: boolean } | null {
  const ev = evictee(pool, now);
  if (ev !== null) return { version: ev, byCap: false };
  if (!cap) return null;
  const any = evictee(pool.map((p) => ({ ...p, joinedAt: Number.NEGATIVE_INFINITY })), now);
  return any === null ? null : { version: any, byCap: true };
}

/**
 * S10-R1 (final review M2): the member a child replaces in a pool where nobody may leave by the old rule. The candidate is the
 * non-active member under `evictProtectMs` in the pool with the lowest `f + λn` (null fitness 0; ties as evictee()). It leaves only
 * when the child's fitness is at least the candidate's + one train task (`1/trainTotal`, a 1e-9 epsilon) AND the child's `f + λn` is
 * higher than the candidate's: novelty alone never counts as a task. null: nobody (the child is refused, "pool full"). Scores only.
 */
export function youngLeaver(pool: PoolEntry[], now: number, child: { fitness: number; novelty: number }, trainTotal: number)
  : { version: number; childScore: number; memberScore: number; childFitness: number; memberFitness: number } | null {
  const young = pool.filter((p) => !p.active && now - p.joinedAt < POPULATION.evictProtectMs);
  if (young.length === 0 || !(trainTotal > 0)) return null;
  // evictee() ranks the members that are old enough; with joinedAt at minus infinity every young member is "old enough" to rank
  const v = evictee(young.map((p) => ({ ...p, joinedAt: Number.NEGATIVE_INFINITY })), now);
  const m = young.find((p) => p.version === v);
  if (v === null || !m) return null;
  const score = (p: { fitness: number | null; novelty: number }) => (p.fitness ?? 0) + POPULATION.lambda * p.novelty;
  const childScore = score(child);
  const memberScore = score(m);
  const memberFitness = m.fitness ?? 0;
  return child.fitness >= memberFitness + 1 / trainTotal - 1e-9 && childScore > memberScore
    ? { version: v, childScore, memberScore, childFitness: child.fitness, memberFitness } : null;
}

const leaveReason = (why: string, score: number, byCap: boolean) => byCap
  ? `left the pool (${why}; pool cap of ${POPULATION.poolMax}, S7-R21): the lowest fitness + ${POPULATION.lambda} × novelty (${score.toFixed(2)}) of the non-active members, whatever their time in the pool`
  : `left the pool (${why}): the lowest fitness + ${POPULATION.lambda} × novelty (${score.toFixed(2)}) of the members at least ${POPULATION.evictProtectMs / 86_400_000} days in the pool`;

/**
 * §5.5: while the pool (`except` left out) holds more than `max` members, the member leaver() picks leaves it (population-set
 * inPool false); `cap` (S7-R21) lets the cap win over the 3-day protection (never over the active). Returns the versions that left,
 * and whether the pool is now at most `max` (false: nobody else may leave, or a leave was refused).
 */
async function trimPool(fx: RunnerEffects, ctx: PopCycleCtx, pop: Population, max: number, why: string, except?: number, cap = false): Promise<{ left: number[]; ok: boolean }> {
  const left: number[] = [];
  const now = fx.now();
  for (;;) {
    const pool = pop.members.filter((x) => x.inPool && x.version !== except);
    if (pool.length <= max) return { left, ok: true };
    const l = leaver(pool.map((x) => ({ version: x.version, fitness: x.fitness, novelty: pop.novelty.get(x.version) ?? 0, active: x.active, joinedAt: x.joinedAt ?? now, engineerSeconds: x.engineerSeconds })), now, cap);
    if (l === null) return { left, ok: false };
    const ev = l.version;
    const sc = pop.members.find((x) => x.version === ev)!;
    const reason = ctx.red(leaveReason(why, (sc.fitness ?? 0) + POPULATION.lambda * (pop.novelty.get(ev) ?? 0), l.byCap)).slice(0, 300);
    const w = await fx.missions.populationSet({ benchBase: ctx.set.benchBase, version: ev, inPool: false, reason });
    if (!w.ok) { ctx.log(`v${ev} could not leave the pool (${w.refusal.error})`); return { left, ok: false }; }
    sc.inPool = false;
    sc.joinedAt = null;
    left.push(ev);
    await line(fx, ctx, { outcome: 'left', version: ev, reason });
  }
}

/**
 * A member joins the pool (population-set inPool true with its aggregates). A full pool (P = 5) first loses the members evictee()
 * picks (never the active, never one under 3 days old). When nobody may leave: `force` (the active: a promoted child or a rollback
 * target, which is always a member) makes the lowest non-active member leave whatever its age (the pool cap, S7-R21); otherwise
 * the join is refused ("pool full", S7-R18). The member and the pool in `pop` are updated.
 */
export async function joinPool(fx: RunnerEffects, ctx: PopCycleCtx, pop: Population, version: number, reason: string, force: boolean)
  : Promise<{ joined: boolean; left?: number; why: string }> {
  const base = ctx.set.benchBase;
  const now = fx.now();
  // S7-R21: the active (force) joins a full pool by the cap: a non-active member leaves whatever its age
  const t = await trimPool(fx, ctx, pop, POPULATION.poolMax - 1, `for v${version}`, version, force);
  let left = t.left.at(-1);
  let ok = t.ok;
  // F4 (M1): the S10-R1 branch ran and no young member was beaten by a task (a refused write is not "not beaten")
  let notBeaten = false;
  if (!ok && !force) {
    // S10-R1: every non-active member is under 3 days old; a child that beats the weakest one by a task replaces it (the pool holds
    // exactly P then: it never goes over P). A refused write or any other case: "pool full" as before
    const kids = pop.members.filter((x) => x.inPool && x.version !== version);
    const me = pop.members.find((x) => x.version === version);
    // an old member that could not leave (a refused write) keeps the old rule first: nobody young is replaced then
    const oldStuck = kids.some((x) => !x.active && now - (x.joinedAt ?? now) >= POPULATION.evictProtectMs);
    if (me && kids.length === POPULATION.poolMax && !oldStuck) {
      const y = youngLeaver(kids.map((x) => ({ version: x.version, fitness: x.fitness, novelty: pop.novelty.get(x.version) ?? 0, active: x.active, joinedAt: x.joinedAt ?? now, engineerSeconds: x.engineerSeconds })),
        now, { fitness: me.fitness ?? 0, novelty: pop.novelty.get(version) ?? 0 }, pop.trainIds.length);
      notBeaten = y === null;
      if (y !== null) {
        const reason = ctx.red(`left the pool (replaced by v${version}: it solves at least one task more on average (fitness ${y.childFitness.toFixed(2)} vs ${y.memberFitness.toFixed(2)}) and scores higher with novelty, S10-R1)`).slice(0, 300);
        const w = await fx.missions.populationSet({ benchBase: base, version: y.version, inPool: false, reason });
        if (!w.ok) ctx.log(`v${y.version} could not leave the pool (${w.refusal.error})`);
        else {
          const out = pop.members.find((x) => x.version === y.version)!;
          out.inPool = false;
          out.joinedAt = null;
          left = y.version;
          ok = true;
          await line(fx, ctx, { outcome: 'left', version: y.version, reason });
        }
      }
    }
  }
  if (!ok) {
    const size = pop.members.filter((x) => x.inPool && x.version !== version).length;
    if (!force) return { joined: false, left, why: `pool full: ${size} members and none may leave (the active, or under ${POPULATION.evictProtectMs / 86_400_000} days in the pool${notBeaten ? ' and not beaten by at least one task, S10-R1' : ''})` };
    ctx.log(`the pool is full and no member may leave; v${version} joins as the active (the pool holds ${size + 1} until one may leave)`);
  }
  const body: PopulationSetBody = { benchBase: base, version, inPool: true, reason: ctx.red(reason).slice(0, 300) || 'joined', ...aggregates(pop, version) };
  const w = await fx.missions.populationSet(body);
  if (!w.ok) return { joined: false, left, why: `population-set v${version} was refused (${w.refusal.error})` };
  const me = pop.members.find((x) => x.version === version);
  if (me) { me.inPool = true; me.joinedAt = now; }
  await line(fx, ctx, { outcome: 'joined', version, ...scoreFields(body), reason: body.reason });
  return { joined: true, left, why: body.reason };
}

/** a `joined` line's score fields from a population-set body: the first run's count over N, the runs and the mean (one decimal) */
const scoreFields = (b: Pick<PopulationSetBody, 'trainSolved' | 'trainTotal' | 'runs' | 'meanSolved'>) => ({
  ...(b.trainSolved !== undefined ? { solved: b.trainSolved, total: b.trainTotal } : {}),
  ...(b.runs !== undefined && b.meanSolved !== undefined ? { runs: b.runs, mean: oneDecimal(b.meanSolved) } : {}),
});

/**
 * S7-R10 (ruling 4): the stored values of every member that is in the pool now (its row says so) are rewritten with this load's
 * values when they differ (step 8: the fitness from the mean, the runs and the mean too); reason `recomputed at <tag>` (the cycle:
 * `cycle <id>`). A row out of the pool is never written (inPool true would re-admit it). Never throws (a failure is logged, redacted
 * here: it is exported and the re-judge calls it too).
 */
export async function rewriteStored(fx: RunnerEffects, o: { base: string; tag: string; log: (m: string) => void }, pop: Population): Promise<void> {
  for (const r of pop.rows) {
    if (!r.inPool) continue;
    // a member that left the pool in this cycle (trimmed) is never written back with inPool true
    const me = pop.members.find((x) => x.version === r.version);
    if (!me || !me.inPool) continue;
    const a = aggregates(pop, r.version);
    const changed = (a.fitness !== undefined && !same(a.fitness, r.fitness)) || (a.novelty !== undefined && !same(a.novelty, r.novelty))
      || (a.trainSolved !== undefined && a.trainSolved !== r.trainSolved) || (a.trainTotal !== undefined && a.trainTotal !== r.trainTotal)
      || (a.engineerSeconds !== undefined && a.engineerSeconds !== r.engineerSeconds)
      || (a.runs !== undefined && a.runs !== r.runs) || (a.meanSolved !== undefined && !same(a.meanSolved, r.meanSolved));
    if (!changed) continue;
    try {
      const w = await fx.missions.populationSet({ benchBase: o.base, version: r.version, inPool: true, reason: `recomputed at ${o.tag}`, ...a });
      if (!w.ok) o.log(`the recomputed values of v${r.version} were refused (${w.refusal.error})`);
    } catch (e) {
      // final review F5: redacted here, whatever `log` the caller gives (an error text can hold a secret); no secrets → withheld
      const secrets = await fx.secrets().catch(() => [] as string[]);
      o.log(`the recomputed values of v${r.version} could not be written (${secrets.length ? capGuidance(msg(e), secrets).slice(0, 160) : 'details withheld: no secrets to redact them with'})`);
    }
  }
}

/**
 * Ruling 3: the active is always in the pool. At the start of a population tick (before the one-off step): once the one-off work
 * is over, an active without an in-pool row joins (a rollback target, a promoted child whose join failed) with its train result
 * when it has one. "Over" is oneoff.ts's oneOffOver (durable: the A/A's active has a row, or the one-off ended at its cap and its cap
 * branch joined the A/A's active). The tick runs it again when the one-off goes over in this process (final review I1). While it
 * runs (also after a rollback in the middle of the seeding) nothing is joined here: the one-off joins the current active itself.
 * Returns true when nothing is left to do. Never throws.
 */
export async function activeJoinsPool(fx: RunnerEffects, set: BenchTaskSet): Promise<boolean> {
  const base = set.benchBase;
  try {
    const m = await fx.missions.benchMargin({ benchBase: base });
    if (m.margin === null) return true;
    const active = await fx.missions.strategyActive();
    if (!active) return true;
    const rows = await fx.missions.populationList({ benchBase: base });
    const row = rows.find((r) => r.version === active.version);
    if (row?.inPool) return true;
    const trainIds = set.tasks.filter((t) => t.split === 'train').map((t) => t.id).sort();
    // while the one-off work runs it joins the current active itself (oneoff.ts oneOffOver: the one durable definition)
    if (!(await oneOffOver(fx, set, { margin: m.margin, rows, active: active.version }))) return true;
    // S7-R21: the pool never exceeds P: a full pool loses members (stored f + λn; the cap wins over the 3-day protection) first
    const now = fx.now();
    const inPool = rows.filter((r) => r.inPool && r.version !== active.version);
    while (inPool.length >= POPULATION.poolMax) {
      const l = leaver(inPool.map((r) => ({ version: r.version, fitness: r.fitness, novelty: r.novelty ?? 0, active: false, joinedAt: Date.parse(r.joinedAt), engineerSeconds: r.engineerSeconds })), now, true);
      if (l === null) break;
      const r = inPool.find((x) => x.version === l.version)!;
      const reason = leaveReason(`for the active v${active.version}`, (r.fitness ?? 0) + POPULATION.lambda * (r.novelty ?? 0), l.byCap).slice(0, 300);
      const w = await fx.missions.populationSet({ benchBase: base, version: l.version, inPool: false, reason });
      if (!w.ok) { quietLog(fx, 'active-join-leave', `population: v${l.version} could not leave the pool for the active (${w.refusal.error})`); return false; }
      inPool.splice(inPool.indexOf(r), 1);
      await fx.appendHistory({ event: 'population', base, outcome: 'left', version: l.version, reason })
        .catch((e: unknown) => fx.log(`population: the left line failed (${msg(e).slice(0, 160)})`));
    }
    // step 8: its mean score over its runs (the A/A runs averaged), as the cycle writes it
    const ms = meanScore(await fx.missions.benchResults({ strategyVersion: active.version, benchBase: base, split: 'train' }), { version: active.version, benchBase: base, trainIds });
    const a = ms ? poolAggregates(ms, trainIds.length) : null;
    const body: PopulationSetBody = { benchBase: base, version: active.version, inPool: true,
      reason: `the active strategy is always in the pool (${ms ? meanText(ms) : 'no train result on this base yet: benched in the next cycle'})`,
      ...(a ? { ...a, engineerSeconds: Math.max(0, a.engineerSeconds) } : {}) };
    const w = await fx.missions.populationSet(body);
    if (!w.ok) { quietLog(fx, 'active-join', `population: the active v${active.version} could not join the pool (${w.refusal.error})`); return false; }
    await fx.appendHistory({ event: 'population', base, outcome: 'joined', version: active.version, ...scoreFields(body), reason: body.reason })
      .catch((e: unknown) => fx.log(`population: the joined line failed (${msg(e).slice(0, 160)})`));
    fx.log(`population ${base.slice(0, 12)}: the active v${active.version} joined the pool`);
    return true;
  } catch (e) {
    onceADay(fx, 'active-join-failed', `population: whether the active is in the pool could not be read (${msg(e).slice(0, 200)}); tried again at the next tick`);
    return false;
  }
}

// ---- before the proposal: the active's score, the stored values, the draw and the neighbours ----

export type Draw = {
  pop: Population;
  parent: Strategy;
  /** the neighbour texts as the proposer sees them (capped, redacted, scrubbed) */
  neighbours: { version: number; engineerGuidance: string }[];
  /** the history field (S7-R6 ruling 6): versions, weights, seed and chosen only */
  selection: { versions: number[]; weights: number[]; seed: string; chosen: number };
};

/**
 * The population steps before the proposal. `{ ended }` when the cycle ended here (an active with no train result on the base was
 * benched instead of a child, or a stop); else the draw. Throws on a CLI failure (runCycle ends the cycle `error`).
 */
export async function beforeProposal<R>(fx: RunnerEffects, ctx: PopCycleCtx<R>): Promise<{ ended: R } | Draw> {
  const pop = await loadPopulation(fx, ctx.set, { list: ctx.list, active: ctx.active, log: ctx.log });
  const N = pop.trainIds.length;
  // the active is always a member (a failed join at the tick's start is tried again here)
  if (!pop.active.inPool) {
    const j = await joinPool(fx, ctx, pop, pop.active.version, `the active strategy is always in the pool (cycle ${ctx.cycle})`, true);
    if (!j.joined) ctx.log(`the active v${pop.active.version} could not join the pool (${j.why}); it is drawn from anyway`);
    pop.active.inPool = true;
    pop.active.joinedAt ??= fx.now();
  }
  // §5.5: an active never scored on this base (a rollback target) is benched instead of a child; it counts as the day's cycle
  if (pop.active.fitness === null) {
    const v = pop.active.version;
    ctx.state.version = v;
    const g = await ctx.gate(`the train run of the active v${v} (no train result on this base)`);
    if (g) return { ended: g };
    const r = await runBench(fx, { strategy: { version: v, engineerGuidance: ctx.active.engineerGuidance }, split: 'train', purpose: 'cycle', deadline: ctx.deadline });
    if (r.kind !== 'done') {
      // anti-gaming: never the bench's error text in a history reason (it can name a task); the bench's own lines carry it
      const what = r.kind === 'stopped' ? `stopped${ctx.overTime() ? ` (${ctx.deadline.reason})` : ''}` : r.kind === 'error' ? 'failed (see the bench run\'s lines)' : r.kind;
      return { ended: await ctx.end(r.kind === 'error' ? 'error' : 'stopped', `the train run of the active v${v} ${what}; benched again in a later cycle`) };
    }
    const behaviour = await behaviourOf(fx, ctx, v, r);
    pop.scores.set(v, { perTask: r.perTask, behaviour, engineerSeconds: r.engineerSeconds, how: 'its train run' });
    const ms = runScore(pop.trainIds, r);
    pop.means.set(v, ms);
    pop.active.behaviour = behaviour;
    pop.active.fitness = poolAggregates(ms, N).fitness;
    pop.active.engineerSeconds = r.engineerSeconds;
    recomputeNovelty(pop);
    const reason = `benched: the active v${v} had no train result on this base; train ${r.solved}/${r.total}`;
    const w = await fx.missions.populationSet({ benchBase: ctx.set.benchBase, version: v, inPool: true, reason, ...aggregates(pop, v) })
      .catch((e: unknown) => ({ ok: false as const, refusal: { error: msg(e).slice(0, 120) } }));
    if (!w.ok) ctx.log(`the score of v${v} could not be stored in the pool (${w.refusal.error})`);
    ctx.state.scores = { candidate: null, active: { trainSolved: r.solved, trainTotal: r.total, holdoutSolved: null, holdoutTotal: null, engineerSeconds: r.engineerSeconds, runs: 1, mean: r.solved }, regressions: null };
    return { ended: await ctx.end('benched', reason) };
  }
  // a pool over P (a rollback target or a promoted child joined a full pool) shrinks back first, when a member may leave
  const trimmed = await trimPool(fx, ctx, pop, POPULATION.poolMax, 'the pool holds more than ' + POPULATION.poolMax, undefined, true);
  if (!trimmed.ok) ctx.log(`the pool holds ${pop.members.filter((x) => x.inPool).length} members and none may leave yet; the draw is over all of them`);
  await rewriteStored(fx, { base: ctx.set.benchBase, tag: `cycle ${ctx.cycle}`, log: ctx.log }, pop);
  // ---- the draw (§5.4 step 1): weights ∝ (f + λn)², the active at least 10%, the seed is the cycle id ----
  const pool = pop.members.filter((x) => x.inPool);
  const d = drawParent(pool.map((x) => ({ version: x.version, fitness: x.fitness, novelty: pop.novelty.get(x.version) ?? 0, active: x.active })), ctx.cycle);
  const parentM = pop.members.find((x) => x.version === d.chosen)!;
  const parentRow = pop.list.find((s) => s.version === d.chosen)!;
  // ---- the neighbours (§5.4 step 2): the two archive texts nearest the parent's, by text only; scrubbed like the parent's ----
  const near = nearestTexts(parentM, pop.members);
  const scrub = scrubber(ctx.forbidden);
  const shown = (s: CliStrategyRow) => cleanText(capGuidance(s.engineerGuidance, ctx.secrets), ctx.secrets, scrub, true);
  const neighbourTexts = near.map((v) => ({ version: v, engineerGuidance: shown(pop.list.find((s) => s.version === v)!) }));
  const weights = d.weights.map((w) => ({ version: w.version, fitness: w.fitness === null ? null : clamp01(w.fitness), novelty: clamp01(w.novelty), weight: w.weight }));
  try {
    const w = await fx.missions.selectionRecord({ id: ctx.cycle, benchBase: ctx.set.benchBase, cycleId: ctx.cycle, seed: ctx.cycle, weights, chosenVersion: d.chosen, neighbours: near });
    if (!w.ok) ctx.log(`selection-record was refused (${w.refusal.error}); the draw is in runner-history`);
  } catch (e) { ctx.log(`selection-record failed (${ctx.red(msg(e)).slice(0, 160)}); the draw is in runner-history`); }
  ctx.log(`the draw picked v${d.chosen} of ${pool.length} (neighbours ${near.map((v) => `v${v}`).join(', ') || 'none'})`);
  return {
    pop,
    parent: { version: parentRow.version, engineerGuidance: capGuidance(parentRow.engineerGuidance, ctx.secrets), ideaGuidance: capGuidance(parentRow.ideaGuidance, ctx.secrets) },
    neighbours: neighbourTexts,
    selection: { versions: weights.map((w) => w.version), weights: weights.map((w) => w.weight), seed: ctx.cycle, chosen: d.chosen },
  };
}

/** §5.4 step 4: the near-duplicate refusal (text only, against the whole archive): the reason, or null */
export function nearDuplicateReason(engineerGuidance: string, pop: Population): string | null {
  const nd = nearDuplicate(wordSet(engineerGuidance), pop.members);
  return nd ? `a near duplicate of v${nd.version} (text distance ${nd.distance.toFixed(2)} < ${POPULATION.nearDuplicate}): a rewording, not a new approach` : null;
}

/** a run's per-task outcomes for the behaviour descriptor, read back (runBench returns solved/unsolved only); solved/other when unreadable */
async function behaviourOf(fx: RunnerEffects, ctx: PopCycleCtx, v: number, r: { perTask: Map<string, boolean>; run?: string }): Promise<Map<string, TaskOutcome>> {
  try {
    const back = (await fx.missions.benchResults({ strategyVersion: v, benchBase: ctx.set.benchBase, split: 'train' })).find((x) => x.id === r.run && x.benchBase === ctx.set.benchBase);
    if (back?.results) return new Map(back.results.map((x) => [x.taskId, outcomeOf(x)]));
  } catch (e) { ctx.log(`the run of v${v} could not be read back (${ctx.red(msg(e)).slice(0, 160)}); its behaviour is solved/other`); }
  return new Map([...r.perTask].map(([id, ok]) => [id, ok ? 'solved' : 'other']));
}

// ---- after the screen: the child's bench, the decision and the pool ----

/**
 * §5.4 step 5 to §5.6 for the screened child `child` (its text) drawn from `draw.parent`; step 8 (§5.2-§5.5): the sequential rule
 * against the active's mean. Returns runCycle's end. Never re-runs the active's train result; the holdouts only when the train part
 * passed and the 1.5× rule holds.
 */
export async function afterScreen<R>(fx: RunnerEffects, ctx: PopCycleCtx<R>, draw: Draw, child: { version: number; engineerGuidance: string }): Promise<R> {
  const { pop } = draw;
  const N = pop.trainIds.length;
  const base = ctx.set.benchBase;
  // the active's score: its mean over its runs (beforeProposal benched an active without one); its merged behaviour for the regressions count
  const A = pop.means.get(pop.active.version)!;
  const activeScore = pop.scores.get(pop.active.version)!;
  const activeAgg: AggScore = { trainSolved: A.firstSolved, trainTotal: N, holdoutSolved: null, holdoutTotal: null, engineerSeconds: Math.round(A.engineerSeconds),
    runs: A.runs, mean: oneDecimal(A.mean) };
  const runIds: string[] = [];
  /** the child's train runs so far (run 1, then the repeat runs) and its mean over them */
  const childRuns: Map<string, boolean>[] = [];
  let childMean = 0;
  const benchOf = (train: { solved: number }, hold: Extract<BenchOutcome, { kind: 'done' }> | null, seconds: number, scored = true): StrategyBench => ({
    benchBase: base, trainSolved: train.solved, trainTotal: N, holdoutSolved: hold ? hold.solved : null, holdoutTotal: hold ? hold.total : null,
    engineerSeconds: Math.round(seconds), runIds: runIds.slice(0, 8), againstVersion: pop.active.version,
    ...(scored ? { runs: childRuns.length, meanSolved: oneDecimal(childMean), againstMean: oneDecimal(A.mean) } : {}) });
  /** like with like (4b review R-b): the engineer minutes in a reason are the train runs' on both sides (run 1's, the A/A mean's) */
  const trainSeconds = { active: A.engineerSeconds, child: 0 };
  const totals = (c: AggScore) => ` (${c.holdoutSolved !== null && activeAgg.holdoutSolved !== null ? `holdout ${c.holdoutSolved}/${c.holdoutTotal} vs ${activeAgg.holdoutSolved}/${activeAgg.holdoutTotal}, ` : ''}`
    + `engineer ${Math.round(trainSeconds.child / 60)} vs ${Math.round(trainSeconds.active / 60)} min on train)`;

  let g = await ctx.gate('the candidate\'s train run');
  if (g) return g;
  ctx.state.repeatRuns = 0;
  // S7-R16, §5.5: raced against the floor of the active's mean (a mean is a multiple of 1/6: rounded to sixths first, so a float
  // sum such as 2/3 + 2/3 + 2/3 = 1.9999… never floors a whole mean one lower)
  const activeFloor = Math.floor(Math.round(6 * A.mean) / 6);
  const cTrain = await runBench(fx, { strategy: child, split: 'train', purpose: 'cycle', deadline: ctx.deadline, race: { trainTotal: N, activeSolved: activeFloor } });
  if (cTrain.kind === 'raced-out') {
    runIds.push(cTrain.run);
    const reason = `refused: raced out: ${cTrain.solved} of ${N} solved when even the remaining tasks could no longer reach the pool or the promotion (the active's ${meanText(A)})`;
    // no complete run to average: counts only, no runs or means
    ctx.state.scores = { candidate: { trainSolved: cTrain.solved, trainTotal: N, holdoutSolved: null, holdoutTotal: null, engineerSeconds: cTrain.engineerSeconds }, active: activeAgg, regressions: null };
    await ctx.refuse(reason, benchOf(cTrain, null, cTrain.engineerSeconds, false));
    return ctx.end('refused', `${reason}; not admitted to the pool (a raced-out child stays in the archive by its run)`);
  }
  if (cTrain.kind !== 'done') return notDone(ctx, 'the candidate\'s train run', cTrain);
  if (cTrain.run) runIds.push(cTrain.run);
  if (cTrain.total !== N) {
    const reason = `refused: the train totals differ (${cTrain.total} vs ${N}): not the same task set`;
    await ctx.refuse(reason, null);
    return ctx.end('refused', reason);
  }
  childRuns.push(cTrain.perTask);
  childMean = cTrain.solved;
  const candAgg: AggScore = { trainSolved: cTrain.solved, trainTotal: N, holdoutSolved: null, holdoutTotal: null, engineerSeconds: cTrain.engineerSeconds, runs: 1, mean: oneDecimal(childMean) };
  trainSeconds.child = cTrain.engineerSeconds;
  const { losses } = paired(cTrain.perTask, activeScore.perTask);
  ctx.state.scores = { candidate: candAgg, active: activeAgg, regressions: losses };
  // §5.2 step 4: engineer minutes on train, both sides (the child's run 1, the active's A/A mean)
  const minutes = { child: cTrain.engineerSeconds / 60, active: A.engineerSeconds / 60 };
  /** the child's mean score from its runs here (what meanScore reads back from them) */
  const childScore = (): MeanScore => ({ ...runScore(pop.trainIds, cTrain), runs: childRuns.length, repeatRuns: childRuns.length - 1, mean: childMean });
  /** not promoted: the pool's admission rule for a child with a complete train result (its mean) */
  const notPromoted = async (reason: string, bench: StrategyBench) => {
    await ctx.refuse(reason, bench);
    const note = await admitChild(fx, ctx, pop, child, cTrain, childScore());
    return ctx.end('refused', `${reason}${totals(candAgg)}; ${note}`);
  };
  const decideAt = (k: 1 | 2 | 3) => sequentialDecision({ k, childMean, activeMean: A.mean, activeRuns: A.runs });

  // ---- §5.2: the sequential decision after run 1, then the repeat runs on the informative tasks (§5.3) ----
  if (ctx.overTime()) return ctx.end('stopped', `stopped before the train check's decision: ${ctx.deadline.reason}; no decision`);
  let dec = sequentialDecision({ k: 1, childMean: cTrain.solved, activeMean: A.mean, activeRuns: A.runs });
  if (dec.step === 'continue') {
    // the child is not in `pop`: every complete full run on the base is a known record
    const subset = repeatSubsetOf({ trainIds: pop.trainIds, others: pop.fullRuns.map((r) => r.perTask), first: cTrain.perTask });
    if (subset.length === 0) {
      // unreachable (a child 1 task above a constant record breaks a constant): decided on run 1 alone, as after run 3
      ctx.log('the repeat subset is empty; the train check is decided on run 1');
      dec = decideAt(3);
    } else {
      for (const k of [2, 3] as const) {
        if ((g = await ctx.gate('the candidate\'s repeat run'))) return g;
        const r = await runBench(fx, { strategy: child, split: 'train', purpose: 'repeat', tasks: subset, deadline: ctx.deadline,
          onStart: () => { ctx.state.repeatRuns = (ctx.state.repeatRuns ?? 0) + 1; } });
        if (r.kind !== 'done') return notDone(ctx, 'the candidate\'s repeat run', r);
        if (r.run) runIds.push(r.run);
        childRuns.push(r.perTask);
        childMean = meanOf(pop.trainIds, childRuns);
        candAgg.runs = childRuns.length;
        candAgg.mean = oneDecimal(childMean);
        if (ctx.overTime()) return ctx.end('stopped', `stopped before the train check's decision: ${ctx.deadline.reason}; no decision`);
        dec = decideAt(k);
        if (dec.step !== 'continue') break;
      }
    }
  }
  if (dec.step !== 'pass') return notPromoted(dec.reason, benchOf(cTrain, null, cTrain.engineerSeconds));
  // 4b review R-c: the 1.5× engineer-minutes rule (train, both sides) is known now: a child that fails it gets no holdout run
  const slow = minutesRefusal(minutes, dec.reason);
  if (slow !== null) return notPromoted(slow, benchOf(cTrain, null, cTrain.engineerSeconds));

  if ((g = await ctx.gate('the candidate\'s holdout run'))) return g;
  const cHold = await runBench(fx, { strategy: child, split: 'holdout', purpose: 'cycle', deadline: ctx.deadline });
  if (cHold.kind !== 'done') return notDone(ctx, 'the candidate\'s holdout run', cHold);
  if (cHold.run) runIds.push(cHold.run);
  candAgg.holdoutSolved = cHold.solved;
  candAgg.holdoutTotal = cHold.total;
  candAgg.engineerSeconds = Math.round(cTrain.engineerSeconds + cHold.engineerSeconds);
  if ((g = await ctx.gate('the active\'s holdout run'))) return g;
  const aHold = await ctx.activeHoldout();
  if (aHold.kind !== 'done') return notDone(ctx, 'the active\'s holdout run', aHold);
  activeAgg.holdoutSolved = aHold.solved;
  activeAgg.holdoutTotal = aHold.total;
  // R-b: the history scores compare like with like: the child's run 1 + holdout seconds against the active's train + holdout
  activeAgg.engineerSeconds = Math.round(A.engineerSeconds + aHold.engineerSeconds);
  const bench = benchOf(cTrain, cHold, cTrain.engineerSeconds + cHold.engineerSeconds);
  if (ctx.overTime()) return ctx.end('stopped', `stopped before the decision: ${ctx.deadline.reason}; no decision`);
  // §5.2 step 4: the same holdout task set, a holdout not worse, engineer minutes at most 1.5×
  const fc = finalCheck({ child: { holdout: cHold.solved, holdoutTotal: cHold.total, minutes: minutes.child }, active: { holdout: aHold.solved, holdoutTotal: aHold.total, minutes: minutes.active } });
  if (!fc.promote) return notPromoted(judgedReason(dec.reason, fc), bench);
  const decided = judgedReason(dec.reason, fc);
  const reason = `${decided}${totals(candAgg)}`;
  // S4-R30 (I2): the owner's switches read again right before the one autonomous write that changes the agents
  const stopNow = await ctx.ownerStop();
  if (stopNow !== null) return ctx.end('stopped', `not promoted: ${stopNow}; no decision (it would have been ${reason})`);
  let w;
  try {
    w = await fx.missions.strategyDecide({ version: child.version, state: 'active', reason: ctx.red(decided).slice(0, 600), bench });
  } catch (e) {
    return ctx.end('error', `strategy-decide active failed (${msg(e).slice(0, 200)}); the scores were${totals(candAgg)}`);
  }
  if (w.ok) {
    // §5.6: the promoted child joins the pool as the active with its runs and mean; the old active stays (a full pool loses its lowest eligible member)
    const ms = childScore();
    pop.scores.set(child.version, { perTask: cTrain.perTask, behaviour: await behaviourOf(fx, ctx, child.version, cTrain), engineerSeconds: cTrain.engineerSeconds, how: 'its train run' });
    pop.means.set(child.version, ms);
    pop.members.push({ version: child.version, parent: draw.parent.version, text: wordSet(child.engineerGuidance), behaviour: pop.scores.get(child.version)!.behaviour,
      fitness: poolAggregates(ms, N).fitness, engineerSeconds: cTrain.engineerSeconds, inPool: false, joinedAt: null, active: true });
    recomputeNovelty(pop);
    // the old active stays flagged until the join is done: a full pool never evicts it to make room (§5.6: it stays)
    const j = await joinPool(fx, ctx, pop, child.version, `promoted: the new active strategy (${meanText(ms)})`, true)
      .catch((e: unknown) => ({ joined: false, why: msg(e).slice(0, 160) }));
    pop.active.active = false;
    if (!j.joined) ctx.log(`the promoted v${child.version} could not join the pool (${j.why}); it joins at the next tick`);
    return ctx.end('promoted', reason);
  }
  const err = w.refusal.error;
  if (err === 'cooling_off') {
    await ctx.refuse(`cooling-off: a rollback is less than 24 h old; it would have been ${decided}`, bench);
    return ctx.end('skipped', `cooling-off at the decision (a rollback since the cycle began); the candidate is refused; ${reason}`);
  }
  if (err === 'active_changed' || err === 'idea_changed' || err === 'parent_not_active') {
    await ctx.refuse(`refused at the decision (${err}); it would have been ${decided}`, bench);
    return ctx.end('refused', `strategy-decide refused the promotion (${err}); ${reason}`);
  }
  return ctx.end('error', `strategy-decide refused the promotion (${err}); ${reason}`);
}

/**
 * §5.2 step 4 (4b review R-c): the 1.5× engineer-minutes rule on train (the child's or member's first full run vs the active's A/A
 * mean), known before any holdout run: the refusal reason, or null. Shared by afterScreen and the re-judge (rejudge.ts).
 */
export function minutesRefusal(minutes: { child: number; active: number }, trainReason: string): string | null {
  if (minutes.child <= 1.5 * minutes.active) return null;
  const fmt = (m: number) => (Math.round(m * 10) / 10).toString();
  return `refused: engineer ${fmt(minutes.child)} min vs the active's ${fmt(minutes.active)} min on train (at most 1.5×); no holdout run; ${trainReason}`;
}

/**
 * the decision's reason once the holdouts are in (§5.2 step 4): `promoted: <the pass reason without "train passed: ">; <finalCheck's>`,
 * or `<finalCheck's refusal>; <the pass reason>`. Shared by afterScreen and the re-judge (rejudge.ts). Counts and means only.
 */
export function judgedReason(trainReason: string, fc: { promote: boolean; reason: string }): string {
  return fc.promote ? `promoted: ${trainReason.replace(/^train passed: /, '')}; ${fc.reason}` : `${fc.reason}; ${trainReason}`;
}

/**
 * a bench run that did not end done: the cycle ends with its kind, no decision (the candidate stays a candidate; the next cycle
 * refuses it). Anti-gaming: never the bench's error text (it starts with the task id); the bench's own lines carry it
 */
function notDone<R>(ctx: PopCycleCtx<R>, who: string, r: Exclude<BenchOutcome, { kind: 'done' }>): Promise<R> {
  const what = r.kind === 'stopped' ? `stopped${ctx.overTime() ? ` (${ctx.deadline.reason})` : ''}` : r.kind === 'raced-out' ? 'was raced out' : 'failed (see the bench run\'s lines)';
  return ctx.end(r.kind === 'error' ? 'error' : 'stopped', `${who} ${what}; no decision`);
}

/** §5.5 (S7-R18): a child that was not promoted joins the pool when admit() says so (step 8: its mean against the active's) and the pool has room (or a member may leave) */
async function admitChild(fx: RunnerEffects, ctx: PopCycleCtx, pop: Population, child: { version: number; engineerGuidance: string },
  run: Extract<BenchOutcome, { kind: 'done' }>, ms: MeanScore): Promise<string> {
  try {
    const N = pop.trainIds.length;
    const behaviour = await behaviourOf(fx, ctx, child.version, run);
    pop.scores.set(child.version, { perTask: run.perTask, behaviour, engineerSeconds: run.engineerSeconds, how: 'its train run' });
    pop.means.set(child.version, ms);
    pop.members.push({ version: child.version, parent: null, text: wordSet(child.engineerGuidance), behaviour, fitness: poolAggregates(ms, N).fitness, engineerSeconds: run.engineerSeconds,
      inPool: false, joinedAt: null, active: false });
    recomputeNovelty(pop);
    const A = pop.means.get(pop.active.version);
    const a = admit({ childFitness: ms.mean / N, childNovelty: pop.novelty.get(child.version) ?? 0, activeFitness: A ? A.mean / N : pop.active.fitness ?? 0, trainTotal: N,
      poolNovelties: pop.members.filter((x) => x.inPool).map((x) => pop.novelty.get(x.version) ?? 0) });
    if (!a.admit) return a.reason;
    const j = await joinPool(fx, ctx, pop, child.version, a.reason, false);
    if (!j.joined) return `not admitted: ${j.why} (it stays in the archive)`;
    return `${a.reason}${j.left !== undefined ? `; v${j.left} left the pool` : ''}`;
  } catch (e) {
    ctx.log(`the pool admission of v${child.version} failed (${ctx.red(msg(e)).slice(0, 160)})`);
    return 'the pool admission could not be completed';
  }
}
