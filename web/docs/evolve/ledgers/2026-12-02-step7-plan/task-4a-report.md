# Task 4a report: runner, bench purposes aa/seed, racing, one-off work, budget and quota courtesy

Status: DONE_WITH_CONCERNS. Commits: a761c51f (the task), 546aa413 (review fixes: no re-run on a failed CLI call; failed runs
counted in memory). Branch evolve-step7, worktree /home/luca/AXION-s6.

## Implemented

- **bench.ts**: `BenchPurpose = 'cycle' | 'manual' | 'aa' | 'seed'`; `SELF_IMPROVE_PURPOSES` (cycle, aa, seed) stop on the
  self-improvement switch in `benchStopReason` (aa/seed never take the manual cap). `runBench(fx, { …, race?: { trainTotal,
  activeSolved } })`: after each judged task, `racedOut(solved, remaining, trainTotal, activeSolved)` → `bench-end raced-out`
  (with the judged count as `total`, as stopped runs do), an end line `raced-out` whose reason holds counts only, and
  `{ kind: 'raced-out', solved, total: trainTotal, engineerSeconds, perTask, run }`. `BenchCli.benchEnd` accepts `raced-out`.
- **effects.ts**: `benchRunOf` accepts purposes aa/seed (before, a `bench-cached` answer holding an `aa` run would have thrown,
  so the active would have been re-benched every cycle). `config()` passes `population: true` through (absent otherwise).
  New CLI calls `benchResults`, `benchUsage`, `populationList` (`populationMembersOf`, field by field), `populationSet` (only
  the given numbers sent), `selectionRecord`, `benchMargin` (raiseTo and flips only when given).
- **loop.ts**: `CliConfig.population?: boolean`; `MissionCli extends … PopulationCli`; history event `population` (one-off
  lines and the courtesy line; never counted as a cycle) with `margin?`, `flips?`.
