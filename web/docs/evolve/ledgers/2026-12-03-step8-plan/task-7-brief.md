### Task 7: the Population card and `axion-evolve population` (wave 3: after T3, T4)

**Files:**
- Modify: `web/src/features/evolution/Population.tsx`, `web/src/help/pages/evolve-loop.ts`, `web/scripts/api-evolve-population.mjs`,
  `server/src/cli/e2e-strategy-fixture.ts`, `evolve/runner/cli.ts`, `evolve/runner/cli.test.ts`

**Interfaces:**
- Consumes: T3's `PopulationMemberDto` fields; T1's `EVOLVE_SEQUENTIAL_PASS3`; T4's `PopulationMember` and `rejudgeSeconds`.
- Produces:
  - `memberScore(m: PopulationMemberDto): { mean: number; runs: number } | null` (S8-R15: `meanSolved`/`runs` when present, else
    `trainSolved` over 1 run, else null).
  - `saturation(d: PopulationDto): { mean: number; total: number; saturated: boolean } | null` — the active's `memberScore`;
    `saturated = total − mean < EVOLVE_SEQUENTIAL_PASS3 − 1e-9`. Note text: `No child can pass: the active's mean is within 4/3 of N`
    (marker `data-population-saturated`).
  - `PoolChip`: `mean/N` with one decimal and `· k run(s)` (markers `data-mean`, `data-runs`), the ratio bar at `mean / N`,
    `data-rejudged` plus the re-judge reason in the tooltip when `rejudgedAt` is set. Header: `{flips} A/A flips · M {margin} recorded`
    (its title: M no longer decides; the sequential rule does). Fits the existing card; no new page or scroll.
  - Help `evolve.population` (one paragraph, exact): "The pool of strategy versions on the current bench base (at most 5). Each chip
    shows the version, its mean score (train tasks solved, averaged over its benchmark runs) with the number of runs, its novelty from
    0 to 1 and, as small text, the live changes made with it: built, kept and reverted by the outcome check. The crown marks the
    version in use. How a child is judged: its first train run must beat the active's mean by at least 1 task, or it is refused. A
    second run repeats only the tasks whose result can still change: +2 or more passes, under +1 is refused, in between a third run
    decides (+4/3 or more passes). A child that passes must then match the active on the holdout tasks and use at most 1.5× its
    engineer time. The margin M from the A/A runs is still shown but no longer decides."
  - Fixture: v1's pool row gains `runs 2, mean_solved 6.5` (of 12; `train_solved` stays 7); v3's row keeps null `runs`/`mean_solved`
    (an older row: shown as 9.0/12 over 1 run); `rejudged_at` and a counts-only `rejudge_reason` on v3; with `saturated` v1's mean
    is 11 (12 − 11 < 4/3). Output gains `activeMean`, `activeRuns`.
  - `axion-evolve population` (`populationText`): the margin line becomes
    `judge: sequential (+1 to continue after run 1; +2 passes after run 2, under +1 refused; +4/3 passes after run 3); M <m> recorded (A/A flips <f>), no longer decides`
    (M unset: `M not set yet (the one-off work is not done)`); pool lines `  v<n>[ (active)]  mean <x.x>/<N> over <k> run(s)  novelty <n>  joined <iso>[  re-judged: <reason, ≤ 120>]`;
    a new line `re-judge: <m.m> of 60 engineer-minutes used on this base` (`bench-usage` `rejudgeSeconds`). `USAGE`'s population line
    names runs and means.
- [ ] **Step 1: failing tests:**
  - `api-evolve-population.mjs` (edit its step 7 checks): v1 shows `6.5/12` and `2 runs`; v3 shows `9.0/12` and `1 run` (the older row);
    v3 carries `data-rejudged`; the margin header shows `2 A/A flips` and `M 3 recorded`; not saturated by default; with `saturated` the
    note reads `No child can pass` (and `data-population-saturated`); the help paragraph contains `+4/3`; the Strategy section's text
    holds no task id of the fixture's runs; reduced motion, Retry and the 1440×900 fit as before.
  - `cli.test.ts`: `population prints each member's mean over its runs (an older row: its first run over 1 run), the judge line and the
    re-judge minutes` (edit the step 7 `population prints the pool` test to the new lines).
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `cd web && ./scripts/api-e2e.sh api-evolve-population.mjs`, then
  `api-evolve-strategy.mjs` and `api-evolve-outcomes.mjs` still pass; `npx tsc --noEmit -p .` in `web/` and `server/`;
  `node --test evolve/runner/cli.test.ts`.
- [ ] **Step 5: commit** `evolve(8): the Population card and axion-evolve population show runs and means; the help explains the rule`.

