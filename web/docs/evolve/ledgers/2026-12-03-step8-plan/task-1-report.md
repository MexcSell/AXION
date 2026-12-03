# Task 1 report: calibrate.ts (step 8)

Status: DONE_WITH_CONCERNS. Commit e7320502 `evolve(8): calibrate.ts, the sequential rule and its seeded simulation; calibration.json`.

## Implemented
- `evolve/runner/calibrate.ts`: SEQUENTIAL, SeqStep, sequentialStep (sixths), repeatSubset, Calibration/parseCalibration/CALIBRATION_FILE,
  CALIBRATION_SEED/DRAWS/HOLDOUT_TASKS, mulberry32, CHILDREN, childRates, CalibrationRow, simulate, calibrationTable, tableMarkdown, script entry.
  Imports only `node:` modules.
- `evolve/runner/calibrate.test.ts`: 14 tests, all the brief's cases.
- `evolve/bench/calibration.json`: exact Global-constraints content.
- `shared/contracts/src/evolve-loop.ts`: `EVOLVE_SEQUENTIAL_PASS3 = 4 / 3`.

## TDD
- RED: `node --test evolve/runner/calibrate.test.ts` -> `ERR_MODULE_NOT_FOUND ... calibrate.ts imported from calibrate.test.ts`.
- GREEN: same command -> `tests 14, pass 14, fail 0`.
- `node --test evolve/runner/*.test.ts` -> tests 650, pass 650, fail 0. `npx tsc --noEmit -p .` in server/ -> exit 0, no output.

## Table (100 000 draws, seed 20261203, sixths comparison) next to the reference (train pass share)
| child | seeded pass | reference | diff | needs run 2 | needs run 3 | train min | cycle min |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 task worse | 1.6% | 1.2% | +0.4 | 10.6% | 3.6% | 24.6 | 24.8 |
| the same | 11.6% | 9.9% | +1.7 | 31.0% | 13.6% | 28.1 | 29.3 |
| 1 task better | 38.9% | 35% | +3.9 | 59.0% | 23.4% | 32.5 | 36.3 |
| 2 tasks better | 71.4% | 68% | +3.4 | 82.2% | 21.1% | 34.9 | 41.9 |
| solves 1 nobody solved | 29.2% | 26% | +3.2 | 51.3% | 20.5% | 32.3 | 35.2 |
| solves 2 nobody solved | 52.0% | 49% | +3.0 | 70.7% | 22.1% | 36.2 | 41.4 |

Bounds hold (worse-by-1 1.6% <= 2%, +2 tasks 71.4% >= 60%, train minutes 24.6-36.2 <= 40, third <= second <= 1). Minutes sit inside the reference's 25-36.

## Concern: three rows are more than 3 points above the reference
The difference is not seed noise (about 0.15 points at 100 000 draws). Diagnosis: the reference passes' pattern looks like raw float comparison
at the bars, which is the bug the plan's "Threshold arithmetic" note describes (`19/3 - 5 >= 4/3` is false). I confirmed this with a scratch copy
of the module (in the scratchpad, not committed) that replaces `Math.round(6 * x)` by `6 * x`: it gives 1.3 / 10.2 / 36.0 / 68.3 / 26.9 / 49.8 %,
within 1 point of the reference on every row. So the committed (sixths) numbers are the correct ones for the rule as designed, and the reference
undercounted passes. Per the brief I did not tune anything; the controller should decide whether to accept the higher numbers (they make the
rule slightly more permissive than the reference table suggested; the worse-by-1 false-pass rate is still 1.6%).

## Self-review
- Tests check behaviour (bars on grid, float trap, subset cases, file shape, S8-R8 coupling, bounds). Output pristine.
- No task ids or per-task results leave `simulate`; rates only. Subset is computed once from run 1 and reused for runs 2 and 3.
- Empty subset: runs 2 and 3 add nothing (d unchanged); the step logic still applies, as the brief's model reads.
- Only my four files were staged/committed.

## Fix: server tsc (controller request)
- Change: `calibrate.ts` line 109: `const solved: number[] = run1.map(...)` (was inferred `(0|1)[]`; it accumulates counts). No behaviour change.
- `cd server && npx tsc --noEmit -p .` -> the calibrate.ts error is gone; only population.ts(408,39) and (409,40) remain (later task, ignored).
- `node --test evolve/runner/calibrate.test.ts` -> tests 14, pass 14, fail 0.
- Note: my earlier "tsc exit 0" was a pipe exit code (`| tail`), not tsc's; that error was present then.
- Commit: see git log, `evolve(8): calibrate.ts: the per-task counts are number[] (server tsc)`.
