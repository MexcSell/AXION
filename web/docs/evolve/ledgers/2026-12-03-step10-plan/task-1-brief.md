### Task 1: the run-1 bar 1/2 and the live-shaped calibration (S10-R2, R2b, R3, R4)

**Files:**
- Modify: `evolve/runner/calibrate.ts` (SEQUENTIAL.go = 1/2; `simulate` option `active: 'aa' | 'rejudged'`, default 'aa'; `calibrationTable(cal, o)` passes it; the script prints both tables), `evolve/runner/calibrate.test.ts`
- Modify: `evolve/runner/population.ts` (`sequentialDecision` run-1 texts from `SEQUENTIAL.go`), `evolve/runner/cli.ts` (the `judge:` line), `web/src/help/pages/evolve-loop.ts` (the run-1 sentence: "by at least half a task"; plus one sentence for S10-R1: "A child that beats the weakest member under 3 days old by at least one task takes its place.")
- Modify tests that pin the old texts/outcomes: `evolve/runner/cli.test.ts`, `evolve/runner/population.test.ts`, `evolve/runner/selfimprove.test.ts` (only the run-1 bar's texts and any fixture whose run-1 lead is in [1/2, 1): decide per test whether the new outcome is the right one and update the expectation, never weaken an assertion)

**Interfaces:**
- Produces: `SEQUENTIAL = { go: 1/2, pass2: 2, continue2: 1, pass3: 4/3 }`; `simulate(cal, child, { draws?, seed?, holdoutTasks?, active?: 'aa' | 'rejudged' })`; `calibrationTable(cal, { draws?, seed?, active? })`; a text helper `barText(x: number): string` ("+0.5", "+1", "+2", "+1.33") exported from calibrate.ts, used by population.ts and cli.ts.

- [ ] **Step 1: failing tests** in `calibrate.test.ts`: `SEQUENTIAL` deep-equals `{ go: 1/2, pass2: 2, continue2: 1, pass3: 4/3 }`; `sequentialStep(1, 1/3)` refuse, `(1, 1/2)` continue, `(1, 2/3)` continue, `(1, -1/3)` refuse; `calibrationTable(cal, { active: 'aa' })` and `{ active: 'rejudged' }` each: worse ≤ 0.02, 2-better ≥ 0.60, every `trainMinutes` ≤ 40 (pin the design's numbers to one decimal: aa 1.7% / 74.1% / max 38.1; rejudged 0.9% / 76.3% / max 37.9); `barText(1/2) === '+0.5'`, `barText(4/3) === '+1.33'`, `barText(2) === '+2'`.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement.** `'rejudged'`: per draw, the active's first run over every task, then two runs over `repeatSubset(indexes, known, first)` (known = the recorded rates × runs, as the child's subset); the active's mean per task = its share over the runs that included it. Texts: run 1 "(+0.5 needed to continue)" / "(+0.5 reached; a repeat run follows)" from `barText(SEQUENTIAL.go)`; the CLI judge line "(+0.5 to continue after run 1; +2 passes after run 2, under +1 refused; +4/3 passes after run 3)".
- [ ] **Step 4: update the pinned tests** (cli, population, selfimprove) and run the whole runner suite: `cd evolve/runner && node --test --experimental-strip-types *.test.ts` → all pass. `cd web && npx tsc --noEmit -p .` → 0.
- [ ] **Step 5: commit by path.** `git commit -m "evolve(10): S10-R2 run-1 bar 1/2; calibration with the live-shaped active; texts from SEQUENTIAL" -- <files>`

