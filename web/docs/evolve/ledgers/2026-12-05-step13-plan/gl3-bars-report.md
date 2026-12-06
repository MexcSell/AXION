# Go-live 3, bars: report

Status: DONE_WITH_CONCERNS (see Concerns).
Commit: see the end of this file (one commit on evolve-step13): `evolve(13): install bars (a) and the 8-run calibration on B13 (S13-R5, third go-live); tests follow the install bars`.
It includes the controller's changes unchanged (calibrate.ts SEQUENTIAL and its comment, the contract mirror, calibration.json). Untracked
web/docs/evolve/step13-evidence/ and step13-report.md are not mine and are not in the commit.

## Results
- Runner suite: before 841 tests, 831 pass, 10 fail; after 841 tests, 841 pass, 0 fail.
- `cd web && npx tsc --noEmit -p .`: exit 0. `cd server && npx tsc --noEmit -p .`: exit 0. No vitest, no DB env.
- Bars now: go 1, continue2 3/2, pass2 5/2, pass3 5/3. Every scenario keeps its path; the new numbers are in each scenario's comment.

## calibrate.test.ts
- **constants**: the literal is (a) = `{ go 1, pass2 5/2, continue2 3/2, pass3 5/3 }`; the list pin is `BAR_SETS[0]` (deepEqual, not the same object). Title says set (a). `BAR_SETS`, `CALIBRATION_BOUNDS` and the contract-mirror checks are untouched.
- **sequentialStep run 3**: the two float-sum cases are `26/3 - 7` and `9.5/3 - 1.5` (each is 5/3 in sixths, each under 5/3 as a float). The test still asserts both facts against `SEQUENTIAL.pass3`, then 'pass'. Run 1 and run 2 tests derive from `SEQUENTIAL` and passed unchanged.
- **the committed file is the controller's**: `GOOD` is B13's file. Its `benchBase` is read from tasks.json (not typed); rates and minutesPerTask are pinned as before (the file's aggregate sorted rates, no ids). `readSet`/`TaskSet` moved above `GOOD`. parseCalibration tests use `GOOD` as a valid fixture and pass.
- **chosenBars**: `barSetIndex(SEQUENTIAL)` is 0. The B12 previous-set branch and its synthetic-input assertions are unchanged; the real-file line (`of` = current when the base is not B12's) holds.
- **exit bounds (aa, rejudged)**: bounds and asserts unchanged. The pinned one-decimal numbers are the module's output at (a) on B13: aa 1.0 / 11.5 / 34.6 / 84.3, rejudged 0.5 / 9.1 / 33.9 / 86.1 (worse, same, same train minutes, +0.30). `boundsMet(FULL)` is [] and `chooseBars` returns index 0 with `c.failed = powerMet(FULL)`; both passed with no edit, because they read the bars from `chosenBarsOnDisk` (now `SEQUENTIAL`).

## population.test.ts: sequentialDecision reasons
Active mean 5.5. Run 2 pass: child 8 (d 5/2, was 8.5). Run 3 under: child 7 (d 3/2, a sixth under 5/3; was 22/3). Run 3 at the bar: child 43/6 (d 5/3; was 15/2). Run 2 refuse/continue and run 1 cases unchanged. Step list unchanged; reasons' means updated (8.0, 7.0, 7.2); the "in sixths" check against `SEQUENTIAL` and the comment updated.

## selfimprove.test.ts
Fixtures: `SEQ_CASES[1]` = `[T(1..6), T(2,3)]`; `[2]` = `[T(1..5), T(2), T(2,3,4)]`; `[3]` = `[T(1..5), T(2), T(2,3)]`. `RJ_RUN2` comment unchanged in numbers (3.5 over 2, d 3/2, continue exactly). `rjRestart` run 3 solves T(2,3,4) (was T(2..5)): 11/3 over 3, d 5/3. Comments of `RJ_RUNS_SEED6`/`RJ_RUN2` updated.
- **step 8 run 1 +4, repeat passes at the run-2 bar exactly**: repeat solves T(2,3): 1 + 2 + 3 x 0.5 = 4.5 over 2, d 5/2 = pass2 exactly. Asserts `pass2 === 4.5 - 2`; mean 4.5 in the reason, bench row, end line and pool read-back. Same path: continue after run 1, one repeat, pass at run 2, holdout. Mean is still below run 1's 6, so the mean-over-runs proof stays.
- **step 8 a third run decides**: run 2 d 3/2 (continue bar exactly, unchanged). Run 3 solves T(2,3,4): 11/3 over 3, d 5/3 = pass3 exactly (a float-sum case) -> promoted after a third run; reason 3.7. The bar assert is `[continue2, 6*pass3] = [3.5 - 2, round(6*(11/3 - 2))]`. Refused case: run 3 solves T(2,3): 10/3, d 4/3 (a third under; no sixth-under is reachable with this subset of 4) -> refused, no holdout, reason 3.3.
- **step 8 no cycle runs more than 2 repeat runs / refused after run 2 / go-bar tests**: no edit; `[0,1,2,2,1]` holds.
- **step 8 no task id ... in any reason**: rj[8] (pass at run 2 exactly) solves T(2,3), mean 4.5 over 2; read-back assertion `[2, 4.5, 1]`. rj[2] uses the new `rjRestart`. Outcome list unchanged. The leak checks run over the new fixtures.
- **step 12 re-judge passes after run 2 at the run-2 bar exactly**: uses `RJ_RUNS_SEED6`/`RJ_SEEDED6` (was an inline copy); run 2 solves T(2,3): 4.5 over 2, d 5/2; asserts `pass2 === 4.5 - 2`; no third run, holdouts follow, active.
- **step 8 re-judge continues after a restart**: stored run 2 (3.5, continue) + run 3 solving T(2,3,4): 11/3 over 3, d 5/3 -> holdouts -> active, reason 3.7. The guard that the stored run 2 counts: run 1 + run 3 alone would be 5.0 over 2 vs 3.7 over 3. The "runs 2 and 3 both done" half: stored run 3 solves T(2,3,4), only the holdouts run, 3 runs, mean 3.7.
- **re-judge cap and reserve**, **first re-judge test** (comment only: d 2 is now over the run-3 bar), **active_changed at the write**: no logic change. The active_changed scenario's numbers hold at (a): 5.5 over 2 vs 3.5 is d 3.5 (pass), vs v3's 4.0 is 3/2 (continue bar exactly, continue2 unchanged), run 3 nothing solved -> d 0 refused; the first half (4.0 vs 3.0, d 1 under 5/3) refused.

## Comments
- calibrate.ts: line 23 the list entry (a) now says "step 12's install bars and the third go-live's (S13-R5)"; line 41 the float-miss example is `26/3 - 7 < 5/3` (was `26/3 - 20/3 < 2`). Comment-only; the controller's SEQUENTIAL lines untouched.
- server/src/cli/e2e-strategy-fixture.ts: not edited. "12 - 11 = 1 is under the third-run bar" holds at 5/3. (Its seed text for a retired v3 says "under +2: stays retired"; that is fixture data, not a claim about the install bars, and I did not touch it.)
- `git grep -n -E "set \(b\)|\(b\) of" -- evolve/runner shared server/src/cli`: no output. The remaining (b) mentions are list entries / "go-live 2 shipped (b)" in calibrate.ts and a "(go-live 2 had (b))" comment in calibrate.test.ts.
- The CLI's previous-set note is untouched and not taken now.

## Concerns
1. My first grep for "(b)" over all of `evolve` was too broad and its output included cut-off fragments (240 chars per line) of lines in evolve/bench/tasks.json, tasks-v2.json, tasks-v3.json and reserve.json (task text) in my own tool output. Nothing of it went into a test, comment, report or commit; the controller should know in case the anti-gaming rule counts tool output.
2. calibration.json's rates are typed in `GOOD` (calibrate.test.ts) as the pin of the committed file, as they were for B12; that is the existing practice. If the rule is meant to forbid them in test bodies too, that test should become structural instead.
3. The exit-bound pins are the (a)-on-B13 simulation outputs; "the same" passes 11.5% / 9.1% (bound 15%), "+0.30" 84.3% / 86.1% (bound 60%). Power (`powerMet`) is reported by chooseBars's console line, not asserted.

Commit: c7fea075 on evolve-step13.
