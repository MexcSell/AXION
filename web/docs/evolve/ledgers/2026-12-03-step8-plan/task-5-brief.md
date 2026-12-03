### Task 5: the fair score and the sequential cycle (wave 3: after T2, T4)

**Files:**
- Modify: `evolve/runner/popcycle.ts`, `evolve/runner/selfimprove.ts`, `evolve/runner/oneoff.ts`, `evolve/runner/population.ts`
  (remove `promoteCheck`), `evolve/runner/population.test.ts` (its `promoteCheck` tests go), `evolve/runner/selfimprove.test.ts`

**Interfaces:**
- Consumes: T2 (`meanScore`, `meanOf`, `repeatSubsetOf`, `sequentialDecision`, `finalCheck`, `poolAggregates`, `oneDecimal`,
  `cycleBudget`, `MeanScore`), T4 (`tasks` option, purpose `repeat`, the new fields).
- Produces:
  - `Population` gains `means: Map<number, MeanScore>` and `fullRuns: { run: string; perTask: Map<string, boolean> }[]` (every
    complete full train run of every listed version on the base, in memory only; callers pass `others` without the child's or
    member's own first run, by id). `loadPopulation` sets `Member.fitness = mean / N` from `meanScore`; the
    behaviour descriptor stays `trainScoreOf`'s (S8-R14: the active's merged A/A behaviour). Every count reader moves to the
    mean: `solvedOf` (→ the mean), `aggregates` (→ `poolAggregates` plus novelty), `rewriteStored`, `activeJoinsPool`,
    `afterScreen`, `admitChild`, and `oneoff.ts`'s `join`/`joinActive` (the one-off on a future base writes the same aggregates).
  - `export async function rewriteStored(fx: RunnerEffects, o: { base: string; tag: string; log: (m: string) => void }, pop: Population): Promise<void>`
    (now exported; also compares `runs` and `meanSolved`; reason `recomputed at <tag>`).
  - `selfimprove.ts`: `JUDGE_SKIP_REASON = 'the live image has no sequential judge (config sequential: true is missing)'`;
    `populationTick(fx, st, perDay, h, now, sequential: boolean)` (the caller passes `config.sequential === true`) fails closed on it like `taskSetSkip` (one `skipped` line a UTC day); the cycle's budget is `cycleBudget`
    (recorded `budget`, the day's cycle, as today).
  - The cycle after the screen (`afterScreen`, design §5.2–5.5; all in one tick, all under `ctx.gate` and the 3 h deadline):
    1. `A` = the active's `MeanScore`. Run 1: `runBench` train, purpose `cycle`, `race: { trainTotal: N, activeSolved: Math.floor(A.mean) }`.
       Raced out: refused, not admitted (as today; the reason names the active's mean, not a solved count).
    2. `sequentialDecision({ k: 1, childMean: run1.solved, activeMean: A.mean, activeRuns: A.runs })`. Refuse → `notPromoted`.
    3. Continue: `subset = repeatSubsetOf({ trainIds, others: pop.fullRuns.map((r) => r.perTask), first: run1.perTask })` (the child is not in `pop` yet). An empty subset is unreachable
       here (a child 1 task above a constant record must break a constant) and is guarded: decide with `k: 3` on run 1, no run.
       Else run 2: `runBench` train, purpose `repeat`, `tasks: subset`; not `done` → `notDone` (no decision). `childMean = meanOf(trainIds, [run1, run2])`,
       decide `k: 2`; continue → run 3 on the same subset, decide `k: 3`.
    4. Pass → the 1.5× rule on train minutes (child: run 1's; active: `A.engineerSeconds`) before any holdout (as today) → the
       child's holdout and the active's (cache, else a `cycle` run) → `finalCheck`. Promote reason:
       `promoted: <the pass reason without "train passed: ">; <finalCheck reason>`; a refusal: `<finalCheck reason>; <the pass reason>`.
    5. `strategy-decide` bench: `trainSolved = run1.solved`, `runs: k`, `meanSolved: oneDecimal(childMean)`, `againstMean: oneDecimal(A.mean)`,
       `againstVersion`, `runIds` (≤ 8). The end line's `scores` carry `runs`/`mean` on both sides; `repeatRuns` reaches it through
       `PopCycleCtx.state.repeatRuns` (new) and `runCycle`'s `end`.
    6. Not promoted → `admit` with `childFitness = childMean / N`, `activeFitness = A.mean / N`; the child's pool row via
       `poolAggregates`. Promoted → joins as the active with its runs and mean.
  - `promoteCheck` is removed from `population.ts` (no caller left); `paired` stays (the `regressions` count).

- [ ] **Step 1: failing tests** in `selfimprove.test.ts` (the `fake()`/`popRun` fixture, `POP_TASKS` t201..t206 train, t207 holdout;
  the active v2's A/A runs solve `{t201,t202}` and `{t201,t203}`: mean 2.0 over 2; no other runs on the base; `popCfg` gains
  `sequential: true`):
  - `step 8: the active's fitness is its A/A mean (2/6, not the merged 3/6) and every pool row is rewritten with runs and mean`.
  - `step 8: refused after run 1 under +1, no repeat run`: run 1 `{t201}` → one bench run; reason starts
    `refused: mean 1.0 over 1 run vs the active's 2.0 over 2 (+1 needed to continue)`.
  - `step 8: run 1 at +2 then a repeat run on the subset passes at +2`: run 1 `{t201..t204}` (d 2) → run 2 purpose `repeat` over
    exactly `[t202, t203, t204]` (varying t202/t203, broken t204), solving all three → mean 4.0, d 2 → holdout → promoted; the
    decide bench has `runs 2, meanSolved 4, againstMean 2, trainSolved 4, againstVersion 2`.
  - `step 8: a third run decides`: run 2 solves `{t202, t204}` → mean 3.5, continue; run 3 solves all → mean 3.67 ≥ 2 + 4/3 → pass;
    run 3 solving only `{t202}` instead → mean 3.0 → `refused: mean 3.0 over 3 runs vs the active's 2.0 over 2 (+1.33 needed to pass)`.
  - `step 8: refused after run 2 under +1`: run 2 solves nothing → `refused: mean 2.5 over 2 runs vs the active's 2.0 over 2 (+2 needed to pass, +1 to continue)`;
    admission compares means (the child joins: at most 2 behind).
  - `step 8: no cycle runs more than 2 repeat runs` (the end line's `repeatRuns` ≤ 2 in every case above).
  - `step 8: a stopped repeat run ends the cycle stopped, no decision; the next cycle refuses the leftover` (Review Focus: a
    mission claimable before the repeat run's second task).
  - `step 8: no task id, per-task result or repeat subset in any reason`: across the cases above, every `self-improve`/`population`
    line, `strategyDecide` and `populationSet` reason, and `decisionsOf(list)` rendered into `proposerPrompt`, matches none of
    `POP_FORBIDDEN`.
  - `step 8: the weekly reserve`: week 171 min → `budget` with the reserve reason; 170 min → the cycle runs.
  - `step 8: population true without sequential fails closed` (one `skipped` line with `JUDGE_SKIP_REASON` a day; no bench, no CLI write).
  - Step 7 tests this changes (edit to the step 8 numbers; name each in the commit body): `promotion uses wins − losses ≥ margin…`
    (becomes the sequential promotion), `the stored fitness and novelty … recomputed`, `the weekly budget skips the cycle as budget`
    (week + 70), `self-improve --now exits 1 when nothing ran` (its budget fixture), `a reason compares train minutes…`, and any
    other that fails only because it pins the paired margin, the merged fitness or the 240 without reserve. No other test changes.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `node --test evolve/runner/*.test.ts`; `npx tsc --noEmit -p .` in `server/`.
- [ ] **Step 5: commit** `evolve(8): the fair score and the sequential cycle (repeat runs on the informative tasks)`.

