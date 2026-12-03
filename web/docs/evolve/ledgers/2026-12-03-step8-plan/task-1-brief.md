### Task 1: the calibration module and file (wave 1)

**Files:**
- Create: `evolve/runner/calibrate.ts`, `evolve/runner/calibrate.test.ts`, `evolve/bench/calibration.json` (the exact content in
  Global constraints)
- Modify: `shared/contracts/src/evolve-loop.ts` (one constant)

**Interfaces:**
- Consumes: nothing from the runner (`calibrate.ts` imports only `node:` modules; `population.ts` imports it, never the reverse).
- Produces:
  - `SEQUENTIAL = { go: 1, pass2: 2, continue2: 1, pass3: 4 / 3 } as const`
  - `type SeqStep = 'refuse' | 'continue' | 'pass'`
  - `sequentialStep(k: 1 | 2 | 3, d: number): SeqStep` — k 1: `d < go` → refuse, else continue; k 2: `d ≥ pass2` → pass,
    `d < continue2` → refuse, else continue; k 3: `d ≥ pass3` → pass, else refuse. Compared in sixths (Global constraints).
  - `repeatSubset<K>(ids: readonly K[], known: (id: K) => { solved: number; of: number }, first: (id: K) => boolean): K[]` (§5.3,
    in `ids` order): a task is in when `of === 0` (nothing known), or `0 < solved < of` (it varied), or `solved === 0 && first(id)`
    or `solved === of && !first(id)` (run 1 broke a constant).
  - `type Calibration = { benchBase: string; runs: number; rates: number[]; minutesPerTask: number }`;
    `parseCalibration(v: unknown): Calibration` (throws on: an unknown key, a benchBase that is not 40-hex, `runs` not an integer
    ≥ 2, a rate outside 0..1, rates not sorted ascending, `minutesPerTask` not > 0); `CALIBRATION_FILE = new URL('../bench/calibration.json', import.meta.url)`.
  - `CALIBRATION_SEED = 20261203`, `CALIBRATION_DRAWS = 100_000`, `CALIBRATION_HOLDOUT_TASKS = 6`; `mulberry32(seed: number): () => number`.
  - `CHILDREN: readonly { name: string; shift: number; novel: number }[]` in this order: `1 task worse` (−1, 0), `the same` (0, 0),
    `1 task better` (1, 0), `2 tasks better` (2, 0), `solves 1 task nobody solved` (0, 1), `solves 2 tasks nobody solved` (0, 2).
  - `childRates(rates: readonly number[], c: { shift: number; novel: number }): number[]` (S8-R12: every varying rate `0 < r < 1`
    moves by `0.15 × shift`, clamped to 0..1; the first `novel` rates equal to 0 become 0.8).
  - `type CalibrationRow = { child: string; pass: number; second: number; third: number; trainMinutes: number; cycleMinutes: number }`
    (shares 0..1, minutes per cycle).
  - `simulate(cal: Calibration, child: readonly number[], o?: { draws?: number; seed?: number; holdoutTasks?: number }): Omit<CalibrationRow, 'child'>`;
    `calibrationTable(cal: Calibration, o?: { draws?: number; seed?: number }): CalibrationRow[]` (one row per `CHILDREN`, each
    row with its own `mulberry32(seed)`); `tableMarkdown(cal: Calibration, rows: CalibrationRow[], o: { draws: number; seed: number }): string`.
  - Run as a script (`process.argv[1]` resolves to this file, via `pathToFileURL`): reads `CALIBRATION_FILE`, prints
    `tableMarkdown` for `calibrationTable(cal)`. Command: `node evolve/runner/calibrate.ts`.
  - Contracts: `EVOLVE_SEQUENTIAL_PASS3 = 4 / 3` (display only: the card's "saturated" note; `SEQUENTIAL` is the source).
- The model (S8-R12; the signature leaves it open), one draw: the active's two runs and the child's run 1 are drawn per task
  (`rand() < rate`); `activeMean = (a + b) / 2`; `d1 = Σ child run 1 − activeMean`. Run 1 covers all tasks (no racing: racing is not
  modelled, it can only lower minutes). The subset is `repeatSubset(indexes, i => ({ solved: round(base[i] × runs), of: runs }), i => run1[i])`
  over the **recorded** rates (constant = rate 0 or 1). Runs 2 and 3 draw the subset tasks with the child's rates; the child's
  mean per task is the share over the runs that included it. Train minutes = tasks run × `minutesPerTask`; cycle minutes add
  `holdoutTasks × minutesPerTask` when the train part passes.

- [ ] **Step 1: write the failing tests** in `calibrate.test.ts`:
  - `the constants are the design's`: `assert.deepEqual(SEQUENTIAL, { go: 1, pass2: 2, continue2: 1, pass3: 4 / 3 })`;
    `assert.equal(EVOLVE_SEQUENTIAL_PASS3, SEQUENTIAL.pass3)` (import from `../../shared/contracts/src/evolve-loop.ts`).
  - `sequentialStep: run 1`: `5 / 6 → refuse`, `1 → continue`, `5 → continue`. `run 2`: `2 → pass`, `11 / 6 → continue`, `1 → continue`,
    `5 / 6 → refuse`. `run 3`: `4 / 3 → pass`, `19 / 3 - 5 → pass` (Review Focus: the float is under 4/3), `20.5 / 3 - 5.5 → pass`,
    `7 / 6 → refuse`. (On-grid values only: an off-grid `d` is rounded to the nearest sixth by design.)
  - `repeatSubset: varying tasks and broken constants`: ids `['a','b','c','d','e']`, known `a 2/2, b 1/2, c 0/2, d 0/2, e 2/2`,
    first `a ✓ b ✗ c ✓ d ✗ e ✗` → `['b', 'c', 'e']`; `nothing known → every task` (all `of 0` → all ids); `no varying task and
    nothing broken → []`.
  - `the committed file is the controller's`: `assert.deepEqual(parseCalibration(JSON.parse(readFileSync(CALIBRATION_FILE))), <the
    Global constraints object>)`; `parseCalibration refuses task ids and bad shapes`: `{ ...good, tasks: ['t1'] }`, an unsorted
    `rates`, a rate `1.2`, `runs: 1` each throw.
  - `the calibration is for the current task set (S8-R8)`: `calibration.json`'s `benchBase` equals `evolve/bench/tasks.json`'s, and
    `CALIBRATION_HOLDOUT_TASKS` equals its holdout task count (a rebuild without a recalibration fails here).
  - `childRates`: `childRates(r, { shift: 2, novel: 0 })` turns 0.5 into 0.8 and 5/6 into 1 (clamped) and keeps 0 and 1;
    `{ shift: -1 }` turns 1/6 into `1/6 − 0.15` (±1e-12); `{ novel: 2 }` makes exactly the first two 0s 0.8.
  - `mulberry32 is deterministic and in [0, 1)`: two generators of seed 7 give the same first 5 numbers; 1000 draws all in [0, 1).
  - `the table is deterministic`: `calibrationTable(cal, { draws: 2000 })` twice → `deepEqual`.
  - `the exit bounds hold (100 000 draws, the fixed seed)` (exit check 1): rows of `calibrationTable(cal)`; `1 task worse`.pass ≤ 0.02;
    `2 tasks better`.pass ≥ 0.60; every row's `trainMinutes` ≤ 40; every row `third ≤ second ≤ 1`.
- [ ] **Step 2:** `node --test evolve/runner/calibrate.test.ts` fails (module missing).
- [ ] **Step 3: implement** the module, the file and the contracts constant (signatures above).
- [ ] **Step 4:** the tests pass. Then `node evolve/runner/calibrate.ts` and compare its pass column with the reference (Global
  constraints): every row within 3 points. A row further off while the bounds hold means a modelling difference: stop and
  report to the controller with both tables; do not tune the model or the constants.
- [ ] **Step 5: commit** `evolve(8): calibrate.ts, the sequential rule and its seeded simulation; calibration.json`.

