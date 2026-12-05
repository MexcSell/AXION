# Task 5 report: strict bars, children named by shift, the fixed bar list, holdout 8 (S12-R7, S12-R8, S12-R10)

**Status:** DONE_WITH_CONCERNS (the concerns are below; every test is green and every bound is met)
**Commits:**
- `a6352f55` evolve(12): S12-R7/R8/R10 strict bars, children named by shift, the fixed bar list, holdout 8
- `ab980289` evolve(12): S12-R7 a re-judge passing at the run-2 bar exactly goes to the holdouts with no third run (coverage kept)

## What I implemented

`evolve/runner/calibrate.ts` (it still imports only `node:` modules):
- `type Bars = { go, continue2, pass2, pass3 }` (readonly numbers). `SEQUENTIAL: Bars = { go: 1, pass2: 5/2, continue2: 3/2, pass3: 5/3 }` (annotated rather than `as const`, so `typeof SEQUENTIAL` is `Bars`: under `as const`, `go: 1` would be the literal type 1 and set (d)'s `go: 3/2` would not type-check).
- `BAR_SETS: readonly Bars[]`, which is (a) `SEQUENTIAL` itself (the same object), then (b) `1, 3/2, 3, 2`, (c) `1, 2, 3, 7/3` and (d) `3/2, 2, 3, 7/3` (each given as go, continue2, pass2, pass3).
- `sequentialStep(k, d, bars = SEQUENTIAL)`. The comparison is still in sixths, and every bar in the list is a multiple of 1/6 (a test checks this).
- `CHILDREN` are renamed to `-0.15 per task` (ASCII), `the same`, `+0.15 per task`, `+0.30 per task`, plus the two "solves … nobody solved" rows. The shifts and the model are unchanged.
- `ONE_TASK_CHILDREN` (k = -1, 0, 1, 2, named `1 task worse`, `the same`, `1 task better`, `2 tasks better`), `oneTaskRates(rates, k)` (each varying rate moves by k / (the number of varying rates), clamped to 0..1) and `oneTaskView(cal, o)`.
- `simulate` and `calibrationTable` take an optional `bars` (`SimOptions`). The RNG draw order is unchanged: at the install bars the table matches the controller's numbers.
- `CALIBRATION_BOUNDS = { worsePass 0.02, betterPass 0.6, samePass 0.15, sameTrainMinutes 45 }`.
- `boundsMet({ aa, rejudged }): string[]` returns one text per failed bound, for example `active A/A: "-0.15 per task" passes 2.5% (bound: at most 2%)`.
- `pickBars(tables)` holds the S12-R7 rule as a pure function and `chooseBars(cal, o)` applies it:
  1. Take the first set that meets every bound.
  2. Otherwise, among the sets that meet the 2% bound in both shapes, take the one with the highest "+0.30 per task" pass, scored as **the lower of the two shapes**. Ties keep the earlier set.
  3. If no set meets the 2% bound, take the strictest by that bound (the lowest "-0.15" pass, scored as the higher of the two shapes). Its `failed` list names that bound.

  `chooseBars` stops simulating at the first set that meets every bound.
- `CALIBRATION_HOLDOUT_TASKS = 8`.
- The script prints the install bars, then for each shape the table and the one-task view, then the `chooseBars` result.

`shared/contracts/src/evolve-loop.ts`:
- `EVOLVE_SEQUENTIAL = { go: 1, continue2: 3/2, pass2: 5/2, pass3: 5/3 } as const`.
- `evolveBarText(x)`, which is the same as `barText`.
- `EVOLVE_SEQUENTIAL_PASS3: number = EVOLVE_SEQUENTIAL.pass3`. Index.ts already re-exports the file.

### Module output (`node --experimental-strip-types evolve/runner/calibrate.ts`, 100 000 draws, seed 20261203, calibration.json = v2 base b9d4418130c2, 14 rates)

| child | A/A passes | A/A train min | re-judged passes | re-judged train min |
| --- | --- | --- | --- | --- |
| -0.15 per task | 0.7% | 24.5 | 0.3% | 24.1 |
| the same | 6.8% | 27.8 | 4.7% | 27.1 |
| +0.15 per task | 28.9% | 32.7 | 26.5% | 32.3 |
| +0.30 per task | 61.8% | 36.0 | 62.6% | 36.5 |

One-task view (7 varying rates, each moved by k/7):

| child | A/A passes | re-judged passes |
| --- | --- | --- |
| 1 task worse | 0.7% | 0.3% |
| the same | 6.8% | 4.7% |
| 1 task better | 27.3% | 24.8% |
| 2 tasks better | 58.5% | 59.1% |

`chooseBars`: set a (the install bars), every bound met. These numbers match the controller's (0.7/0.3, 6.8/4.7, 61.8/62.6). The cycle minutes are higher than before because the holdout is now 8 tasks.

## Tests

- `calibrate.test.ts`. The constants, the list, and the contract equality: the four values, `PASS3`, and `evolveBarText` equals `barText`. Each value of every set is a multiple of 1/6, holdout is 8, and the bounds constant is pinned. `sequentialStep` is checked on the sixth boundaries:
  - run 1: 5/6 refuses, 1 continues;
  - run 2: 4/3 refuses, 3/2 continues, 5/2 passes;
  - run 3: 3/2 refuses, 5/3 passes;
  - two float sums that fall under 5/3 still pass (26/3-7 and 9.5/3-1.5).

  The remaining tests:
  - an explicit set (d), and default equals `SEQUENTIAL`;
  - `barText` of the new bars;
  - the children names and shifts;
  - the file pin: the base is in [tasks.json's base, plus tasks-v2.json's base when that file exists];
  - the holdout pin: when tasks-v2.json exists, it equals tasks.json's holdout count; otherwise tasks.json is v2 with 6 holdout;
  - the exit bounds for both shapes, with percentages pinned from the module output: -0.15 at 0.7/0.3, the same at 6.8/4.7, its train minutes 27.8/27.1, +0.30 at 61.8/62.6;
  - `boundsMet` returns [] on calibration.json and names the failing rows on a hand-made table (the bounds exactly are met);
  - `pickBars` on hand-made tables: first-all-met, best +0.30 among the 2% sets (lower shape), a 2% failure in one shape, ties, and none meeting 2% giving the strictest;
  - `chooseBars` on calibration.json gives set 0 with failed [] (the test prints the choice);
  - `chooseBars` on a synthetic 4-task calibration gives a fallback with `failed` not empty;
  - `simulate` with explicit bars equals the default, and set (d) gives a lower "the same" pass;
  - `oneTaskRates` and `oneTaskView`: 4 rows, deterministic;
  - on 16 rates of 0.5, the "1 task worse" row passes more often than "-0.15 per task".

**RED:** I ran `cd evolve/runner && node --test --experimental-strip-types calibrate.test.ts` after writing the tests, with calibrate.ts restored to HEAD. It failed with `SyntaxError: The requested module './calibrate.ts' does not provide an export named 'BAR_SETS'`, which is expected because the new exports did not exist yet. Before writing the tests, I had briefly probed by editing the `SEQUENTIAL` line with sed to see which other suites break. I reverted that with `git checkout` before the RED run.

**GREEN:** the same command gives 26/26 passing. One test needed a fix on the way: `20/3 - 5` is not under 5/3 in floats, so I picked sums that are.

**Whole runner suite** (`cd evolve/runner && node --test --experimental-strip-types *.test.ts`): 786/786 pass at the first commit and 787/787 after the second. The only extra output is the `chooseBars` line the brief asks the test to print.

**Server:** `cd server && npx tsc --noEmit -p .` exits 0. I temporarily linked `server/node_modules` and `web/node_modules` to /home/luca/AXION's copies and removed both links afterwards. I did not run server vitest.

## Other test files (beyond bar texts; please note)

The new bars change decisions, not only texts. 20 selfimprove tests, 2 population tests and the server test changed path. For each one I kept the named scenario and changed the smallest fixture input or the expected path. No assertion was loosened. Every bar text is now built from `SEQUENTIAL` with `barText`. In detail:

- `population.test.ts`:
  - `sequentialDecision`: the cases now sit on the new bars exactly (run 1 at d 1, run 2 at 1.5 and 2.5, run 3 at 5/3), each with a case under its bar.
  - `rejudgeQueue`: v3 is now 6.5 against 5.5 (exactly the go bar, still last in the queue), and a new v13 at a 1/2 lead no longer qualifies.
- `cli.test.ts`: the judge line and the "M not set yet" line are built from the constants.
- `selfimprove.test.ts`:
  - The default `popFake` child now promotes after a third run (d 2 is under +2.5). The S8-R3 promotion test and the 1.5× minutes test expect that path.
  - `SEQ_CASES[1]` is now `[T(1..5), T(2,3,4)]`: mean 4.5 over 2 runs, so it passes exactly at +2.5.
  - The S10-R2 "half a task continues" test is rewritten as S12-R7: a lead of exactly 1 continues, and a lead of 0.5 is refused.
  - The re-judge fixture `rjFake({ 1: [T(2,3,4)] })` became `[T(2,3,4), T(2,3,4)]` in 30 places, so v1 promotes after a third run (4.0 over 3 runs).
  - The `active_changed` test: v1 now has 3 done runs (4.0 against the new active's 3.0 gives d 1 < 5/3), so it is refused with no new run.
  - The F1 stopped-runs test: runs 3 and 4 solve the subset.
  - Titles and comments that named the old bars are updated.
  - I re-read the file right before each edit. selfimprove.ts itself is untouched (another commit, a69c9a30, landed while I worked). I checked that the commit's hunks in selfimprove.test.ts are all mine.
  - The second commit adds one re-judge test. Once the fixture went to `[T(2,3,4), T(2,3,4)]`, no test covered a re-judge that passes at run 2, so this test covers it: v1's seed solves t201..t205, the subset is T(2,3,4,5), and run 2 lands on mean 4.5 against 2.0 (exactly +2.5). The holdouts follow with no third run.
- `server/test/evolve2-runner-bodies.test.ts`: the promote path is now cycle, then repeat, then repeat, then holdout (runs 3, mean 3.0, reason built with `barText(SEQUENTIAL.pass3)`). **This test was edited and type-checked but not executed** (no server vitest); I traced the path by hand. The trace: with 3 train tasks and the active at A/A mean 1.0, the subset is {t2, t4}. After run 2 the mean is 3.0 (d 2), so a third run follows; after it the mean is 3.0 over 3 runs, which passes.
- I swept the other server tests for paths that reach the judge: `selfImproveTick`, `oneOffStep`, rejudge and repeat runs, `bench.runs`, promoted outcomes. Besides this block, only the later cooling-off cycle in the same test reaches it. That cycle's v3 now takes 3 runs, but it asserts only its outcome (`skipped`), the decide refusal (`cooling_off`) and v1's run count (3), and none of these changes. The one-off test in that file does not reach the judge. evolve7/evolve8 store and CLI tests never call the runner's judge.
- I grepped the non-test runner sources for old bar texts (`1/2`, `+2`, `+1`, `half a task`, `4/3`, `+1.33`, `+0.5`) and found none left.

## Concerns

1. **The holdout pin will fail later** if the v3 build ends with fewer than 8 holdout tasks (exit check 2 allows 6). Once tasks-v2.json exists, the pin requires `CALIBRATION_HOLDOUT_TASKS` to equal tasks.json's holdout count, and the constant then has to follow (S12-R10 says it follows).
2. **"Highest +0.30 per task" across two shapes** is not specified. I used the lower of the two shapes (and the higher for the "-0.15" fallback). Each is one line in `pickBars` if the controller rules otherwise.
3. **Web (Task 6):**
   - `Population.tsx` reads `EVOLVE_SEQUENTIAL_PASS3`, which is now 5/3, so the saturation threshold moves with it.
   - The page text "within 4/3", the help text in `web/src/help/pages/evolve-loop.ts` (half a task, +2, +1, +4/3), and `web/scripts/api-evolve-population.mjs` (which checks the help for '+4/3') still state the old bars.
   - I did not touch any of these.
4. The server test change is unexecuted (see above).

## Files changed

- evolve/runner/calibrate.ts
- evolve/runner/calibrate.test.ts
- evolve/runner/cli.test.ts
- evolve/runner/population.test.ts
- evolve/runner/selfimprove.test.ts
- server/test/evolve2-runner-bodies.test.ts
- shared/contracts/src/evolve-loop.ts

The other implementer's evolve/bench/build-tasks.ts and build-tasks.test.ts are still modified in the tree and were not included in my commit.
