# Task 5 report: the fair score and the sequential cycle

Status: DONE_WITH_CONCERNS (the concerns are the step 7 test edits outside the brief's list and a few small calls of mine,
listed below; the code is complete and green)

Commit: 390461d4 `evolve(8): the fair score and the sequential cycle (repeat runs on the informative tasks)`

## What I implemented

- `popcycle.ts`
  - `Population` gains `means: Map<number, MeanScore>` (`meanScore` over each listed version's `benchResults` on the base) and
    `fullRuns: { run, perTask }[]` (every complete full-purpose train run of every listed version; a candidate without a row is
    skipped, as before). `Member.fitness` = `poolAggregates(ms, N).fitness` (mean / N), `engineerSeconds` = the mean score's.
    The behaviour stays `trainScoreOf`'s (S8-R14: the active's merged A/A behaviour); `scores` stays for the behaviour and the
    `regressions` count (`paired`).
  - `aggregates` = `poolAggregates` + novelty. `solvedOf` had no reader left after the rewrite, so I removed it.
  - `export async function rewriteStored(fx, { base, tag, log }, pop)`: it also compares `runs` and `meanSolved`, with reason
    `recomputed at <tag>`. The cycle passes `tag: 'cycle <id>'`, so the reason is unchanged.
  - `activeJoinsPool`: the row comes from `poolAggregates(meanScore(...))`. Reason:
    `the active strategy is always in the pool (mean X over n runs)`.
  - The benched-active branch puts `runScore(run)` into `means`.
  - `afterScreen` follows brief steps 1 to 6:
    - Run 1 is raced against `floor(A.mean)`. The raced-out reason names the active's mean.
    - `sequentialDecision` k=1.
    - `repeatSubsetOf` with `others = pop.fullRuns`. On an empty subset it decides with `k: 3` on run 1: no run, and
      `runs` stays 1.
    - The repeat runs use `purpose: 'repeat'`, `tasks: subset` and `deadline: ctx.deadline`. Each has a `ctx.gate` before it
      and an over-time check before its decision. `onStart` counts into `ctx.state.repeatRuns`.
    - A repeat run that is not done goes to `notDone`, with no decision.
    - On a pass: the 1.5× rule, then both holdouts, then `finalCheck`.
    - Promote reason: `promoted: <pass reason without "train passed: ">; <finalCheck reason>`. Refusal:
      `<finalCheck reason>; <pass reason>`. The 1.5× refusal before the holdout also ends with `; <pass reason>`.
    - Decide bench: `runs`, `meanSolved`, `againstMean` (one decimal), `trainSolved` = run 1's count, `againstVersion`,
      `runIds` ≤ 8. A raced-out bench gets no `runs` or means, because there is no complete run to average.
    - End-line scores carry `runs`/`mean` on both sides. The active's `trainSolved` is `A.firstSolved`, a count, not the mean.
    - Admission: `childFitness = childMean / N`, `activeFitness = A.mean / N`. The child's row comes from `poolAggregates` of
      its in-memory `MeanScore`. A test pins this to `meanScore` read back from its runs.
    - A promoted child joins as the active with its runs and mean.
  - `PopCycleCtx.state.repeatRuns`.
- `oneoff.ts`:
  - `join`/`joinActive` write `poolAggregates` of the version's `meanScore`. A fresh seed run that cannot be read back falls back
    to `runScore`.
  - `completeRuns` keeps full-set purposes only, so a repeat run that covers every task never stands in for a full run.
  - New helpers `runScore` and `meanText`. `Score.how` texts are unchanged, because a test pins "its two A/A runs merged".
- `selfimprove.ts`:
  - `JUDGE_SKIP_REASON` (verbatim).
  - `populationTick(..., sequential)`; the caller passes `config.sequential === true`.
  - Without the judge it fails closed first, before any file read or CLI call. `taskSetSkip` is generalised to
    `failClosed(reason)`: one `skipped` line per reason per UTC day.
  - `cycleBudget` replaces `budgetCheck` (70-minute reserve).
  - `repeatRuns` goes on the end line from `popState`.
- `population.ts`: `promoteCheck` and its private `whole` helper are removed; `paired` stays. `population.test.ts`: the three
  `promoteCheck` tests and their `side`/`act` helpers are removed.

## Tests (TDD)

New step 8 tests in `selfimprove.test.ts` (fixture `seqFake`: the active v2's A/A runs `{t201,t202}`/`{t201,t203}`, only v2 in the
pool, its holdout cached):
- active fitness 2/6, every pool row rewritten with runs and mean
- refused after run 1 under +1
- +2 then a repeat run on exactly `[t202,t203,t204]` passes
- a third run decides (pass at 3.67; refused at 3.0)
- refused after run 2 under +1 (joins by mean)
- at most 2 repeat runs (`repeatRuns` 0, 1, 2, 2, 1)
- a stopped repeat run: `claimable` flips inside `solveRun` while the repeat run judges t202. The run has started (state
  `stopped`, 1 result), the cycle ends `stopped` with no decision, and the next day's cycle refuses v4 as a leftover.
- anti-gaming: history lines, decide and population-set JSON, and the decisions rendered into `proposerPrompt` with an **empty
  forbidden set**, so the scrub cannot hide a leak. A negative control checks that a planted id trips the checker, prompt path
  included.
- the weekly reserve (171 → `budget`, 170 runs)
- population without sequential fails closed

**Mutation check of the anti-gaming test:** I appended the subset to a decision reason. The test failed
(`t202 in {...promoted: mean 4.0 ... [t202,t203,t204]...}`). I restored the file and it passes again.

