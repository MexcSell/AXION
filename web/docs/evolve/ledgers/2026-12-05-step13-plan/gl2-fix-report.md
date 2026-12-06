# Go-live 2, fix round 1: report

Status: DONE.

Commit: 923f9904 on evolve-step13, on top of 98ad1990. Message: `evolve(13): go-live 2 review fixes: the re-judge budget tests exercise the new cap and reserve; stale texts; committed-file load test`.

Files changed:
- evolve/runner/selfimprove.test.ts
- evolve/runner/population.test.ts
- evolve/runner/calibrate.test.ts
- evolve/runner/calibrate.ts (the CLI, plus exported helpers; nothing the runner calls at run time)
- evolve/runner/rejudge.ts (comments only)

## Results

- Runner suite: 841 tests, 841 pass, 0 fail. Before this round it was 838; the 3 new tests are the 165-minute tick test, the chosenBars unit test and the committed-file load test.
- `cd web && npx tsc --noEmit -p .`: exit 0.
- `cd server && npx tsc --noEmit -p .`: exit 0.
- I did not run vitest and set no database env.
- No bench data appears in any test, comment or message. The new committed-file test reports counts and booleans only. When tasks.json fails to parse, it shows a fixed text and hides the parse error.

## I1: the re-judge budget tests use the new cap and reserve

**The F1 test (selfimprove.test.ts)**

New title: `two stopped rejudge runs that put the base over its cap (${POPULATION.rejudgeCapMin} minutes, S13-R6) never cut the started member ...`. How the test now works:
- The fake gets a `usage` function. It reports `rejudgeSeconds` as a starting amount plus the seconds of the member's own rejudge runs. The starting amount is `(rejudgeCapMin − rejudgeReserveMin − 15) × 60`.
- Before any run, there is room for a member to start.
- After the two stopped runs (8 minutes each), the base is over the cap. The test proves this by calling `rejudgeBudget({ ..., rejudgeSeconds: <current>, started: false })` and getting `'cap'`. This replaces the old `> 15 * 60` check.
- The member's only runs are the stopped ones, so it counts as started. It still waits for the day, then continues and is decided `active`, and no `rejudge-ended` line is written.

I checked that the test now catches the regression. I temporarily made `rejudgeBudget` ignore `started` and ran the budget tests:
- This test fails, and so do the unit case, the cap-and-reserve test and the other F1 test.
- I then reverted population.ts with `git checkout`; it is not in the commit.

**The unit case (population.test.ts)**

- The `started: true` case is now `weekSeconds 300 × 60, rejudgeSeconds 241 × 60`, so both the week and the cap are over. It returns null.
- A new line next to it checks that the same numbers with `started: false` return `'cap'`.

**The tick-level week cases**

Two new constants sit beside the re-judge section:
- `RJ_WEEK_EDGE = (EVOLVE_BENCH_WEEKLY.default − POPULATION.rejudgeReserveMin) × 60`, which is 160 minutes.
- `CYCLE_WEEK_EDGE = (EVOLVE_BENCH_WEEKLY.default − POPULATION.cycleReserveMin) × 60`, which is 170 minutes.

`settings()` has no weekly value, so the default of 240 applies.

- **Cap and reserve test (was ~2916).** It now runs at `RJ_WEEK_EDGE + 1`:
  - It first asserts that a cycle still fits at that week.
  - No re-judge member starts, and no re-judge line or decision is written.
  - The cycle runs in the same tick: propose is called and the outcome is `refused`, because the child loses run 1.
  - I also kept the old assertion, that the cycle's own reserve records `budget`, as a second case at `CYCLE_WEEK_EDGE + 1`. There no member starts and the outcome is `budget`.
- **The S9-R5 test (was ~3415).** It now runs at `RJ_WEEK_EDGE + 1`. No member starts, and the cycle runs (propose, outcome `refused`). The comment says why.

## M1

- The comment at rejudge.ts ~302 now says:
  - the re-judge's reserve (80) is larger than a cycle's (70);
  - with a 240-minute week, a week of more than 160 and at most 170 minutes holds the member back, and the cycle starts in the same tick;
  - over 170, the cycle's own reserve records `budget`.
- New tick test with the week at `165 × 60` and the default weekly budget. Its title is built from `EVOLVE_BENCH_WEEKLY.default` and `POPULATION`. It asserts:
  - 165 minutes lies between the two edges;
  - no re-judge member starts and no decision is written;
  - the cycle runs (propose and a cycle bench start), with outcome `refused`;
  - no `budget` line.

## M3: the calibrate.ts CLI

The CLI now simulates both tables and the one-task view at the bars the file was chosen under, using the same helper as the test (see M4). It prints:
- `Install bars: set (b) (...)`;
- when the file belongs to the previous set: `calibration.json is the previous set's (B12, 363189c61e73): tables at set (a) (go +1, continue2 +1.5, pass2 +2.5, pass3 +1.67), the bars it was chosen under; the install bars are set (b).`

Every bar in these lines is built with `barText`. The `chooseBars` line is unchanged and still prints `set a`, which now agrees with the tables.

## M4: the helper is shared and keyed on B12

New exports in calibrate.ts:
- `barSetIndex(b)`: the position of a bar set in the fixed list, compared field by field.
- `B12_BASE = '363189c6…'`.
- `chosenBars(calBase, currentBase, previousBase)`, a pure function:
  - the current base returns `SEQUENTIAL` and its index, and throws if `SEQUENTIAL` is not in the list;
  - a previous base equal to B12 returns `BAR_SETS[0]`;
  - any other previous base throws "… has no recorded bar set: record the bar set the previous file was chosen under";
  - any other base throws "… neither …".
- `chosenBarsOnDisk(cal)`, which reads tasks.json and tasks-v<n-1>.json and calls `chosenBars`.

The doc comment says that B12 → (a) is a recorded fact, not a rule. `calibrationBars()` in calibrate.test.ts is now `chosenBarsOnDisk(cal())`. A new unit test covers each branch of `chosenBars`, both cases of `barSetIndex`, and today's result on the committed file.

## M5

- rejudge.ts line 8: "reserves 45" now names `POPULATION.rejudgeReserveMin` (80 since S13-R6) next to `rejudgeCapMin` (320).
- The re-judge section header in selfimprove.test.ts names `POPULATION.rejudgeCapMin` and `POPULATION.rejudgeReserveMin` (S13-R6) instead of "60 minutes per base".
- selfimprove.test.ts ~2602: "a sixth under" is now "a third under" the run-3 bar (d 5/3 against 2). The previous round's report made the same slip for this case.

## M7: committed-file test

New test in selfimprove.test.ts, next to the synthetic `loadOldSets` tests. It:
- parses the real `evolve/bench/tasks.json`;
- runs `SI.loadOldSets` with a fake `RunnerEffects` whose `benchTasksOld(k)` and `benchReserve()` read `tasks-v<k>.json` and `reserve.json` from disk, or return null if the file is missing.

It asserts:
- `ok` is true;
- the versions asked for equal `requiredOldVersions(set.version)`;
- the loaded sets' versions, with v1 counted as 1, equal the same list;
- for version 3 and up, the reserve is present.

## Concerns

None. One note: I put the shared helper in calibrate.ts as exported functions rather than duplicating it. The module still imports only `node:` modules, and the runner never calls these functions at run time.
