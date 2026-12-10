### Task 4: the v5 selection (S14-R4); after Task 3

**Files:**
- Modify `evolve/bench/reselect.ts`: add `selectNext` and a second CLI form. Leave `selectV4` and its CLI form as they are.
- Test: `evolve/bench/reselect.test.ts`.

**Interfaces:**
- Consumes:
  - `reserveNext`'s reserve (version 4, base R14);
  - the qualified file (the rebuilt v4 tasks come from it, by id);
  - `Counts` from `reselect.ts`;
  - `seededOrder` and `SPLIT_SEED` from `build-tasks.ts`, as `selectV4` uses them.
- Produces:

  ```ts
  export function selectNext(o: { prev: BenchTaskSet; qualified: unknown; reserve: BenchTaskSet; old: readonly BenchTaskSet[];
    counts: Counts; benchBase: string; built: string; train?: number; holdout?: number; seed?: number }):
    { set: BenchTaskSet; observedVarying: number; prevObservedVarying: number; replaced: number; prevDropped: number; holdoutFilled: number }
  ```

  The output `set` is `version: prev.version + 1`, on `o.benchBase` (B14), with `dropTests` = the qualified file's.
- CLI: `node evolve/bench/reselect.ts --next --prev <tasks-v4.json> --qualified <file> --reserve <file> --old <comma list> --counts <file> --base <40-hex> --out <file>`.
  It prints counts only.

- [ ] **Step 1: Write the failing tests** (synthetic).
  - **Train candidates:**
    - `prev`'s train tasks that are present (rebuilt) in `qualified` take that content and `prev`'s id, with their counts;
    - the reserve's tasks, with theirs.
  - **Order:** observed-varying first, by p̃(1−p̃) with p̃ = (s+1)/(n+2); then the rest; ties by `seededOrder` of the sorted
    candidate ids. A `prev` task at 14 of 14 is replaced by a reserve task at 1 of 3.
  - **Holdout:**
    - `prev`'s holdout tasks, rebuilt, in `prev`'s order;
    - a missing one is filled from unchosen reserve tasks in seeded order, skipping any task holding a train mission of `prev`,
      of any set in `old`, or of the new train (Review Focus 5);
    - fewer than 8 fillable → throws a fixed text.
  - **Counts:**
    - a candidate without counts → throws a fixed text with no id;
    - a duplicate id across `prev` train and the reserve → throws.
  - **`skipped`:** `prev`'s entries whose mission belongs to no candidate, plus one `left out: less informative` entry per mission
    of each unchosen candidate. A chosen task's missions are never in `skipped`.
  - **Results:**
    - `observedVarying`, `prevObservedVarying` (`prev`'s train tasks over the same counts), `replaced` (`prev` train tasks not in
      the new train), `prevDropped` (`prev` tasks absent from `qualified`) and `holdoutFilled` are exact on a fixture;
    - the output parses with `parseTaskSet` as version 5.
- [ ] **Step 2: Run the tests and confirm they fail.**
- [ ] **Step 3: Implement.** Reuse `selectV4`'s ranking helper if it is a function. Otherwise extract one shared function, without
  changing `selectV4`'s results; its tests must stay green unchanged.
- [ ] **Step 4: Run the bench tests.** Expected: all pass.
- [ ] **Step 5: Commit.** `evolve(14): the v5 selection (selectNext): rebuilt v4 and reserve v2 by the step 13 rule, holdout kept and filled (S14-R4)`.
