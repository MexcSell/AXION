### Task 5: the calibration: per-task runs, power bound, set (e) (S13-R5)

**Files:** Modify `evolve/runner/calibrate.ts`. Test: `evolve/runner/calibrate.test.ts`.

**Interfaces:** Produces:
- `Calibration.runsPerRate?: number[]`, parsed when present: its length equals `rates`' and each entry is an integer ≥ 1. `known(i)` uses `runsPerRate[i] ?? runs`.
- `CALIBRATION_BOUNDS.betterPass15 = 0.5`.
- `powerMet(tables): string[]`: the failing "+0.15 per task" texts, in `boundsMet`'s format. `boundsMet` is unchanged.
- `BAR_SETS[0]` is a literal and `BAR_SETS[4]` is (e).
- `chooseBars` picks the first set meeting `boundsMet` and `powerMet`, else the first meeting `boundsMet`, else `pickBars` over sets 0–3 only. It returns `failed = [...boundsMet, ...powerMet]` of the chosen set.

- [ ] **Step 1: failing tests:**
  - `BAR_SETS[0]` deep-equals `SEQUENTIAL` but `notStrictEqual`;
  - `BAR_SETS[4]` is `{go: 1, continue2: 3/2, pass2: 2, pass3: 3/2}`;
  - every bar is a multiple of 1/6;
  - `CALIBRATION_BOUNDS` deep-equals `{worsePass: 0.02, betterPass: 0.6, samePass: 0.15, sameTrainMinutes: 45, betterPass15: 0.5}`;
  - `powerMet` names a 0.49 "+0.15" row and passes 0.5;
  - `parseCalibration` refuses a `runsPerRate` of the wrong length, a 0 or a non-integer, and keeps a valid one;
  - with `runsPerRate`, a rate of 2/3 with 3 runs counts as varying in the rejudged shape;
  - `chooseBars` order, on synthetic tables where (e) alone meets power but fails "the same" → the first set meeting `boundsMet`, never (e);
  - the committed `calibration.json` still meets `boundsMet` with (a), and its pins are unchanged.
- [ ] **Step 2:** run the tests and see them fail. **Step 3:** implement, and update the `BAR_SETS` comment: (b) to (d) are stricter on "the same", and (e) is looser for power. **Step 4:** the full runner suite passes.
- [ ] **Step 5: commit by path.** Message: `evolve(13): S13-R5 calibration: per-task runs, the +0.15 power bound, set (e) and the chooser's order`

