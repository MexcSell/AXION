### Task 3: the reserve-v2 transform (S14-R1 matching, S14-R2)

**Files:**
- Modify `evolve/bench/reserve.ts`: add `reserveNext` and a second CLI form. Leave `reserveOf` and its CLI form as they are.
- Test: `evolve/bench/reserve.test.ts`.

**Interfaces:**
- Produces:

  ```ts
  export function reserveNext(qualified: unknown, prev: BenchTaskSet, old: readonly BenchTaskSet[],
    o: { benchBase: string; built: string; cut: number }): { reserve: BenchTaskSet; rebuilt: number; leftOutOld: number }
  ```

  - `prev` is the current set (v4).
  - `old` is every older set and reserve (v1..v3 and `reserve-v1.json`).
  - `cut` is the step 12 build's highest candidate mission number.
  - The reserve is `version: prev.version`, on `o.benchBase` (R14), with `dropTests` = the qualified file's and `skipped: []`.
  - `rebuilt` counts the qualifying tasks whose id is in `prev`.
  - `leftOutOld` counts the tasks with no mission above `cut`.
- CLI:
  `node evolve/bench/reserve.ts --next --qualified <file> --tasks <tasks.json> --old <comma list of files> --cut <n> --base <40-hex> --out <file>`.
  It prints counts only: `{ out, tasks, rebuilt, leftOutOld }`.

- [ ] **Step 1: Write the failing tests** (synthetic qualified files; `missions` like `M-900`; synthetic ids).
  - A qualified task with a `prev` task's mission set but different `judgeTests` is not in the reserve and counts as `rebuilt`
    (Review Focus 4).
  - A stack `[prev mission, M-950]` with `cut` 940 is in the reserve.
  - A task of missions all at or below `cut` and not in `prev` is left out and counted.
  - An id present in `old` with a new mission above `cut` makes `reserveNext` throw a fixed text containing no id.
  - The output parses with `parseTaskSet`, has `version: 4`, and keeps file order.
  - A qualified file with `version` other than 3 or without `qualifying` throws a fixed text.
  - The CLI's stdout carries counts and the out path only.
- [ ] **Step 2: Run the tests and confirm they fail.**
- [ ] **Step 3: Implement.**
  - A mission's number is `Number(m.slice(2))`, and `M-` ids are validated by the existing parse.
  - A qualified task's id equal to a `prev` task's id is rebuilt.
  - Otherwise the task is kept only when some mission number is above `cut`.
  - Collisions are checked against every id in `old`.
  - The qualified file's `benchBase` is not compared with `prev`'s: they are different bases by design.
- [ ] **Step 4: Run the bench tests.** Expected: all pass.
- [ ] **Step 5: Commit.** `evolve(14): reserve v2 transform (reserveNext): rebuilt v4 tasks by mission set, new missions required, no id of an older set (S14-R1, S14-R2)`.

