# Go-live 2, bars: report

Status: DONE.
Commit: 6e573a28 on evolve-step13 (amended once to fix the active_changed scenario below; there is one commit), `evolve(13): task set v4 on B13 and install bars (b) (S13-R3, S13-R5); tests follow the install bars`.
It includes the controller's uncommitted changes unchanged: the v3 `git mv` (tasks-v3.json is byte-identical to the previous tasks.json), the
new tasks.json, the `SEQUENTIAL` constant and its comment in calibrate.ts, the calibrate.test.ts constants test, and the contract.

## Runner suite

- Before: 838 tests, 823 pass, 15 fail.
- After: 838 tests, 838 pass, 0 fail (`cd evolve/runner && node --test --experimental-strip-types *.test.ts`).
- `cd web && npx tsc --noEmit -p .`: exit 0, no output.
- `cd server && npx tsc --noEmit -p .`: exit 0, no output.
- I did not run vitest and set no database env.

## 1. Tests on the committed calibration.json (calibrate.test.ts)

I added one helper, `calibrationBars()`, next to `cal()`. It reads tasks.json and tasks-v<n-1>.json through `readSet`, which is the
existing "the calibration is for the current task set or the previous one" test's reader moved to module level; that test now uses it.
- If calibration.json's `benchBase` is tasks.json's base, the helper returns `SEQUENTIAL` and its index in `BAR_SETS`, matched field by
  field. If `SEQUENTIAL` is not in the list it throws.
- If the base is the previous set's, it returns `BAR_SETS[0]`, set (a), index 0.
- Otherwise it throws.

The ruling is in the helper's doc comment. Today it returns 'previous', set (a).

- **the exit bounds hold ..., active aa / active rejudged.** `FULL` is now simulated at `calibrationBars().bars` instead of the default
  `SEQUENTIAL`. The titles now read "at the bars calibration.json was chosen under (S13-R5)", and the comment above says why. The bounds,
  the asserts and the pinned one-decimal numbers (0.6 / 6.8 / 31.6 / 66.0 and 0.2 / 4.7 / 30.8 / 67.7) are unchanged: they were set (a)'s
  numbers on B12 and still are.
- **boundsMet: every bound met ...** It uses the same `FULL`. The title names the helper.
- **chooseBars on calibration.json ...** It asserts `c.index === calibrationBars().index` (was the literal 0) and adds
  `assert.deepEqual(c.set, calibrationBars().bars)`. `c.failed` still equals `powerMet(FULL)`, now at the helper's bars. The title names
  the helper. Its output today: set 0, failed = the two "+0.15 per task" power lines (32.6% / 30.2%).

I did not change any bound, `CALIBRATION_BOUNDS` or calibration.json.

## 2. Scenario tests (new bars: go 1, continue2 3/2, pass2 3, pass3 2)

### calibrate.test.ts

- **sequentialStep: run 2.** The title is built with `barText(SEQUENTIAL.continue2 / pass2)`. The cases come from `SEQUENTIAL`: a sixth
  under continue2 refuses, continue2 continues, a sixth under pass2 continues, pass2 passes, pass2 + 1/2 passes. This is the same
  five-point path as before (under, on, between, on, over). Every bar is a multiple of 1/6, so all values are exact.
- **sequentialStep: run 3.** The title is built with `barText(SEQUENTIAL.pass3)`. A sixth under refuses and the bar itself passes. The two
  float-sum cases are now `26/3 - 20/3` and `1 + 1 + 2/3 + 2/3 + 2/3 - 2`. Each is 2 exactly as a rational but under 2 as a float. The
  test asserts both properties against `SEQUENTIAL.pass3` (it rounds to 6·pass3 sixths, and `d < pass3`), then asserts 'pass'. So the
  floats still miss the bar and the rule still passes them. I found these by search: no `n/3 - m` with half or whole m falls under 2.
- **sequentialStep: run 1.** This test did not fail. Only its title changed, to `barText(SEQUENTIAL.go)`, because it typed a bar.

### population.test.ts: sequentialDecision reasons hold counts and means only

The active's mean is 5.5. Each case keeps its role:
- run 2 at the pass bar: child mean 8 → 8.5 (d 3);
- run 3 a sixth under its bar: 7 → 22/3 (d 11/6; mean shown 7.3);
- run 3 at its bar: 43/6 → 15/2 (d 2).

The expected step list is unchanged and the reasons' means were updated. The typed pin `[go, c2, p2, p3] = ['+1', '+1.5', '+2.5', '+1.67']`
broke S12-R7's never-typed rule, so I replaced it with a check that each case's d sits, in sixths, at
`[go, continue2, pass2, pass3 - 1/6, pass3]` of `SEQUENTIAL`. A comment that named the old bars now says "S12-R7: never typed".

### selfimprove.test.ts

Fixture changes:
- `SEQ_CASES[1]` is `[T(1..6), T(2,3,4)]`.
- `SEQ_CASES[2]` is `[T(1..5), T(2), T(2..5)]`.
- `SEQ_CASES[3]` is `[T(1..5), T(2), T(2,3,4)]`.
- `RJ_RUNS_SEED5` / `RJ_SEEDED5` are now `RJ_RUNS_SEED6` / `RJ_SEEDED6`: v1's seed solves T(1..6), d1 4, subset T(2..6).
- New `RJ_RUN2()`: a stored run 2 on that subset that solves nothing, 3.5 over 2, d 1.5, on the continue bar exactly.
- New `rjRestart(o)`: SEED6 plus `RJ_RUN2`, where run 3 solves T(2..5): 1 + 4 × 2/3 + 1/3 = 4.0, d 2, on the run-3 bar exactly.