- **oneoff.ts (new; the one-off work lives here, selfimprove.ts re-exports `oneOffStep`, `courtesyOf`, `stoppedToday`)**:
  - `oneOffStep(fx, set): Promise<'done' | 'ran' | 'stopped' | 'skipped'>`, one bench run per call, in this order:
    A/A run 1, A/A run 2 (active, train, `aa`) → the margin right after run 2 (`bench-margin {raiseTo: nextMargin(flips,
    current), flips}`) → seeding train runs (`seed`) for every `strategy-list` version that is not a candidate and not the
    active, newest first, at most 3; a version that already has a complete `done` train run on the base joins without a new
    run → the active's holdout (`seed`; skipped when `bench-cached` already holds one) → the active joins the pool with its
    merged A/A result (the last write) → `done`.
  - **Terminal marker (durability):** the one-off work is done when `bench-margin` returns a margin AND the active has a
    `population-list` row. Read from the CLI only (never runner-history), so a restart continues and nothing reopens it: a new
    refused version, a promoted active without A/A runs, an aged holdout (bench-cached's 7 days) or a trimmed history (pinned
    by a test). The A/A phase is open while the margin is null; A/A completion counts `done` `aa` runs of the CURRENT active
    (the rollback ruling: another version's runs never count).
  - **Cap (S7-R17):** `bench-usage` oneOffSeconds through `budgetCheck({oneOff: true})`. Over it: the margin from the A/A if
    both runs exist, else `raiseTo 3, flips 0`; versions with a complete train run join, the rest stay out; the active joins
    with what exists (merged A/A, its one A/A run, else its newest done train run, else no fitness); an `ended` line; `done`.
  - Fitness = solved/N, trainSolved, trainTotal = N, engineerSeconds = the run's (merged A/A: the mean of the two, rounded).
    **Novelty is computed** with population.ts (`novelty`, `wordSet`, `outcomeOf`) against the archive so far: the versions with
    a population row, the active and the joiner; behaviour from each one's newest complete train run (the active's: the merged
    A/A, unsolved tasks take the newer run's outcome). Task 4b's recomputation supersedes it.
  - **S7-R12:** `stoppedToday(h, purpose, now)` joins bench end lines to their start line's purpose; `stopped` **and `error`**
    ends of today count (an always-failing one-off run would otherwise repeat every tick, outside every cap). At 2 the purpose
    waits for the next UTC day (memo in memory: the rest of the day the tick asks the CLI nothing and logs once). The count is
    max(runner-history's, this process's own): a run whose bench-end threw has no end line but still counts.
  - A failed CLI call never means another run (546aa413): a `bench-margin` write that throws after two A/A runs → `skipped`
    (never a third A/A run); an unreadable holdout cache → `skipped` (never a second holdout run).
  - History: `population` lines `margin` (margin, flips, version), `joined` (version, solved/total, reason), `ended`, `done`;
    no task id anywhere (pinned). Bench lines are runBench's own.
  - **Courtesy:** `courtesyOf(h, now)` = Task 1's `quotaCourtesy` plus the runner's own phrasing, which QUOTA_PATTERNS does
    not match ("Claude 1's usage limit **was** reached …", an `idea` line with outcome `quota`, an `end` `requeued` line).
    `population` lines never count. Without this the courtesy would never fire on live (see concerns).
- **selfimprove.ts, `selfImproveTick` order:** inject / switch off / paused / perDay 0 → null (unchanged, no line) → the quota
  courtesy (both paths: `{outcome: 'skipped', reason: 'quota courtesy …'}`, one `population` `courtesy` line per UTC day whose
  reason `COURTESY_REASON` is no quota text, so it never extends itself) → `config.population === true`? else the step 4 path
  unchanged → (population) the task set; memo fast path (one-off known waiting → skipped; known done and the day's cycle used
  → null, no CLI call) → cooling-off → benchStopReason → `oneOffStep` (not `done` → `{outcome: 'one-off', oneOff}`, never the
  day's cycle) → day cap → 2 stopped/failed cycle runs today → weekly budget (`bench-usage`, `budgetCheck`): over → a
  `self-improve` line `{cycle, outcome: 'budget', reason}` (it uses the day's cycle, so it is written once) and
  `{outcome: 'budget', reason}` → **the seam:** `runCycle` exactly as today (Task 4b replaces its internals).
  `SelfImproveOutcome` gains `one-off` and `budget`; `SelfImproveResult` gains `reason?`, `oneOff?`. The step 4 `notDone`
  handles a `raced-out` kind (never happens there: no race is passed).
- **server/test/evolve2-runner-bodies.test.ts:** `realMissions` gains the 6 population calls (bodies as effects.ts sends them);
  the fake runner gains `benchTasksV1() → null`; the two step 4 self-improvement tests now pass a config with `population:
  undefined` (`step4(…)`: the C6 older-image path, which is what they test); a new test drives the one-off work through the
  real CLI (strict schemas): every body accepted, runs aa, aa, seed (v2 train), seed (v1 holdout), margin 2/0, two pool rows
  with novelty, lines margin/joined/joined/done, no self-improve line.

## Tests and results

- Runner: `node --test evolve/runner/*.test.ts` → **602 pass, 0 fail** (588 before + 14 new).
- Bench builder: `node --test evolve/bench/*.test.ts` → 16 pass (bench.ts now imports population.ts; tests only, no build run).
- Server: `npx tsc --noEmit -p .` in server/ → clean.
- `test/evolve2-runner-bodies.test.ts` → **24 pass, 1 fail**: the known `promote, rollback, …` (exit 2 `bench.againstVersion: a
  promotion needs bench.againstVersion`), left to Task 4b as ruled. Before this task: 2 fail (the second was the missing
  `benchTasksV1` in the fake; now passes).
- `evolve3-api`, `evolve4-strategy-store`, `evolve7*` (5 files, `--maxWorkers=4`) → 87 pass.

New tests: bench.test.ts `racing ends raced-out and records it`, `aa and seed stop like cycle when self-improvement is off`,
`benchRunOf reads aa and seed runs and the raced-out state`; effects.test.ts `mission CLI step 7 (Task 4a) …`;
selfimprove.test.ts `one-off: A/A twice, then the margin, then seeding, one run per tick`, `one-off continues after a restart`
(incl. a version joining from an earlier run and the mid-A/A rollback), `one-off is terminal …`, `one-off over 150 minutes ends
with what exists: one A/A run gives M 3 …`, `a stopped aa run does not count toward 150 but toward 240`, `the weekly budget
skips the cycle as budget`, `two stopped aa runs today wait for tomorrow (a failed run counts too) …`, `a quota error 2 h ago
skips the tick with the courtesy reason …`, `population false in config runs the step 4 cycle unchanged`, `a failed CLI call never
means another run …` (margin write throws, holdout cache throws, bench-usage throws in the tick, bench-end throws twice → waits);
server test above.

## TDD evidence

RED (before the implementation):
```
$ node --test evolve/runner/bench.test.ts
✖ step 7: racing ends raced-out and records it (…)      AssertionError: actual: 'done', expected: 'raced-out'
✖ step 7: aa and seed stop like cycle when self-improvement is off (…)
✖ step 7: benchRunOf reads aa and seed runs and the raced-out state (…)
ℹ pass 16  ℹ fail 3
$ node --test evolve/runner/effects.test.ts
✖ mission CLI step 7 (Task 4a): config passes population: true; bench-results, … (…)
ℹ pass 63  ℹ fail 1
$ node --test evolve/runner/selfimprove.test.ts      (first: SyntaxError: no export named 'courtesyOf'; then with stub exports)
✖ step 7: one-off: A/A twice, then the margin, then seeding, one run per tick; …
✖ step 7: one-off continues after a restart: …
✖ step 7: one-off is terminal: …
✖ step 7: one-off over 150 minutes ends with what exists: …
✖ step 7: a stopped aa run does not count toward 150 but toward 240
✖ step 7: the weekly budget skips the cycle as budget (…)
✖ step 7: two stopped aa runs today wait for tomorrow (…)
✖ step 7: a quota error 2 h ago skips the tick with the courtesy reason (…)
ℹ pass 30  ℹ fail 8          (the population-false test passed: the step 4 path was already unchanged)
$ server: vitest test/evolve2-runner-bodies.test.ts  → 2 failed | 22 passed (baseline)
```
Review fix RED (546aa413's test against a761c51f's oneoff.ts): `✖ step 7: a failed CLI call never means another run …`
`actual: 'ran', expected: 'skipped'`.
GREEN: bench 19/19, effects 64/64, selfimprove 39/39, runner 602/602; server bodies 24/25 (the one known 4b failure), tsc clean.

## Files changed

evolve/runner/bench.ts, bench.test.ts, effects.ts, effects.test.ts, loop.ts, selfimprove.ts, selfimprove.test.ts,
oneoff.ts (new), server/test/evolve2-runner-bodies.test.ts.

## Self-review

- Never throws: oneOffStep wraps everything (CLI failure → `skipped`, logged); the tick's new paths are in try blocks;
  history appends are `.catch`ed. Every stored text is `storable`/redacted; reasons and lines carry versions and counts only.
- C6: with `population` absent/false none of the new commands, purposes or lines are used (pinned), except the courtesy (a
  runner-side history read; the brief puts it first).
- Cost per idle tick: the fast path means a done one-off with the day's cycle used, or a waiting purpose, costs no CLI call.
- All runner entry modules load (bench → population → selfimprove → oneoff cycles checked by importing each entry).

## Concerns

Three need a ruling:
1. **Task 1's `quotaCourtesy` does not match the runner's own quota lines** ("usage limit **was** reached", idea `quota`,
   `requeued`): on live it would almost never fire. I wrapped it (`courtesyOf`) instead of changing population.ts; the
   controller may prefer to move the extra patterns into `quotaCourtesy` itself.
2. **Reopen seam for Task 4b:** done = margin set AND the active has a population row. Whenever the active has no row after
   go-live (a rollback to a version without a row, or a promotion whose `population-set` failed), the tick reopens the tail:
   it seeds up to 3 rowless versions (possibly screened-out children) and runs that active's holdout before the active joins.
   Bound: these are `seed` runs, so the 150-minute one-off cap ends it. Task 4b should join a rollback target (and retry a
   promoted child's join) **before** the tick calls `oneOffStep`. A rollback in the middle of seeding to an already-seeded
   version ends the one-off early (its holdout and the remaining seeds are skipped).
3. **The step 4 path changed in two ways:** the quota courtesy now applies there too (the brief's order puts it before the
   population check; its line uses the new `population` event), and the two step 4 tests in evolve2-runner-bodies pass
   `population: undefined` (`step4(…)`) so they keep testing the older-image path; Task 4b may want them on the population path.

Others (no ruling needed unless you disagree):
4. Order inside seeding: train seeds first, then the active's holdout, then the active's join (the durable marker).
5. The 2-per-day rule counts `error` ends as well as `stopped` (bounding a failing run).
6. The budget skip is a `self-improve` line with a cycle id: it counts as the day's cycle (checked once a day; a budget that
   frees up later that day waits for the next day with benchCyclesPerDay 1).
7. Novelty for joins is computed against a partial archive (rows + active + joiner) and not refreshed for earlier members.
8. `bench-cached` (7 days) decides whether the active's holdout is done while the one-off is open; the marker makes that moot
   once done.
