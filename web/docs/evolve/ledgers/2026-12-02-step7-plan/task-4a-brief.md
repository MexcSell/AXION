### Task 4a: runner, bench purposes, racing, one-off work, caps (wave 2: needs T1, T2, T3)

**Files:**
- Modify: `evolve/runner/bench.ts`, `evolve/runner/bench.test.ts`, `evolve/runner/selfimprove.ts`,
  `evolve/runner/selfimprove.test.ts`, `evolve/runner/loop.ts` (types of the new CLI calls), `evolve/runner/effects.ts`
  (the CLI calls).

**Interfaces:**
- Consumes: Task 1 (`racedOut`, `mergeAA`, `flips`, `nextMargin`, `quotaCourtesy`, `budgetCheck`), Task 2's CLI.
- Produces:
  - `BenchPurpose = 'cycle' | 'manual' | 'aa' | 'seed'`; `benchStopReason` treats `aa`/`seed` like `cycle`.
  - `runBench(fx, { …, race?: { trainTotal: number; activeSolved: number } })`: after each task,
    `racedOut(solved, remaining, trainTotal, activeSolved)` → ends
    the run `raced-out` and returns `{ kind: 'raced-out', solved, total: trainTotal, engineerSeconds, perTask, run }`.
  - `oneOffStep(fx, set): Promise<'done' | 'ran' | 'stopped' | 'skipped'>` in `selfimprove.ts`: on the current base, runs the
    **next missing** item, one bench run per call: A/A run 1, A/A run 2 (active, train, `aa`), then the margin
    (`bench-margin` with `nextMargin(flips)`), then seeding (`seed`: train for every version in `strategy-list` that is not a
    `candidate` and not the active, newest first, at most 3 (today v1 and v3); the active's train result is its merged A/A,
    plus one holdout run of the active), each joining the pool by `population-set` with its fitness and novelty. Completion is read from `bench-results` and `population-list`, so a
    restart continues. Over the 150-minute one-off cap → the one-off work **ends as it is** (S7-R17: one A/A run → it is the
    active's result, `M = 3`; none → the active's newest `done` train run, `M = 3`; unseeded versions stay out), recorded.
  - `selfImproveTick` order: courtesy (`quotaCourtesy`) → `population: true`? → one-off not done → `oneOffStep` (does not
    count as the day's cycle) → day cap → weekly budget (`bench-usage`, `budgetCheck`) → the cycle (Task 4b). 2 stopped runs of
    one purpose today → that purpose waits until tomorrow.
- [ ] **Step 1: failing tests** (fake effects, as in today's `selfimprove.test.ts`):
  - `racing ends raced-out and records it`; `aa and seed stop like cycle when self-improvement is off`;
  - `one-off: A/A twice, then the margin, then seeding, one run per tick`;
  - `one-off continues after a restart` (Review Focus): history and CLI state with A/A run 1 done → the next call runs A/A run 2;
  - `one-off over 150 minutes ends with what exists: one A/A run gives M 3`; `a stopped aa run does not count toward 150 but
    toward 240`; `two stopped aa runs today wait for tomorrow`;
  - `a quota error 2 h ago skips the tick with the courtesy reason`; `the weekly budget skips the cycle as budget`;
  - `population false in config runs the step 4 cycle unchanged`.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `node --test evolve/runner/*.test.ts`.
- [ ] **Step 5: commit** `evolve(7): runner: bench purposes aa/seed, racing, one-off work, budget and quota courtesy`.

