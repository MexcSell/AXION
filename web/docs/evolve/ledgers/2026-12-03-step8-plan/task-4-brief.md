### Task 4: runner plumbing: purposes, the task subset, the CLI wrappers (wave 2b: after T3)

**Files:**
- Modify: `evolve/runner/bench.ts`, `evolve/runner/bench.test.ts`, `evolve/runner/effects.ts`, `evolve/runner/effects.test.ts`,
  `evolve/runner/loop.ts` (types), `evolve/runner/oneoff.ts` (types only), `evolve/runner/selfimprove.ts` (types only),
  `server/test/evolve2-runner-bodies.test.ts` (its `MissionCli`: `benchUsage` returns `rejudgeSeconds`; a `strategyRejudge` like `strategyDecide`)

**Interfaces:**
- Consumes: T3's CLI shapes (by contract; no import).
- Produces:
  - `bench.ts`: `BenchPurpose = 'cycle' | 'manual' | 'aa' | 'seed' | 'repeat' | 'rejudge'`; `SELF_IMPROVE_PURPOSES = ['cycle', 'aa', 'seed', 'repeat', 'rejudge']`;
    `BenchRunOptions.tasks?: string[]` (S8-R15): only with split `train` and purpose `repeat` or `rejudge`; the run covers exactly
    those tasks of the split (`total` = the subset size). Before any `bench-start` (`error`, no run row): a subset with any other
    purpose or split, an empty subset, or an id not in the split (the error text says so without naming the id). A subset run's
    own start, per-task and end lines (`stopped before <task>` included) are the bench's own lines, as today; no cycle or
    population reason ever copies them.
  - `loop.ts`: `CliConfig.sequential?: boolean`; `HistoryEntry` gains `runs?: number; mean?: number; repeatRuns?: number` (comment:
    a `population` line `rejudge`/`rejudge-ended`, and a `self-improve` end line's repeat runs).
  - `oneoff.ts`: `PopulationMember` gains `runs: number | null; meanSolved: number | null; rejudgedAt: string | null; rejudgeReason: string | null`;
    `PopulationSetBody` gains `runs?: number; meanSolved?: number`; `PopulationCli.benchUsage` answers
    `{ weekSeconds: number; oneOffSeconds: number; rejudgeSeconds: number }`; `PopulationCli.strategyRejudge(r: RejudgeBody): Promise<WriteResult>`
    with `type RejudgeBody = { version: number; benchBase: string; againstVersion: number; outcome: 'active' | 'refused'; reason: string; bench: StrategyBench }`.
  - `selfimprove.ts`: `StrategyBench` gains `runs?: number; meanSolved?: number; againstMean?: number`; `AggScore` gains
    `runs?: number; mean?: number`.
  - `effects.ts`: `config` passes `sequential: true` only when the CLI says so; `benchUsage` requires `rejudgeSeconds` (an
    integer ≥ 0; it is read only on a `sequential` image); `populationSet` and `strategyDecide` send `runs`/`meanSolved`/`againstMean`
    only when given (field by field, as `againstVersion`); `strategyRejudge` sends the body (bench field by field) and maps exit 1
    refusals to `{ ok: false }`; `populationMembersOf` reads the four new fields (absent → null).
- [ ] **Step 1: failing tests:**
  - `bench.test.ts`: `a task subset runs only those train tasks; the run's total is the subset size` (purpose `repeat`, 2 of 3
    train tasks: `bench-end` total 2, two per-task lines); `a subset is refused before bench-start for purpose cycle, for split
    holdout, when empty, or with an unknown id` (no `benchStart` call; the error text contains no task id);
    `repeat and rejudge stop like cycle when self-improvement is off`.
  - `effects.test.ts`: `config passes sequential: true`; `bench-usage needs rejudgeSeconds` (`{weekSeconds, oneOffSeconds}` alone
    throws); `strategy-rejudge sends the body and maps exit 1 refusals`; `population-set and strategy-decide send runs, meanSolved
    and againstMean only when given`; `population-list reads runs, meanSolved, rejudgedAt and rejudgeReason (absent → null)`. Edit
    the step 7 test `mission CLI step 7 (Task 4a)…` so its `bench-usage` stub and expectation carry `rejudgeSeconds`.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `node --test evolve/runner/*.test.ts`; `npx tsc --noEmit -p .` in `server/`.
- [ ] **Step 5: commit** `evolve(8): runner plumbing: purposes repeat and rejudge, the task subset, the CLI wrappers`.

