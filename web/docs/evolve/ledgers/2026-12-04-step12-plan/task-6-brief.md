### Task 6: the bars on the page and in the help come from the contract; after Task 5

**Files:** Modify `web/src/features/evolution/Population.tsx` (the "within … of N" chip and title: `evolveBarText(EVOLVE_SEQUENTIAL.pass3)` instead of `4/3`), `web/src/help/pages/evolve-loop.ts` (the `evolve.population` help text built from `EVOLVE_SEQUENTIAL` with `evolveBarText`: the run-1 bar, run 2's pass and refuse bars, run 3's bar; the "within … of" sentence), `web/scripts/api-evolve-population.mjs` (assert the sentence's shape with a pattern `within \+?[0-9.]+ of 14` and the help's mention of a third-run bar, never a typed bar value), `server/src/cli/e2e-strategy-fixture.ts` (comments only; the saturated case still saturates: 12 − 11 = 1 < 5/3).

- [ ] **Step 1:** change the texts; `cd web && npx tsc --noEmit -p .` clean; `cd server && npx tsc --noEmit -p .` clean.
- [ ] **Step 2:** grep: no `4/3`, `+1.33`, `half a task`, `+2 or more`, `under +1` left in `web/src` or `web/scripts` as bar text.
- [ ] **Step 3: commit by path.** `evolve(12): the bars on the Population page and in its help come from the contract`

---

## After the tasks (controller, not a task)

1. Whole-branch review, one fix wave, re-review.
2. Build v3 on the trial Guard (B12 = evolve/main then, merged and read): `git mv evolve/bench/tasks.json evolve/bench/tasks-v2.json` (unchanged), the build writes `evolve/bench/tasks.json` (v3); check exit §5.2 (counts, every kept check stable, the dynamic-name count); commit.
3. Suites at the go-live commit (runner, Guard, bench and outcomes, server and web type checks); then the golive line.
