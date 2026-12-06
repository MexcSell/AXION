### Task 2: the runner's bench: the reserve source, `screen`, version 4 (S13-R2, S13-R4 format)

**Files:**
- Modify:
  - `evolve/runner/bench.ts` (`BENCH_PURPOSES`, `SELF_IMPROVE_PURPOSES`, `BenchTaskSet.version`, `parseTaskSet`, `BenchRunOptions`, `benchRun`);
  - `evolve/runner/loop.ts` (`RunnerEffects.benchReserve`, `missions.benchTaskCounts`, the config type's `screening?: boolean`);
  - `evolve/runner/effects.ts` (reader and option `reserveFile?: string | URL`, default `../bench/reserve.json`; the CLI wrapper with a strict validator; the config validator accepts `screening`).
- Test: `bench.test.ts`, `effects.test.ts`, and the shared fake effects.

**Interfaces:** Produces:
- `BenchPurpose` includes `'screen'`.
- `BenchTaskSet.version?: 2 | 3 | 4`. `parseTaskSet` accepts 4, with the error text `version is not 1, 2, 3 or 4`.
- `BenchRunOptions.source?: 'reserve'`.
- `fx.benchReserve(): Promise<unknown | null>` (null = no file).
- `fx.missions.benchTaskCounts(q: {benchBase: string; purpose: BenchPurpose}): Promise<{tasks: {taskId: string; solved: number; of: number}[]; seconds: number}>`.
- `RESERVE_UNUSABLE = 'the reserve (reserve.json) cannot be read or parsed'` (exported).

- [ ] **Step 1: failing tests (`bench.test.ts`):**
  - Which runs may use the reserve:
    - a `screen` run without `source: 'reserve'` → error `a screening run takes the reserve`;
    - `source: 'reserve'` with another purpose → error `the reserve is only for a screening run`;
    - a `screen` run without `tasks` → error `a screening run takes a task subset`.
  - A `screen` run with `source: 'reserve'` and 2 reserve ids:
    - its start reason is `2 tasks on <reserve base 12 hex>`;
    - `benchStart` gets the reserve's `benchBase`;
    - `benchPrepare` gets the drop union of the reserve's and `tasks.json`'s `benchDropList`;
    - no manual-cap read.
  - An unusable reserve → error `RESERVE_UNUSABLE`, with no run row.
  - The self-improvement switch off → a `screen` run stops between tasks.
  - `parseTaskSet` accepts `version: 4` and keeps it.
- [ ] **Step 2: failing tests (`effects.test.ts`):** the `benchTaskCounts` validator refuses solved > of, a bad task id or a negative value. `benchReserve` returns null for a missing file.
- [ ] **Step 3:** run the tests and see them fail.
- [ ] **Step 4: implement.** Widen the S8-R15 subset check to `repeat | rejudge | screen`.
- [ ] **Step 5:** the full runner suite and `cd evolve/runner && npx tsc --noEmit -p .` (if present) pass.
- [ ] **Step 6: commit by path.** Message: `evolve(13): S13-R2 the bench takes the reserve for screen runs (drop union), version 4 parses`

