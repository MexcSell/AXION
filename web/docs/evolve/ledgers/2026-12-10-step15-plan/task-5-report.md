# Task 5 report: F3, the calibration (S15-R5)

Status: DONE. Branch s15-t5, worktree /home/luca/AXION-s15-t5.

Files: evolve/runner/steps/f3-calibrate.ts (replaced), f3-calibrate.test.ts (new), fixtures/b14-runs.json (the controller's fixture, committed),
evolve/bench/calibration.json (rewritten with calibrationText: `1.0` became `1`, values unchanged), steps/command.test.ts (see below).

Design points
- `calibrationFrom`, `calibrationText`, `run` as in the brief. Definitions follow calib-b14.py. minutesPerTask is computed as sum/(n*tasks)/60 (python's order); it equals the committed value bit for bit.
- `run` has an OPTIONAL fifth parameter `deps: { root?, stepsDir? }` (tests pass temp dirs; command.ts calls with four arguments and gets installedRoot() and <AXION_GUARD_ROOT or /srv/axion-evolve>/steps). The 4-argument call still type-checks.
- Order: argument parse (exit 2, no CLI call) -> stepState (no step: exit 1, no event, as there is no step number) -> no frozen rules: exit 1 + one refusal event -> checkPins mismatch: exit 1 + one event (summary {refused, reason, pinsDiffer: count}), stepTrainRuns not called -> fewer than n runs: exit 1 + one event, no file -> compute, simulate, write <stepsDir>/<step>/calibration.json (dir 0700, file 0600), one F3 event, exit 0.
- Event summary (24 keys): runs, constant, minutesPerTask, disagreementSame/SamePairs/Cross/CrossPairs/Luck, varianceObserved/varianceLuck, rates, chooserIndex, installedIndex, failed (count), and set<A..E>_<aa|rejudged> = [pass(-0.15), pass(same), pass(+0.15), pass(+0.30), same's train minutes]. Numbers unrounded. textMd (scrubbed) has the table, both disagreement and variance lines, the chosen/installed set and the failed lines.
- All five sets x both shapes are simulated and `chooseIndex` runs over the full list; this equals `chooseBars` (which stops at the first set meeting every bound). The reproduction test asserts `chooseBars` on the fixture's calibration gives index 0 and failed = [...boundsMet(FULL), ...powerMet(FULL)] (4 lines); the run test asserts chooserIndex 0, failed 4, and the textMd lines (two +0.30, two +0.15).
- The written text is read back through parseCalibration before the file is written.
- The disagreement mean over no pairs is 0 (the pair count says so).

Tests: f3-calibrate.test.ts (6 tests: synthetic 4x3 hand-computed, canonical bytes, reproduction, argument refusals, pin/no-rules/no-step/too-few-runs refusals, full success on the fixture with file bytes equal to the committed file, mode 0600, one event). Full runner suite: 881 pass, 0 fail (calibrate.test.ts passes on the rewritten file). `cd server && npx tsc --noEmit -p .`: clean. No server DB tests touched. git grep found no other reader or pin of calibration.json outside calibrate.ts/calibrate.test.ts and docs.

Merge conflict warning: I edited steps/command.test.ts line 53/63 (the "run F3 reaches the stub" test): F3 removed from the stub loop (now F2, F4, F5, F6), test name changed, plus one assertion that `run F3 x` exits 2. Every wave-3 task will touch that same loop line; expect a conflict there, resolved by removing each task's function from the loop.

Concerns: none. The run is slow-ish (about 6 s for the simulation, 10 tables at 100 000 draws).

## Polish round

Applied the controller's rulings:
1. The event no longer carries `rates`; it carries counts `always` (rate 1), `never` (rate 0), `mid` (0.2..0.85 inclusive), `other`. calibration.json keeps its array.
2. `binding: n === rules.calibration.trainRuns` added (tested true and false).
3. Fixture: strategyVersion is a number in `stepTrainRuns` (not a string); the math only uses equality, so the values are relabelled 1..15 in order of first appearance (grouping preserved: 1 same-strategy pair, 119 cross). Tests green.
4. M1: the file is still written first, but removed if the event is refused or throws; tested (refused event leaves no file).
5. M3: the run test asserts set (a)'s figures at one decimal (0.2/2.9/28.4 with 23.3; 0.1/1.9/26.6 with 22.8) and that the textMd failed lines deep-equal `chooseBars(committed()).failed`.
6. M5: refuses with one event ("the step is not frozen") unless step.state is 'frozen' (the brief names no other allowed state; step-state returns only draft or frozen). Tested with a draft.
Also fixed M4 (temp dir leak in the test). Left M2, M6, M7. command.test.ts untouched this round.
Tests: f3-calibrate.test.ts + calibrate.test.ts 40/40 pass; full runner suite and server tsc --noEmit clean.
