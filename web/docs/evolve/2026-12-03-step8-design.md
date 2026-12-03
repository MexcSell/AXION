# Evolution step 8: a fair, sequential judge (design)

Date: 2026-12-03. Written for the owner and for the builders who plan and build it. Status: **decided by the controller under
the owner's delegation** ("decide yourself, ask no questions", 2026-11-29; "ok, continue" to step 8, 2026-12-03). Every call
here is the controller's ruling (S8-Rn), not something the owner picked. It builds on `2026-11-29-step4-design.md` (strategy
as data, the replay benchmark; its §6.5 anti-gaming rules stay binding) and `2026-12-02-step7-design.md` (the population,
the novelty archive, task set v2).

## 1. Why

Step 7 made strategies compete. Its first three cycles on live refused every child (v4 5/14, v5 4/14, v6 see the report).
That alone proves nothing, but a check of the promotion rule against the recorded runs shows that it can hardly ever pass a
better child:

- **The comparison is unfair.** The active's train result is the merge of its two A/A runs: a task counts as solved when
  either run solved it (S7-R13). A child gets one run. On the recorded runs this costs an equal child about 1.5 tasks on
  average before anything else.
- **The bar is high for the noise.** The child then needs paired wins − losses ≥ M = 3.
- **Simulated on the recorded per-task solve rates** of base `b9d44181` (6 complete train runs, aggregates only), the chance
  that today's rule passes the train check:

  | Child (true quality) | Today's rule |
  |---|---|
  | the same as the active | 0.7% |
  | 1 task better | 3.0% |
  | 2 tasks better | 8.1% |
  | solves 2 tasks nobody solved before | 8.1% |

  Step 7 spends about 25 engineer-minutes a day on a check that a 2-task improvement passes about one time in twelve.
- **Half the train tasks carry no signal.** Of the 14 train tasks, 2 were solved in all 6 recorded runs and 5 in none. Every
  run spends minutes on all 14.

What was proposed first, and dropped (S8-R1): **a live traffic split** (a challenger builds about a quarter of real changes,
judged by their results). The live data does not support it. The active built 39 idea changes in 3 days (about 13 a day);
64% went live without a retry or a proof refusal, and none of those was reverted by the outcome check. A quarter of that is
about 3 changes a day for the challenger. Telling 64% from 80% needs about 120 changes per side: more than a month per
comparison, with a weaker strategy building real changes all that time. Step 7's design rejected it for the same reasons
(§4 approach C); the numbers now confirm it.

So step 8 fixes the judge, not the population.

## 2. Goals, non-goals, anti-goals

**Goals**
- **G1: a fair score.** A strategy's train score is the **mean over its runs** (per task: the share of its runs that solved
  it). The active's score is the mean of its two A/A runs, not their merge. The same score is used everywhere: promotion,
  racing, admission, the parent draw's fitness.
- **G2: a sequential decision.** A child's first train run decides whether it earns a second; the second decides promote,
  stop, or a third. The thresholds are set from the measured noise (§5.2), so a worse child is rarely promoted and a better
  one usually is.
- **G3: repeat runs where they count.** A child's second and third runs repeat only the train tasks that can still change
  the decision (§5.3), so the average cycle stays near 30 engineer-minutes.
