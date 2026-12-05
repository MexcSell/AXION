### Task 4: the one-off seeds today's best, cap 180 (S12-R6); after Task 3

**Files:** Modify `evolve/runner/oneoff.ts` (the seeding `targets`), `evolve/runner/population.ts` (`oneOffEngineerMin: 180`), comments that say 150; Test `evolve/runner/oneoff.test.ts` (or the file that tests `oneOffStep`).

**Interfaces:** Consumes Task 3's `benchTasksV2`. Produces: `seedTargets(list, active, oldPool: Member[] | null): StrategyRow[]` exported from `oneoff.ts` (pure): the non-active `oldPool` members still in `list` (not candidates), by `meanSolved` (else the first run's count) descending, ties newest; at most 3; fewer → filled by today's rule (ever active, then refused, newest first), no repeats. `oneOffStep` reads the old pool with `populationList({ benchBase: <tasks-v2.json's benchBase> })` only when `set.version === 3`; a failed read → today's rule only (logged).

- [ ] **Step 1: failing tests:** old pool v1 (active), v14 (7.5), v18 (7.5), v17 (7.0), v23 (8.0) → v23, v18, v14; old pool with 1 member besides the active → it, then today's rule's first two; old pool read fails → today's rule; v2 set (no v3) → today's rule; the cap branch uses the same targets; the cap is 180 (a one-off with 170 completed minutes continues, with 181 ends).
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement.**
- [ ] **Step 4:** whole runner suite green.
- [ ] **Step 5: commit by path.** `evolve(12): S12-R6 the one-off seeds the old pool's best (cap 180)`