These replace three copies of the old inline run-2 fixture.

Per test:
- **step 8: run 1 at +4 then a repeat run ... passes at the run-2 bar exactly.** The title states the bar with `${P2}`.
  - Run 1 solves 6; the repeat run over T(2..6) solves T(2..4) but not the two fixture tasks: 1 + 3 + 2 × 0.5 = 5.0, d 3 → pass, then holdout.
  - The mean is still below run 1's count, so the test still proves the mean is taken over runs.
  - Asserts `SEQUENTIAL.pass2 === 5 - 2`.
  - Subset, total, mean, trainSolved and the pool row read-back were updated to match.
- **step 8: a third run decides.**
  - Run 2 is d 1.5, on the continue bar exactly. Run 3 is d 2, on the run-3 bar exactly → promoted after a third run.
  - Second case: run 3 is 3.67, d 5/3, a sixth under the run-3 bar → refused, no holdout. Before, this case was d 1, so it is now closer
    to the bar.
  - Asserts `[continue2, pass3] = [3.5 - 2, 4 - 2]`.
- **step 8: no cycle runs more than 2 repeat runs.** This needed no edit. It is `[0, 1, 2, 2, 1]` again because case 1 passes at run 2.
- **step 8: no task id, per-task result or repeat subset in any reason.**
  - rj[2] (restart) uses `rjRestart()`.
  - rj[8] (pass at run 2 exactly) uses SEED6, mean 5.
  - The outcome list `['active','refused','active','refused','active+refused','','refused','refused','active']` is unchanged.
- **step 12 (S12-R7): a re-judge passes after run 2 at the run-2 bar exactly.**
  - With SEED6, run 2 solves T(2..4) of T(2..6): 5.0, d 3 → holdouts → active. No third run.
  - Asserts `pass2 === 5 - 2`.
- **step 8: re-judge continues after a restart.**
  - With `rjRestart()`, only run 3 and the holdouts run (never run 2 again), and the result is promoted at 4.0 over 3.
  - The guard that the stored run 2 counts is stronger now: run 1 plus run 3 alone would be 5.5 over 2, against 4.0 over 3.
  - The "runs 2 and 3 both done" half uses SEED6 with the stored run 2 and a run 3 that solved T(2..5): only the holdouts run → active,
    3 runs, mean 4.
- **step 8: re-judge cap and reserve.** The started member `h` is `rjRestart({ usage })`. It still runs whatever the budget, train then
  holdout.
- **step 8: active_changed at the write ...** Part g uses SEED6 plus a local copy of the runs in which v3's seed solves T(1..4), so the
  new active is 4.0 over 1. Only this test sees that copy; the shared RJ_RUNS is untouched.
  - v1's subset is still T(2..6), and v1 is still re-judged first (d1 4 against v3's 2).
  - Run 2 solves T(2..5): 5.5 over 2, d 3.5 against v2 → pass → holdout → active_changed, skipped.
  - After `activate(3)`, 5.5 − 4 = 1.5, the continue bar exactly, asserted as `SEQUENTIAL.continue2 === 5.5 - 4` as before.
  - Run 3 solves nothing: 1 + 4 × 2/3 + 1/3 = 4.0 over 3, d 0 → refused, with no holdout again.
  - The path is the same as before: pass, skip, re-activate, continue on the bar, one train run, refused.
- Comment-only edits in passing tests: the re-judge "v1 first" comment ("d 2, the run-3 bar exactly") and the first active_changed
  comment ("d 1 under the run-3 bar").

## 3. Comments

- server/src/cli/e2e-strategy-fixture.ts lines 15 and 34: "the third-run bar, from the contract" replaces "5/3". The numbers still hold:
  12 − 11 = 1 < pass3 = 2. I edited no other server file.
- evolve/runner/calibrate.ts:
  - line 22, the fixed list's (a) is now "step 12's install bars" (was "the install's");
  - line 40, the float-miss example is now `26/3 - 20/3 < 2` (was `26/3 - 7 < 5/3`).
  These are comment-only; the controller's lines are untouched.
- I left as is the `barText` format examples ("+2.5", "+1.67") in calibrate.ts and in the contract's `evolveBarText` doc. They show the
  text format and do not claim to be the install bars. The contract is the controller's.

## Concerns

1. **The removed typed-bar pin** in population.test.ts. It is replaced by a check that each case sits on the bars, in sixths, taken from
   `SEQUENTIAL`. barText's formatting is still pinned by calibrate.test.ts's "barText builds the bars as text" and by the contract
   mirror test.
2. **A later bar change.** The run-2/run-3 tests in calibrate.test.ts and the population d-check follow `SEQUENTIAL`. The
   selfimprove.test.ts scenarios are task fixtures and cannot follow it: each asserts its own place on the bars, so a later change fails
   them with a clear message.