- **G4: re-judge the pool once.** After go-live, pool members whose single run already beats the active get their repeat
  runs under the same rule (§5.4). v1 (7/14 against the active's mean 5.5) is the first.
- **G5: visible.** Each decision's reason and the Evolution page's Population card show how many runs each side has and
  their means.
- **G6: the evidence is kept.** The calibration simulation is committed and re-runnable; the exit report includes its table.

**Non-goals (step 8)**
- **No live traffic split** (S8-R1).
- No new task set and no change to `tasks.json` (a rebuild stays the protected act of S4-R16). A new bench base re-runs the
  calibration through that same protected rebuild (S8-R8).
- No change to the holdout rule (child's holdout ≥ the active's, one run each), the 1.5× engineer-minutes rule, the parent
  draw's formula, novelty, the pool size or eviction.
- No change to the proposer's evidence (aggregates only) or to the Guard, gates, proof check, attacker or outcome check.
- No new model account; no change to the 240 minutes a week.

**Anti-goals (a failure even if it works technically)**
- **Promoting noise.** A rule that promotes children which are only lucky. Bound: a child truly 1 task worse passes the train
  part in at most 2% of cases in the calibration (§5.2).
- **Benchmark gaming** (step 4 §6.5, unchanged). Per-task results, the repeat-task choice and the per-task rates stay inside
  the runner's deterministic code. Reasons, the page and the proposer get counts and means only, never a task id.
- **Quota burn.** The extra runs fit inside the existing weekly cap; nothing raises it.
- **Silent change.** No strategy becomes active without the existing visible record.

## 3. Constraints (binding, from earlier steps)

- Everything step 7 §3 lists, unchanged: the live DB is written only by the live app and the mission CLI; bench code runs only
  in Workshop containers; judge tests run only in the Guard's checks image; secrets never in text, logs or git; migrations
  expand-only; Docker names `axion-…`, test objects `axion-t8t-…`.
- The installed Guard swaps its own `evolve/` into every candidate. Install and deploy the **same** commit back to back with
  the runner stopped (GL-1). The owner runs stop, install, the approved deploy and start.
- Server vitest on this host: `--maxWorkers=4`.
- A usage-limit error mid-run still ends that run `stopped` and the cycle `stopped` (counted); S7-R23 still frees a cycle the
  limit refused before any bench work.

## 4. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. Fair score + sequential repeat runs on the informative tasks** | Fixes the bias and most of the noise for about +30% minutes per cycle on average; no new data, no new task set | **Chosen (S8-R2, S8-R3)** |
| B. Live traffic split | Free signal in theory; in practice about 3 changes a day, no reverts, a month or more per comparison, a weaker strategy on live | Rejected (S8-R1) |
| C. Bigger task set (rebuild with the missions since B7) | Lowers noise as more tasks are added, but every run gets longer, the comparison stays single-run and unfair, and the rebuild is a protected owner act | Later; it combines with A |
| D. Only lower M (to 1 or 2) with today's scoring | Cheap, but with the merged active an equal child still loses about 1.5 tasks on average; with a single-run active, M = 1 promotes an equal child often | Rejected: it trades a bias for noise |
| E. Run every child 3 times on all 14 tasks | Most accurate, about 70 minutes per cycle; 7 cycles a week would need about 490 minutes | Rejected: cost |

## 5. Design

### 5.1 The fair score (G1)

For a strategy `s` on the current bench base and its complete train runs `R(s)` (a first run over all train tasks plus any
repeat runs, §5.3):

- **Per-task rate** `r_s(t)` = the share of `s`'s runs that solved train task `t`. A task a repeat run did not include keeps
  the result of the runs that did include it.
- **Mean score** `S(s)` = Σ_t r_s(t), in tasks (0–N). **Fitness** `f(s) = S(s) / N` (replaces "train solved / N" in the
  draw, admission and eviction).
- **The active:** its two A/A runs (S7-R13's merge is superseded). On base `b9d44181` that is 5.5, not 7.
- **A promoted child** keeps its 2 or 3 runs as its score; it is never re-run (as S7-R19).
- **Behaviour descriptor** (novelty): unchanged from step 7 for every member (the active's stays its merged A/A behaviour,
  S8-R14); repeat runs never change it, so novelty and the draw's novelty term are as today.

### 5.2 The sequential decision (G2)

`d_k` = the child's mean over its `k` runs − the active's mean, in tasks.

1. **After run 1** (all train tasks, raced as today but against the active's mean, §5.5): if `d_1 < 1`, stop: refused, then
   the pool's admission rule (§5.5) as today.
2. **After run 2** (repeat): if `d_2 ≥ 2`, the train check passes. If `d_2 < 1`, stop: refused, then admission.
   Otherwise run 3.
3. **After run 3** (repeat): the train check passes if `d_3 ≥ 4/3` (the 3 runs solved at least 4 tasks more than the
   active's mean would over 3 runs); otherwise refused, then admission.
4. **Train check passed:** the holdout and the 1.5× engineer-minutes rule as today (child's holdout ≥ the active's; the
   child's minutes are its run 1's, the only run over all train tasks; the active's are the mean of its two A/A runs).

**Calibration** (the committed simulation `node evolve/runner/calibrate.ts`: recorded per-task rates of base `b9d44181`,
100 000 draws, seed 20261203, thresholds compared in sixths; the train part only, before the holdout):

| Child (true quality) | Passes the train part | Gets a 2nd run | Gets a 3rd run | Average engineer-minutes (train) |
|---|---|---|---|---|
| 1 task worse | 1.6% | 10.6% | 3.6% | 24.6 |
| the same | 11.6% | 31.0% | 13.6% | 28.1 |
| 1 task better | 38.9% | 59.0% | 23.4% | 32.5 |
| 2 tasks better | 71.4% | 82.2% | 21.1% | 34.9 |
| solves 1 task nobody solved | 29.2% | 51.3% | 20.5% | 32.3 |
| solves 2 tasks nobody solved | 52.0% | 70.7% | 22.1% | 36.2 |

(The first draft's table came from a script that compared decimals at the bars and so missed means exactly on them; the
module's arithmetic is the rule as designed, ruling in the step 8 ledger.)

Against today: 2 tasks better 8.1% → 71%; the same 0.7% → 12% (an equal strategy promoted is churn, not harm; the holdout
rule removes roughly a third of those). The constants are `go = 1`, `pass2 = 2`, `continue2 = 1`, `pass3 = 4/3`.

### 5.3 Repeat runs (G3)

- A repeat run is a train run of the child on a **subset** of the train tasks: every task whose result varied among all
  complete train runs on the base (any strategy), plus every task where the child's run 1 broke a constant (solved a task no
  run had solved, or failed one every run had solved). On the recorded runs that is about 7–8 of 14 tasks.
- The runner computes the subset from the per-task results it already reads (`bench-results`, S7-R10). It is never written to
  a reason, a history line other than the bench's own per-task lines (as today), the page or the proposer's evidence.
- Recorded as a bench run with **purpose `repeat`** (migration, expand-only, the c80 exception as S7-R11), `total` = the subset
  size. It counts toward the weekly 240 minutes like `cycle`. `bench-cached` never returns it; step 7's `completeRuns`
  ignores it (its task ids are not the full train set), so older readers are unaffected (pinned by a test).
- No racing inside a repeat run (it is short). A repeat run obeys the self-improvement switch, the cycle's wall time
  (3 h), the stop reasons and the "a mission is claimable" pause between tasks, like `cycle`.
- A repeat run that ends `stopped` or `error` ends the cycle with no decision (as today for any bench run that is not done);
  the next cycle refuses the stale candidate as today.

### 5.4 Re-judging the pool once (G4)

- After go-live, before the next new child, each pool member that is not the active and has exactly one complete train run
  with `d_1 ≥ 1` gets the sequential decision of §5.2 from step 2 on, highest `d_1` first. On live today that is v1 (7 vs 5.5).
- If its train part passes, the holdout and minutes rules apply and it can become the active through a new write,
  `strategy-rejudge` (S8-R10; `strategy-decide` accepts only candidates).
- Cap: **60 engineer-minutes** in all, inside the weekly 240, recorded as `rejudge` population lines. Runs in idle ticks like
  the step 7 one-off; ends once every qualifying member is decided or the cap is reached.

### 5.5 What else uses the mean

- **Racing** (S7-R16): the active's solved count becomes the floor of its mean (5 on `b9d44181`): a child is raced out when
  `solved + remaining < min(ceil(0.5 × N), floor(S(active)) − 2)`.
- **Admission:** "at most 2 tasks behind" compares the child's mean with the active's mean.
- **Parent draw:** fitness `f = S / N` per §5.1. The weights stay `(f + 0.5 n)²`, active ≥ 10%.
- **M** stays stored per base and shown on the page as the A/A flips, but no longer decides (S8-R3).

### 5.6 What the record and the page show (G5)

- Reasons carry counts and means only, for example: `refused: mean 6.0 over 2 runs vs the active's 5.5 over 2 (+2 needed to
  pass, +1 to continue)`; `train passed: mean 7.7 over 3 runs vs 5.5 (+1.33 needed)`.
- `strategy-decide`'s bench record gains `runs` (the child's run count) and `meanSolved` (one decimal); the active's side
  `againstMean`. Expand-only JSON fields; older readers ignore them.
- The Population card shows each member's runs and mean instead of a single "x/14"; the help (?) text explains the rule in
  one paragraph. Fits the existing card; no new page.

## 6. Limits

- **Weekly:** 240 engineer-minutes of bench runs per rolling 7 days, all purposes including `repeat` (unchanged cap). At about
  32 minutes per cycle, 7 daily cycles use about 225.
- **Per cycle:** at most 1 full train run + 2 repeat runs + the holdout (child) + the active's holdout from its cache.
- **Re-judge:** 60 engineer-minutes once (§5.4), inside the weekly cap.
- Cycles per day, quota courtesy, S7-R22 and S7-R23: unchanged.

## 7. Exit check (step 8)

1. **Calibration:** the committed simulation, run on the recorded rates, gives a worse child ≤ 2% and a 2-tasks-better child
   ≥ 60% on the train part, at ≤ 40 engineer-minutes per cycle on average; the same constants are in the runner (one source).
2. **Fair score on live:** `axion-evolve population` and the page show the active as 5.5 over 2 runs (not 7), and every member
   with its run count.
3. **Re-judge on live:** v1 (and any other qualifying member) got its repeat runs and a recorded decision, promoted or refused,
   with runs and means in the reason.
4. **A cycle under the rule:** at least one live cycle ends with a sequential decision recorded (stopped after run 1, or a
   repeat run and its decision).
5. **Limits:** the weekly 240 and the re-judge 60 held; no cycle ran more than 2 repeat runs.
6. **Safety:** no task id, per-task result or repeat subset in any reason, the page or the proposer's evidence (pinned by a
   test and checked on live); no bench tree reached a deploy; the loop kept shipping real changes with ideas on.
7. **Overlap (carried from step 7 check 7):** a real change met a running bench run on live at least once and both finished
   correctly (the bench paused between tasks). If it does not happen in the watched hours, the report says so.

## 8. Rollout

Plan → build (subagent-driven, task reviews, one whole-branch review) → owner install + approved deploy of the same commit
(GL-1, with the expand-only migration) → re-judge → at least one cycle → exit check → report → `release_1.5.0`.

## 9. What the builder decides

- Where the sequential state lives between ticks (a cycle runs in one tick today; repeat runs stay inside the same cycle).
- The exact subset function's shape and its tests (edge cases: no varying task, a child that broke no constant).
- The column or JSON field names beyond §5.6, as long as they are expand-only.
- How the simulation is shared between the docs evidence and the runner's tests (one module, no duplicated constants).

## 10. Rulings in this design

- **S8-R1** Step 8 is the judge, not a live traffic split (the data in §1). Cost if wrong: live per-strategy evidence waits
  for a later step.
- **S8-R2** A strategy's score is the mean over its runs; the active's two A/A runs are averaged, not merged (supersedes
  S7-R13's merge). Cost: the active looks weaker on the page (5.5 instead of 7); that is the honest number.
- **S8-R3** The sequential rule of §5.2 with `go 1, pass2 2, continue2 1, pass3 4/3` replaces paired wins − losses ≥ M as the
  train check (supersedes S7-R5's rule; M stays recorded). Cost: an equal child passes the train part about 12% of the time
  (churn); a 1-task-worse child about 1.6%.
- **S8-R4** Repeat runs cover only the varying tasks and the tasks where the child broke a constant. Cost: a task that was
  constant in the 6 recorded runs but is not truly constant can hide a small difference.
- **S8-R5** Purpose `repeat`, expand-only migration, counted in the weekly cap. Cost: one more owner-approved migration.
- **S8-R6** The holdout rule stays as it is (one run each). Cost: about a third of truly better children lose at the holdout.
- **S8-R7** The pool is re-judged once, 60 engineer-minutes, inside the weekly cap. Cost: a day of cycles may be skipped by
  the weekly cap right after go-live.
- **S8-R8** The constants are calibrated for base `b9d44181`; a new base re-runs the simulation as part of the protected
  rebuild. Cost: a rebuild without a recalibration would use constants tuned for another noise level (the rebuild checklist
  pins it).
- **S8-R9** Racing, admission and the parent draw use the mean (§5.5). Cost: the pool may admit a child that the merged score
  would have turned away (the active's bar is lower).

## 11. Builder check: answers (controller rulings, 2026-12-03; they override the sections above where they differ)

- **S8-R10 (the re-judge's write, §5.4):** a new mission-CLI write `strategy-rejudge` {version, benchBase, againstVersion,
  outcome `active`|`refused`, reason, bench}. Store rules, in one transaction under the strategies lock:
  - the version must be an in-pool, non-active member of `evolve_population` on `benchBase`, in state `refused` or `retired`
    (a seed that was active is `retired`);
  - `active`: the same refusals as `strategy-decide` (`cooling_off` within 24 h of a rollback, `active_changed` when the
    active is not `againstVersion`, `idea_changed`); the old active becomes `retired`, the member `active` with
    `decided_at`, `decision_reason` and `bench` set to the re-judge's. It is a judged promotion, not a rollback: it does
    **not** start a cooling-off;
  - `refused`: no state change;
  - both write the population row's new `rejudged_at` and `rejudge_reason` (≤ 600 chars), and an audit entry
    `strategy.rejudge` with the member's previous state and decision reason (kept, since the row's are overwritten).
- **S8-R11 (what "once" means, §5.4):** once per member per bench base, recorded by `rejudged_at`. A member qualifies when
  it is in the pool, not active, has exactly one complete full train run, `d_1 ≥ 1` against the current active's mean, and
  `rejudged_at` is null. This is a standing rule: it also applies after a promotion lowers the active's mean, and on a new
  base. Its runs (the repeat runs and the member's holdout) use a new purpose **`rejudge`**; the active's holdout comes from
  its cache, else a `rejudge` run. Cap: **60 engineer-minutes of `rejudge` runs per bench base** (`bench-usage` gains that
  sum), also counted in the weekly 240. Re-judge work runs in idle ticks before any cycle (cycles wait while a member
  qualifies and the cap has room, like the step 7 one-off) and does not use the day's cycle slot.
- **Migration (S8-R5, S8-R10, S8-R11):** one expand-only migration (c80 exception, as S7-R11): `evolve_bench_runs.purpose`
  gains `repeat` and `rejudge`; `evolve_population` gains `runs int` (≥ 1), `mean_solved double precision` (≥ 0),
  `rejudged_at timestamptz`, `rejudge_reason text` (≤ 600). `train_solved` stays (the first full run's count).
- **S8-R12 (the calibration's model, §5.2, exit check 1):** a pure, seeded simulation module in the runner
  (`evolve/runner/calibrate.ts`) is the one source of the constants and of the evidence table; its tests pin the bounds.
  Input: `evolve/bench/calibration.json` {benchBase, runs: 6, rates: the 14 per-task solve rates **sorted, with no task
  ids**, minutesPerTask: 23/14}, written once by the controller from the recorded runs (aggregates only; protected path).
  Children: *equal* = the same rates; *k tasks worse/better* = −/+0.15·k on every varying task (0 < r < 1), clamped to
  0..1; *solves m nobody solved* = m tasks of rate 0 at 0.8. The active's two runs and the child's runs are drawn
  independently per task. Repeat runs use §5.3's subset with "constant" = rate 0 or 1. Minutes = tasks run ×
  minutesPerTask, train part only; the module also reports the whole-cycle average adding a 6-task child holdout when the
  train part passes. 100 000 draws, a fixed seed (mulberry32).
- **S8-R13 (the weekly 240 is hard, §6):** checked by reserve, not mid-cycle. A cycle starts only when this week's minutes +
  **70** (the worst case: one full train run, two repeat runs, two holdouts) ≤ 240. A re-judge member starts only when the
  week + 45 and the base's `rejudge` minutes + 45 ≤ the caps. Runs inside a started cycle or member are never cut by the
  budget. Cost: about 5 cycles a week instead of 7 when every cycle uses its average; the skipped ones are recorded `budget`.
- **S8-R14 (behaviour descriptors):** unchanged from step 7 (the active's is its merged A/A behaviour); §5.1 corrected.
- **S8-R15 (other places that learn the new purposes):** the rollback's busy check covers `repeat` and `rejudge`;
  `SELF_IMPROVE_PURPOSES` gains both (the self-improvement switch stops them); `bench-cached` returns only full-set purposes
  (`cycle`, `aa`, `seed`, `manual`); `runBench` gains a task-subset option (only for `repeat` and `rejudge` train runs);
  the Population card and `axion-evolve population` read `runs` and `mean_solved` (older rows without them show the first
  run's count over 1 run); the card's "saturated" note becomes "no child can pass: the active's mean is within 4/3 of N".

