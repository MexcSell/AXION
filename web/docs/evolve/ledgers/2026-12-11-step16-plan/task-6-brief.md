### Task 6: the selection as a function (S16-R5); wave 3, after Task 0

**Files:**
- Modify:
  - `evolve/runner/steps/select.ts` and `select.test.ts`;
  - `evolve/runner/steps/f3-calibrate.ts`, only to dispatch `--select --step <n> --attempt <k>` to `select.ts`.

**Interfaces:**
- Produces:

  ```ts
  export type SelectInput = { currentRates: number[]; batchA: { solved: number; of: number }[]; batchB: Map<number, { solved: number; of: number }>;  // index into batchA
    rules: StepRules2; seed: number };
  export type SelectSummary = { kind: 'select'; pool: number; aAlways: number; aNever: number; aMid: number; unscreened: number; bConfirmed: number;
    constant: number; plus015aa: number; plus015rj: number; plus030aa: number; plus030rj: number; minus015aa: number; minus015rj: number; ships: boolean; midFound: number; midNeeded: number };
  export function selectCandidate(i: SelectInput): { summary: SelectSummary; chosen: number[] };   // pure; chosen = indexes into batchA (ids stay with the caller)
  export async function selectPhase(fx: RunnerEffects, n: number, attempt: number): Promise<number>;  // exit code; writes the F3 event (kind select) and, when ships, <step dir>/v6-candidate.json
  ```

- `midNeeded` is 12. The ranking and the simulation are the step 15 script's (|rate − 0.5|, then the current set first, then
  `seededOrder(SPLIT_SEED)`), and the simulation runs at the installed bar set on both shapes.
- `selectPhase` refuses with exit 1 and an event when the installed `tasks.json` version or base differs from
  `select.currentSet`.
- [ ] **Step 1: Write the failing test.** On `fixtures/step15-select.json`, `selectCandidate` gives the fixture's `expected`:
  - picked 3, confirmed 1, constant 9;
  - `plus015aa` and `plus015rj` equal to the fixture to three decimals;
  - `ships` false.

  Also: a wrong current set gives exit 1, and the summary passes `parseStepSummary`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the test.** Expected: PASS. If the seeded simulation differs in the last digit, the test pins the fixture's
  value and the report says so (design S16-R5).
- [ ] **Step 4: Commit.** `evolve(16): the select phase (S16-R5)`.

