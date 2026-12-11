### Task 10: the step tick and the separation tests (S15-R1, R3, R9); wave 4, after Tasks 2 to 9

**Files:**
- Create `evolve/runner/steps/tick.ts` and `tick.test.ts`.
- Modify `evolve/runner/selfimprove.ts`: call `stepTick` in `populationTick`'s idle path, after screening and before the re-judge,
  only when `config.steps === true`.
- Tests: `tick.test.ts`, `selfimprove.test.ts`, and a new `evolve/runner/steps/separation.test.ts`.

**Interfaces:**
- Consumes: everything above.
- Produces:

  ```ts
  export async function stepTick(fx: RunnerEffects): Promise<'none' | 'served' | 'published'>;
  ```

  Per tick it does at most one of these:
  - publish a `pending-scrub` design (scrub, then `stepPublish`);
  - serve the oldest pending request: re-validate with `parseStepRequest`, claim it, run F3, F4, F5 or F6 with in-process args,
    then mark it done or refused with a fixed reason;
  - every 10 minutes while a step has `golive` set, run F5 to refresh the line and the stale flag.

- [ ] **Step 1: Write the failing tests.**
  - No `steps: true` → `none`, and no CLI call.
  - A pending draft is published scrubbed.
  - A request with a bad parameter (stored by an older route) → `refused`, nothing run.
  - F5 refreshes at most once per 10 minutes.
  - **Separation:**
    - a 9xx-id fixture passed through every event writer (F2 to F6 summaries and texts, scope report, review) leaves no 9xx id;
    - the SQL of `signals`, `strategy-evidence` and the idea context (read from `evolve-missions.ts` as text) names no
      `evolve_step` table: a pinned list of the tables each reads.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the whole runner suite.** Expected: all pass.
- [ ] **Step 4: Commit.** `evolve(15): the step tick: publish drafts, serve requests, refresh the go-live line; separation tests (S15-R1, R3, R9)`.

