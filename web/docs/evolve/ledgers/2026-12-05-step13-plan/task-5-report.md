# Task 5 report (S13-R5 calibration)

Status: DONE. Commit 3c9a9608 "evolve(13): S13-R5 calibration: per-task runs, the +0.15 power bound, set (e) and the chooser's order" (only calibrate.ts and calibrate.test.ts).

## Implemented (evolve/runner/calibrate.ts)
- BAR_SETS[0] is a literal (deepEqual, not strictEqual to SEQUENTIAL); BAR_SETS[4] = (e) {go 1, continue2 3/2, pass2 2, pass3 3/2}; comment says (b)-(d) stricter, (e) looser.
- Calibration.runsPerRate?: parsed (same length as rates, integers >= 1, else throws); added to the allowed keys; known(i) uses runsPerRate[i] ?? runs.
- CALIBRATION_BOUNDS.betterPass15 = 0.5; boundsMet untouched.
- powerMet(tables): failing '+0.15 per task' texts in boundsMet's format.
- chooseIndex(tables) (new pure export, so the order is testable on synthetic tables): first set meeting boundsMet and powerMet, else first meeting boundsMet, else pickBars over tables.slice(0,4). chooseBars simulates sets in order, stops at the first meeting both, returns failed = [...boundsMet, ...powerMet]. pickBars unchanged. The script label now 'abcde'.

## TDD
RED: `cd evolve/runner && node --test --experimental-strip-types calibrate.test.ts` -> SyntaxError: './calibrate.ts' does not provide an export named 'powerMet' (then chooseIndex); the changed pins (BAR_SETS, bounds) would also fail.
GREEN: same command -> tests 31, pass 31, fail 0.
Full runner suite: 811 tests, 810 pass, 1 fail: bench.test.ts "step 12 (S12-R5): parseTaskSet accepts version 3 ... version 4 refuses" -- not mine; bench.ts/bench.test.ts are modified by another task in the same tree (version 4 work).

## Existing tests changed
- Constants pin: BAR_SETS has 5 entries, [0] deepEqual and notStrictEqual SEQUENTIAL; bounds pin has betterPass15.
- Fallback test: its re-derivation uses BAR_SETS.slice(0,4) (pickBars never sees (e)); failed expectation includes powerMet.
- chooseBars on calibration.json: see concern 1. Committed calibration.json unchanged; its parse pin, boundsMet-with-(a) test and 100k-draw pins pass unchanged.

## Self-review
Diff limited to the two files. Synthetic fixtures only, no task ids. Fallback expected index still [0, 2] on the two synthetic calibrations.

## Concerns
1. On the committed calibration.json, (a) fails powerMet ("+0.15 per task" passes 32.6% A/A, 30.2% re-judged), and (e) does not meet every bound, so chooseBars still returns index 0 but `failed` now lists those two power texts. The old assertion `failed == []` was changed to `failed == powerMet(FULL)`, per design ("reported, not asserted"). The controller will see this output in exit check 5.
2. The runsPerRate test uses a runs:1 object passed straight to simulate (parseCalibration needs runs >= 2), to show 2/3 over 3 results is varying where the global count would make it constant.
