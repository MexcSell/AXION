### Task 5: F3, the calibration (S15-R5); wave 3

**Files:**
- Replace the stub `evolve/runner/steps/f3-calibrate.ts`.
- Test `evolve/runner/steps/f3-calibrate.test.ts`.
- Modify `evolve/bench/calibration.json` (the canonical format, values unchanged) and `evolve/runner/calibrate.test.ts` only if
  its reading of the file needs it.

**Interfaces:**
- Consumes: `stepTrainRuns` (Task 2); `parseCalibration`, `chooseBars`, `calibrationTable`, `BAR_SETS` and `SEQUENTIAL`
  (calibrate.ts); `checkPins` (Task 3).
- Produces:

  ```ts
  export function calibrationFrom(runs: { purpose: string; strategyVersion: number; engineerSeconds: number; solved: number[] }[], base: string, n: number):
    { cal: Calibration; constant: number; disagreement: { same: number; samePairs: number; cross: number; crossPairs: number; luck: number }; variance: { observed: number; luck: number } };
  export function calibrationText(cal: Calibration): string;   // canonical: JSON.stringify({benchBase, runs, rates, minutesPerTask}) + '\n'
  export async function run(fx, args, out, err): Promise<number>;  // run F3 --base <40-hex> --n <8..32>: writes <stepsDir>/<n>/calibration.json (0600) and one F3 event
  ```

  The F3 event summary holds:
  - `runs`, `constant`, `minutesPerTask`;
  - the disagreement and variance numbers;
  - `rates` (the sorted array);
  - for each set (a)..(e) and shape: the pass shares of −0.15, the same, +0.15 and +0.30, and the same's train minutes;
  - `chooserIndex`, `installedIndex`;
  - `failed` (the count; the texts go in `textMd`).
- Definitions are the ones in `calib-b14.py` (the controller attaches it to your brief):
  - minutes per task = Σ engineer seconds / 60 / (runs × tasks);
  - same-strategy pairs = pairs of runs with equal strategy version;
  - disagreement = the mean share of tasks on which a pair differs;
  - luck = mean over tasks of 2p(1 − p);
  - variance of run totals against Σ p(1 − p).

- [ ] **Step 1: Write the failing tests.**
  - A synthetic 4-run, 3-task input gives hand-computed rates, constant count, disagreement, variance and minutes.
  - The reproduction fixture: the controller places a file at `evolve/runner/steps/fixtures/b14-runs.json`. It holds the 16
    B14 runs as `step-train-runs` returns them, with no ids. Its task columns are permuted into ascending order of their rate (ties
    in a fixed seeded order), never the task file's order, so a position cannot be mapped to a task. Every figure F3 computes is
    the same under a column permutation. `calibrationFrom(fixture, B14, 16)`
    equals the committed `calibration.json` once parsed, and `chooseBars` on it gives index 0 with the committed test's failed
    list.
  - `calibrationText` of the committed file's values equals the file's new bytes.
  - `run` refuses `--n 7` and a non-hex base.
- [ ] **Step 2: Implement.** Rewrite `calibration.json` with `calibrationText` (values unchanged).
- [ ] **Step 3: Run the new test and `calibrate.test.ts`.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): F3, the calibration as a step function; calibration.json in its canonical format (S15-R5)`.

