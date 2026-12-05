### Task 2: the builder's flow and CLI (S12-R1, S12-R2, S12-R5); after Task 1

**Files:** Modify `evolve/bench/build-tasks.ts`, `evolve/runner/bench.ts` (only the `BenchTask` type: optional `checkNames?: string[]`); Test `evolve/bench/build-tasks.test.ts`.

**Interfaces:** Consumes Task 1's functions. Produces: `BuildOptions.version?: 2 | 3`; for 3: `oldSets: BenchTaskSet[]` (v1 and v2), `history: string`, `train: number`, `holdout: number`; the written task has `checkNames: string[]` (always present in v3, possibly empty). CLI: `--version 3 --old-sets <tasks-v1.json>,<tasks-v2.json> --train 16 --holdout 8` (with `--from-went-live` and `--history`; `--max` is not allowed with `--version 3`).

Flow for version 3 (version 2 unchanged): (1) candidates as v2's `--from-went-live`; (2) the base batch run **three times** with every judge test; a judge test is kept when `true` in all three, else it is a hidden test (a task with none kept is skipped as today); (3) `checkNames` per task on the shaped reverted tree's product files (`inTree` = `git grep -F -q -e <name> <tree> -- <product paths>` restricted to `fileKind` product and outside `BENCH_DROP_PATHS` and `dropAll`); `unsafe` → skip with its reason; `dynamic` → counted, logged as a count; (4) the reverted tree run **twice**; kept only if some kept judge test is `false` in both; a `kind: 'error'` answer is retried once (same ref) before skipping; (5) near-constant: drop any task whose mission set equals one from `nearConstantMissionSets(history, v2)` with the skip reason `left out`; (6) `trainOnly` = the missions of v1's and v2's train tasks; `selectV3` with `hard` as v2; `left` → skipped `left out: more than 16 train and 8 holdout tasks qualify (the hard missions first, then the seeded shuffle)`; (7) write `version: 3`.

- [ ] **Step 1: failing tests** (with the fake `JudgeRun` the existing tests use): a judge test true, true, false on the three base runs → hidden; the reverted tree failing test A in run 1 and test B in run 2 → skipped "does not fail reliably when reverted"; an error then ok on the reverted run → kept; error twice → skipped with the Guard's text; a task with a new data name gets `checkNames` with it, and its name inside `evolve/bench/tasks.json` of the base does not count as in the tree; a near-constant v2 task's missions → skipped `left out`; a v2 train mission never in holdout; the output has `version: 3` and every task has `checkNames`; CLI: `--version 3` without `--old-sets` → usage error; `--version 3 --max 20` → usage error.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement.**
- [ ] **Step 4:** bench suite and runner suite green.
- [ ] **Step 5: commit by path.** `evolve(12): S12-R1/R2 the v3 build (stable checks, check names on the shaped tree, 16 + 8)`

