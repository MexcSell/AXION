### Task 4: the pool from a build, and screening from it (S16-R3, R6); wave 3

**Files:**
- Modify:
  - `evolve/bench/build-tasks.ts` (`--qualified-only`);
  - `evolve/bench/reserve.ts` (`poolOf` and its CLI form);
  - `evolve/runner/bench.ts` (source `pool`);
  - `evolve/runner/effects.ts` (only `stepPool`, in its own block);
  - `evolve/runner/screen.ts`;
  - `evolve/runner/steps/rules.ts` (`resolvePool` and `checkPool` for a build pool; `PINNED`).
- Test:
  - `evolve/bench/reserve.test.ts`;
  - `evolve/bench/build-tasks.test.ts`;
  - `evolve/runner/screen16.test.ts`;
  - `evolve/runner/steps/rules.test.ts`.

**Interfaces:**
- Produces:

  ```ts
  export function poolOf(qualified: unknown, o: { benchBase: string; built: string }): BenchTaskSet;   // reserve.ts: version 3, all train, parseTaskSet-checked; fixed error texts
  // reserve.ts CLI: node evolve/bench/reserve.ts --pool --qualified <file> --base <40-hex> --out <file>
  // build-tasks.ts: --qualified-only (with --version 3 and --qualified-out): writes the qualified file and no tasks file; selectV3 is not run
  fx.stepPool(n: number): Promise<{ raw: unknown; sha256: string } | null>   // <root>/steps/<n>/pool.json; null when missing
  // bench.ts BenchRunOptions: source?: 'reserve' | 'pool'; step?: number   (pool: purpose screen only, reads fx.stepPool(step))
  export type BatchStatus = { batch: 'A' | 'B'; done: boolean; capped: boolean; waiting: 'daily-cap' | 'stop-limit' | null;
    unscreened: number; refused: 'pins' | 'rules' | 'pool' | null };
  export type GoverningStep = { number: number; rules: StepRules2; frozenAt: string };   // screen.ts
  export async function batchStatus(fx: RunnerEffects, step: GoverningStep, batch: 'A' | 'B'): Promise<BatchStatus>;   // screen.ts, for Task 8
  // rules.ts PINNED adds: evolve/bench/build-tasks.ts, evolve/bench/reserve.ts, evolve/runner/steps/f2-build.ts, evolve/runner/steps/plan.ts,
  //   evolve/runner/steps/unit.ts, evolve/runner/steps/f6-release.ts (select.ts is already pinned)
  ```

- **Screening rules:**
  - For a governing step with a build pool, screening uses the step pool on `build.base`.
  - It checks the file's sha against `poolFileSha256` at every chunk.
  - It is silent while the step has no pin, and it never takes step 14's reserve path for such a step.
  - The drop list is the union with the current set's.
- [ ] **Step 1: Write the failing tests.** These cover:
  - `poolOf` on a 9xx qualified fixture (all train, the base set, a duplicate id refused);
  - `--qualified-only` writes no tasks file (with the judge faked as in the existing build-tasks tests);
  - screening on a pinned build step starts a `pool` run;
  - an unpinned build step starts nothing;
  - a changed file gives `refused: 'pool'` (Review Focus 4);
  - `batchStatus`: done when every task has its results or stopped early; `capped` with `unscreened` counted when the total
    cap ends it; `waiting` on the daily cap and on the stop limit;
  - `resolvePool` on a build pool reads `pool.json`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the bench and runner tests.** Expected: PASS.
- [ ] **Step 4: Commit.** `evolve(16): the step pool (poolOf, --qualified-only, bench source pool) and batch status (S16-R3, R6)`.

