# Task 6 report: the re-judge

**Status:** DONE_WITH_CONCERNS (the concerns are small and listed below)
**Commits:**
- a653570c `evolve(8): the re-judge: one pool member per idle tick, sequential runs, strategy-rejudge, 60 minutes per base` (base 390461d4)
- 6a6eb83a `evolve(8): the re-judge: an owner stop before strategy-rejudge active is tested; cachedOrRun logs through the caller's redacting log`

## What I implemented

- **`evolve/runner/rejudge.ts` (new):** `RejudgeResult`, `REJUDGE_QUIET_MS = 3_600_000`, `rejudgeKnown(fx, base)` and `rejudgeStep(fx, set, { ownerStop })`. `rejudgeStep` never throws. It handles one member per call and runs that member's whole sequence in the call.
  1. **Load and rewrite.** It calls `loadPopulation`. If the active has no mean, it returns `'none'` before any rewrite: the cycle benches that active first, and this keeps the step 7 rollback-target test unchanged. Otherwise it calls `rewriteStored(…, { tag: 'rejudge', log })`. That `log` redacts, as the controller ruled.
  2. **Queue and budget.** `rejudgeQueue` runs against `A.mean`. Its input is filtered to members that `strategy-list` shows as `refused` or `retired` (the store's `not_rejudgeable` rule), so a member the store would refuse is never queued, and its holdouts are never run again. An empty queue gives `'none'`. Only after that does it read `bench-usage`, then `rejudgeBudget` with `started = rejudgeRuns ≥ 1`:
     - `cap` writes one `population` line `rejudge-ended` per base. It has no version, and it is deduplicated on runner-history by `base`. The call returns `'none'`.
     - `week` returns `'none'`, and the cycle then records `budget`.
  3. **Stopped runs.** `stoppedToday(h, 'rejudge')` ≥ 2 gives `'skipped'`. The base then waits for the UTC day in memory, as the one-off's `waitingDay` does, so a waiting tick reads no population command.
  4. **The decision.** It starts at k = `ms.runs` (1 + done rejudge runs). For a started member, the score is read back from `bench-results` through `meanScore`. It runs only on `continue`, with `repeatSubsetOf` over `pop.fullRuns` minus the member's `firstRun` by id. After each done run it reads the runs back and calls `meanScore`, so the logic is not copied, and it refuses to go on if the new run is missing from that read. A run that does not complete gives `'stopped'` and writes nothing. An empty subset is guarded as in T5 (`k: 3`). The deadline is 3 h from the call (`SELF_IMPROVE_WALL_MS`).
  5. **Before the write.** The 1.5× rule comes from `minutesRefusal`. The member's holdout and then the active's come from `cachedOrRun` with purpose `rejudge`, and `finalCheck` decides.
  6. **The write.** `o.ownerStop()` is read right before an `active` write; a stop gives `'skipped'`. Then `strategy-rejudge` is written with reason `re-judged: <T5 reason>` (redacted, ≤ 600 characters) and the T5 bench (first run's count, runs, `meanSolved`, `againstMean`, `againstVersion`, `runIds` ≤ 8, member's first-run seconds plus holdout seconds). Refusals:
     - `cooling_off` and `active_changed` give `'skipped'` and write nothing.
     - `idea_changed` on `active` writes `refused` with the reason `refused at the decision (idea_changed); it would have been …`.
     - `not_in_pool`, `already_rejudged`, `no_such_strategy` and `not_rejudgeable` give `'skipped'`. The next load drops the member from the queue.
     - Any other refusal, or a thrown write, gives `'skipped'` and waits for tomorrow in memory. The outcome is unknown, and this prevents the holdouts from running again on every tick.
  7. **Written.** `population-set` writes the member's row with `poolAggregates`, and the member stays in the pool. One `population` line follows: `{ outcome: 'rejudge', version, runs, mean, reason }`. The result is `'decided'`.
  - **A thrown `loadPopulation`** returns `'none'`, but this is not remembered as `none`. The cycle's own load then fails into its error line, as in step 7. Any failure after the queue is non-empty gives `'skipped'`, so cycles wait.
- **`selfimprove.ts`:**
  - `SelfImproveOutcome` gains `'rejudge'`, and `SelfImproveResult` gains `rejudge?`.
  - Tick order: the early null now also needs `rejudgeKnown === 'none'`. Then `rejudgeStep` runs after the one-off and before the day cap. Anything but `'none'` returns `{ outcome: 'rejudge', rejudge }` with no `self-improve` line and without using the slot.
  - `cachedOrRun` is exported with optional `purpose` and `who` (the log names the member or the active).
  - **`OWN_REASON` gains `re-judged: ` (found by the extended anti-gaming test).** Without it, `decisionsOf` showed a re-judged active's reason to the proposer as "set by an administrator".
- **`popcycle.ts` (small extraction, allowed by the controller's ruling):** `minutesRefusal` and `judgedReason` are pure helpers. Both `afterScreen` and the re-judge use them, and the strings are unchanged (T5's tests pass).
- **`cli.ts`:** `self-improve --now` counts `outcome 'rejudge'` with `rejudge 'skipped'` as nothing ran (exit 1, message "the re-judge could not run now (see the runner log)"). Only that clause and the header comment changed.

## Tests

New tests in `selfimprove.test.ts`. The fixture is `RJ_RUNS`/`rjFake`, with v1 seeded t201..t204 and v3 seeded t201..t203:
- v1 first: run 2 of purpose `rejudge` on `[t202, t203, t204]` (with v3's seed run among the others), then the holdouts, then `strategyRejudge {1, active, against 2, runs 2, meanSolved 4, againstMean 2}` with the exact reason and runIds. There is one `rejudge` line, no `self-improve` line and `cyclesToday` is 0. The next tick finds v3 against v1's mean 4 and returns `none`, and a cycle runs against mean 4.
- The rows are rewritten first: `populationSet:v2` comes before any `benchStart`, and the active's row has runs 2 and mean 2.
- Refused after run 2 (mean 2.5, exact reason), `rejudgedAt` is set, the next tick re-judges v3 and never v1, and the tick after that runs the cycle.
- Restart: a stored run 2 means only run 3, then `runs 3, meanSolved 3.7` (a value that [first run, run 3] alone cannot give). Stored runs 2 and 3 mean only the holdout.
- Cap: one `rejudge-ended` line even after the next day's tick, and the cycle runs. The week case returns `budget` with no rejudge work. A started member runs at 240/60.
- `active_changed`: nothing is written. After `f.activate(3)`, only run 3 runs, and the member is refused against v3's 3.0 over 1. `cooling_off` writes nothing. `idea_changed` is written `refused`.
- Cycles wait while a member qualifies (a stopped run, no proposal). With the day's cycle used, the re-judge still runs. After a `none`, no CLI is read for an hour, and the CLI is read again after the hour.
- Two stopped rejudge runs today return `skipped` with no population read and no proposal. One stopped run does not wait. The next day the member is decided.
- `self-improve --now`: exit 0 for `decided`, exit 1 with "nothing ran" for `skipped`.
- **The anti-gaming test** now also covers six re-judge paths: promoted, refused at k=2, promoted at k=3 after a restart, the 1.5× rule, `idea_changed`, and the cap line. For each it checks the history lines, the `strategyRejudge` bodies, the pool rows, the re-judge's logs, and the re-judge reasons rendered through `proposerPrompt`/`decisionsOf`. A stopped run is checked separately.
  - **Mutation check:** I planted a task id in four places: the reason, the `population` line, the log and the pool reason. Each time the test failed (`fail 1`). Then I restored the file (cmp-verified).

**Fixture changes in `fake()`:**
- `strategyRejudge` follows the store's rules (`not_in_pool`, `already_rejudged`, moves the active, sets `rejudgedAt`) and has an override hook.
- `activate(v)` makes the active movable.
- `bench-usage` answers `rejudgeSeconds` and counts repeat and rejudge runs in the week, as the store does.
- `bench-cached` returns full-set purposes only, as the CLI does.
- `popFake` has `rejudged: number[]`.

**Existing tests edited.** Each is named in the commit body. The re-judge is a standing rule that runs before any cycle, so a step 7 pool with a member one or more tasks above the active is re-judged first:
- One-off test: the first idle tick asks the re-judge once.
- Four step 7 pool tests mark their strong members as already re-judged.
- The stopped-aa test's expected bench-usage now includes `rejudgeSeconds: 0`.
- The step 8 fitness test now expects the rewrite reason `recomputed at rejudge`.

### TDD evidence
- **Ordering, disclosed:** I wrote the implementation before the new tests, so RED was shown afterwards, against HEAD's code.
- **RED:** In a scratch copy of HEAD (390461d4, `git archive`) with the new test file, the `rejudge.ts` import was replaced by the constant. `node --test evolve/runner/selfimprove.test.ts` gave `ℹ pass 76`, `ℹ fail 11`. Every new re-judge test and the edited step 8 rewrite test failed. For example: `+ outcome: 'refused', version: 4 / - outcome: 'rejudge', rejudge: 'decided'`. This was expected because HEAD's tick has no re-judge and runs the cycle.
  - The `--now` test also failed in the worktree before the `cli.ts` edit.
- **GREEN:**
  - `node --test evolve/runner/*.test.ts`: `ℹ tests 688`, `ℹ pass 688`, `ℹ fail 0`, no warnings.
  - `cd server && npx tsc --noEmit -p .`: exit 0. This covers `rejudge.ts`, `selfimprove.ts` and `popcycle.ts` transitively.
  - An ad-hoc tsc over `cli.ts`, `selfimprove.test.ts` and `rejudge.ts`, using the server's options from a scratch tsconfig: exit 0.

## Files changed
- `evolve/runner/rejudge.ts` (new)
- `evolve/runner/selfimprove.ts`
- `evolve/runner/popcycle.ts`
- `evolve/runner/cli.ts`
- `evolve/runner/selfimprove.test.ts`

## Concerns / notes for the controller
1. **`self-improve --now` cannot reach the re-judge once the day's cycle is used.** It refuses up front on the day cap, as before. The tick itself does run the re-judge then. I left this unchanged because the brief limits the `cli.ts` edit to the exit code.
2. **Extra behaviours not spelled out in the brief:**
   - The in-memory wait for the UTC day (after 2 stopped runs, a thrown or unknown write refusal, or a run missing from the read-back) mirrors the one-off's `waitingDay`.
   - The queue is filtered to `refused`/`retired` members.
   - A thrown load gives `'none'` without the quiet hour.
   - The re-judge does not rewrite rows while the active has no score.
3. **`OWN_REASON` now includes `re-judged: `.** This changes what the proposer sees for a re-judged active (its counts-and-means reason instead of "set by an administrator"). It is anti-gaming-relevant, and the extended test covers it.
4. **`bench.runIds` for runs from earlier calls** lists the member's done rejudge runs, oldest first, capped at `ms.rejudgeRuns`. This filter is informational only; the mean always comes from `meanScore`.
5. **T8's collector matches `population` outcome `/^rejudge/`.** It will also see `rejudge-ended` (no version, no runs). Worth checking at the exit check.
6. **M5-1 (`rewriteStored` unredacted) is still open in `popcycle.ts`.** The re-judge passes a redacting `log`, as ruled.
   `cachedOrRun`'s failure log was unredacted too. Since 6a6eb83a it logs through the caller's `log`, which redacts on the re-judge path; the cycle keeps `fx.log`, as before.

## Follow-up (self-review, commit 6a6eb83a)

- **Checked against the real CLI:**
  - `strategy-rejudge`'s reason is `plain(600)`: 1..600 characters, storable. `×` and apostrophes pass, and my reason is cut to 600.
  - `bench-start` accepts any split with purpose `rejudge`: the `BenchStartIn` enum, and migration 0071's CHECK on purpose only.
  - `population-set`'s reason is cut to 300.
- **New test:** `step 8: S4-R30 on the re-judge: self-improvement switched off during the member's holdout run → skipped, nothing written`. The member's holdout ran, and the result is `rejudge 'skipped'` with no `strategyRejudge`, no `rejudge` line and `rejudgedAt` null. Mutation check: replacing the `o.ownerStop()` call with `null` makes it fail (`fail 1`). Restored and cmp-verified.
- **`cachedOrRun`** gained `log?`, and its cached and failure messages now name `who` and the version. The cycle's default log line changed in wording only: "the cached score of the active vN cannot be read (…); it is benched now". No test pins it.
- **Runs:**
  - `node --test evolve/runner/*.test.ts`: `ℹ tests 689`, `ℹ pass 689`, `ℹ fail 0`.
  - `cd server && npx tsc --noEmit -p .`: exit 0.
  - The ad-hoc tsc over `cli.ts`, `selfimprove.test.ts` and `rejudge.ts`: exit 0.
- **Still untested:** the 3 h deadline of a re-judge call. It is passed to `runBench` like the cycle's, so a run past it ends `stopped`.