- RED: `node --test evolve/runner/selfimprove.test.ts` before any implementation change gave pass 63, fail 15: all 10 new step 8
  tests and the 5 edited step 7 tests. Every failure was expected: the step 7 code refuses by the paired margin
  (`refused: 0 wins and 2 losses against the active (a net of 2 needed)` on the step 8 fixture), runs no `repeat` run, has no
  reserve, no `runs`/`meanSolved` and no `JUDGE_SKIP_REASON`. The anti-gaming test failed only on its "a promotion and a refusal
  were seen" assertion, because step 7 never promotes there.
- GREEN: `node --test evolve/runner/*.test.ts` gives tests 679, pass 679, fail 0. That is 672 + 10 new − 3 removed
  `promoteCheck` tests.
- `cd server && npx tsc --noEmit -p .`: clean. `--listFiles` confirms it covers `popcycle.ts`, `oneoff.ts`, `selfimprove.ts` and
  `population.ts`.

## Step 7 tests changed (each named in the commit body)

1. `step 7: one-off: A/A twice, ...`: pinned the merged fitness. The active now joins at 0.75 (mean 1.5 of 2); the test also
   asserts runs and mean.
2. `step 7: the weekly budget skips the cycle as budget ...`: pinned the 240 without reserve. Now 171 min and the reserve reason.
3. `step 7: the stored fitness and novelty ... recomputed ...`: also asserts runs and mean. The fake `populationSet` now stores
   `runs`/`meanSolved` (fixture), otherwise every cycle would rewrite them.
4. `step 7: promotion uses wins − losses ≥ margin ...` becomes `step 7 → step 8 (S8-R3): promotion by the sequential rule ...`.
   M 4 still promotes, so the margin no longer decides.
5. **Not in the brief's list:** `step 7 (4b review R-c): a child over 1.5× ...`. It pinned the paired single-run train check; a
   repeat run now precedes the 1.5× rule. The expectation changes from `['train']` to `[train cycle, train repeat]`; there is
   still no holdout run, and the reason prefix is unchanged.
6. **Not in the brief's list:** `step 7: self-improve --now under the day cap ...`. Its config override gains
   `sequential: true`; without it the tick correctly fails closed. The `nowOf` helper got the same one-word change. It serves
   `step 7 (final review F1): self-improve --now exits 1 ...` (named in the brief) and F4's `--now` check.
- Fixture only: `popCfg` gains `sequential: true` (per the brief). `prow`/`MEMBER` carry the four new `PopulationMember` fields as
  null.
- R-b (`a reason compares train minutes…`), named in the brief, needed **no edit**. The child's engineer seconds on the bench and
  in the end-line scores stay run 1 + holdout; the repeat runs are excluded, like with like against the active's A/A mean +
  holdout. The brief is silent on this, so it is my call. The repeat minutes still show in the bench runs, `runIds` and the
  weekly usage.

## Self-review notes and concerns

- **Race floor:** `Math.floor(Math.round(6 * A.mean) / 6)` instead of a bare `Math.floor(A.mean)`. A promoted child's mean over
  3 runs is a float sum of thirds; `1/3 × 6` sums to 1.9999999999999998 in Node. The value is the same as the brief's whenever
  the float is exact.
- **End-line reason:** the end line keeps a `(holdout a/b vs c/d, engineer X vs Y min on train)` suffix, as step 7 did. The old
  `train x/N vs y/N` part is dropped, because the decision reason already carries both means. The strategy-decide reason is the
  brief's template, without the suffix.
- **Empty-subset guard:** the k=3 reason would say "over 3 runs" while `runs` is 1. The case is unreachable, as the brief notes.
- **`joined` lines:** they now also carry `runs`/`mean` (one decimal) next to `solved`/`total`: counts and means only.
- **`completeRuns`:** now also requires a full-set purpose. This changes no step 7 behaviour (step 7 has only full purposes), but
  it is a change to a shared helper.
- **Not done (outside the brief):** a stopped repeat run does not count toward S7-R12's "2 stopped cycle runs today wait for
  tomorrow" (`stoppedToday(h, 'cycle')`). Each such cycle still uses the day's slot.
- **Other work in the tree:** the uncommitted `web/` files are another task's, not mine. They are not staged or committed.

## Files

`evolve/runner/popcycle.ts`, `evolve/runner/oneoff.ts`, `evolve/runner/selfimprove.ts`, `evolve/runner/population.ts`,
`evolve/runner/population.test.ts`, `evolve/runner/selfimprove.test.ts`

## Final checks (after the commit)

- **Repeat minutes count toward the week:** the server's `benchUsage` (`server/src/evolve-loop/store.ts:541`) counts
  `cycle`, `manual`, `repeat` and `rejudge` runs in any state in `weekSeconds`. A stopped or done repeat run is therefore in
  the week and in the 70-minute reserve. This matches Task 3; there is no contradiction.
- **No other readers of the changed reason text:** grep for `min on train` and `a net of` in `evolve/`, `web/src`,
  `web/scripts` and `server/src` finds nothing outside my files.
- **Two paths no test covers:**
  - The race against the floor of the mean when the mean is not whole. The step 7 raced-out fixture has a whole mean, and the
    step 8 fixture's bar is 0.
  - `activeJoinsPool` with a scored active. Every pre-join fixture's active has no runs on the base.
- **Re-run on the committed tree (HEAD 390461d4, six files):** `node --test evolve/runner/*.test.ts` gives 679/679;
  `npx tsc --noEmit -p .` in `server/` is clean. `git status` shows none of my files left unstaged.
