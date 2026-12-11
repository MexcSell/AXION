### Task 4: screening under a step's rules, and the batch A/B selection (S15-R4, R10); wave 3

**Files:**
- Modify `evolve/runner/screen.ts`.
- Create `evolve/runner/steps/select.ts`.
- Tests: `evolve/runner/screen.test.ts` and `evolve/runner/steps/select.test.ts`.

**Interfaces:**
- Consumes: `stepState`, `stepEvent` and the `benchStart` stamp (Task 2); `resolvePool`, `checkPool` and `checkPins` (Task 3).
- Produces:

  ```ts
  // screen.ts: readState gains a governing step (step-state answers a frozen step whose rules have a pool), which replaces the
  // version pairing; without one, step 14's path is unchanged
  export type StepScreening = { kind: 'open'; batch: StepBatch; chunk: string[] } | { kind: 'done' | 'capped' | 'daily-cap' | 'refused'; reason: string };
  // select.ts
  export function batchAState(counts: Map<string, { s: number; n: number }>, r: StepRules['screening']): { open: string[]; stopped: string[]; full: string[] };
  export function pickA(counts: Map<string, { s: number; n: number }>, r: StepRules['select']): string[];   // pickLow <= s/n <= pickHigh, inclusive
  export function v6Candidate(prev: { id: string; rate: number }[], confirmed: { id: string; rate: number }[], trainSize: number, seedOrder: (ids: string[]) => string[]): { train: string[]; rates: number[] };
  ```

- **Counting:**
  - Batch A counts results on the rules' base from stamped batch-A runs of the step, plus unstamped `screen` runs when
    `countEarlierScreen` is set.
  - Batch B counts only stamped batch-B runs.
  - The caps sum `engineer_seconds` of the step's stamped runs: over all time for `capMin`, and over the UTC day for
    `dailyCapMin`.
- A pin or pool mismatch writes one `F2` event (`summary: {refused: 'pins'|'pool'}`) a day and runs nothing.
- Chunks stay at most 8 tasks. Batch B starts only when batch A has no open task.
- `v6Candidate` is computed by the controller after batch B; Task 4 only provides the pure function.

- [ ] **Step 1: Write the failing tests.**
  - Without a governing step, step 14's screening tests pass unchanged, and a v5 set with a version-4 reserve is off.
  - With a step:
    - a task at 6 of 6 solved stops;
    - a task at 5 of 6 continues to 9;
    - earlier unstamped results count only with `countEarlierScreen`;
    - batch B waits for A;
    - B counts only stamped B runs;
    - `capMin` and `dailyCapMin` stop new chunks;
    - a pin mismatch runs nothing and writes one event;
    - the chunk's `benchStart` carries the stamp.
  - `pickA`: the bounds 0.2 and 0.85 are inclusive.
  - `v6Candidate`: ranks by |rate − 0.5|, ties to `prev` first, then the seeded order; takes `trainSize`.
- [ ] **Step 2: Implement.** Keep the anti-gaming header rules: fixed log texts, counts only.
- [ ] **Step 3: Run `screen.test.ts`, `select.test.ts` and `selfimprove.test.ts`.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): screening under a step's frozen rules: batches A and B, early stop, caps; selection helpers (S15-R4, R10)`.

