### Task 4b: runner, the population cycle and the CLI (wave 2: after T4a)

**Files:**
- Modify: `evolve/runner/selfimprove.ts`, `evolve/runner/selfimprove.test.ts`, `evolve/runner/cli.ts`,
  `evolve/runner/cli.test.ts`.

**Interfaces:**
- Consumes: Task 1, Task 2's CLI, Task 4a's `runBench` race and `selfImproveTick` order.
- Produces:
  - `loadPopulation(fx, set): Promise<{ members: Member[]; trainIds: string[]; margin: number; active: Member }>`: from
    `strategy-list`, `population-list` and `bench-results` per archive version (descriptors computed here, never stored).
  - `proposerPrompt(o)` gains `parent: Strategy` (replacing `active` as "the strategy to improve") and
    `neighbours: { version: number; engineerGuidance: string }[]`, with the fixed instruction: "Variants already tried are
    listed below. Make a change that differs from them in approach, not a rewording." Evidence `since` = the v1 set's
    `built` (S7-R9).
  - The cycle (design §5.4–5.6): draw (`drawParent`, seed = cycle id) → `selection-record` and a history field `selection`
    (versions, weights, seed, chosen; no per-task data) → neighbours → propose → `strategy-candidate` with the parent → step 4
    pre-screen + `nearDuplicate` (outcome `screened_out`, reason names the nearest version) + screen → `runBench` train with
    `race` → `promoteCheck` against the active's merged A/A result (or its newest `done` train run on the base) with the
    margin (the active's train result is never re-run on a base, S7-R19) → holdout only when `trainOk` → `strategy-decide` with `againstVersion` → not promoted: `admit` → `evictee` when
    full (none can leave → not admitted, "pool full", S7-R18) → `population-set` for the child (and the evictee). A raced-out child: refused, archived by its run, never admitted.
    A promoted child joins the pool as the active; the old active stays in the pool (design §5.6).
  - A rollback target not in the pool joins it (`population-set`); if it has no train result on the base, the cycle benches
    it instead of proposing (counts as the day's cycle).
  - `axion-evolve population`: prints the base, the margin and flips, the pool (version, fitness x/N, novelty, joined), the
    archive count, and the last draw. `axion-evolve self-improve --now`: one tick's self-improvement now when the day cap
    allows (else prints why).
- [ ] **Step 1: failing tests:**
  - `the draw is recorded with weights and seed, and the parent is the drawn member`;
  - `the proposer prompt holds the parent and two neighbour texts and no task id, judge path or per-task result` (assert on the
    prompt string with a task set fixture; also its evidence hash line);
  - `neighbour texts are scrubbed` (Review Focus); `a near duplicate is screened out before any bench run`;
  - `a raced-out child is refused and not admitted`;
  - `promotion uses wins − losses ≥ margin and sends againstVersion`;
  - `a child 2 behind joins the pool; the lowest member older than 3 days leaves when full`;
  - `a pool member missing from strategy-list is skipped` (Review Focus);
  - `a rollback target without a score is benched instead of a child`;
  - CLI: `population prints the pool`; `self-improve --now refuses over the day cap`.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `node --test evolve/runner/*.test.ts`.
- [ ] **Step 5: commit** `evolve(7): runner: the population cycle, novelty draw, neighbours, pool rules, CLI`.

