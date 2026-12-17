### Task 8: the plan module and the tick (S16-R1, R2, R3, R4; S16-R10 item 8); wave 4, after Tasks 2 to 7

**Files:**
- Create: `evolve/runner/steps/plan.ts` and `plan.test.ts`.
- Modify:
  - `evolve/runner/steps/tick.ts` and `tick.test.ts`;
  - `evolve/runner/selfimprove.ts`, only if the call site changes.

**Interfaces:**
- Consumes:
  - Task 3: `stepFile`, `stepPin`, `stepState().planRequests` and `ended`;
  - Task 4: `batchStatus` and `stepPool`;
  - Task 5: the unit and trial functions;
  - Task 6: `selectPhase`;
  - Task 7: F6 `--result`.
- Produces:

  ```ts
  export type PlanRequest = StepStateAnswer['planRequests'][number];   // Task 3
  export type PhaseView = { phase: StepPhase; state: 'todo' | 'running' | 'done' | 'failed'; attempt: number; reason: string | null };
  export function phaseViews(rules: StepRules2, events: StepEventDto[], requests: PlanRequest[], batches: Partial<Record<'A' | 'B', BatchStatus>>, unit: { active: boolean; heartbeatAgeMs: number | null }): PhaseView[];  // pure
  export async function planTick(fx: RunnerEffects, s: StepStateAnswer, deps: PlanDeps): Promise<'none' | 'served'>;   // early part; at most one action per tick
  export const PLAN_REASONS: Record<string, string>;   // fixed texts, e.g. 'the build stopped without finishing', 'stopped by the owner', 'the pool file differs from its pin'
  ```

- **`planTick`'s actions**, in this order, one per tick:
  1. **Ended steps:** remove the trial root of each `ended` step that has one.
  2. **A `stop` request:** stop the unit, remove leftovers, write the `failed` mark ("stopped by the owner") and finish the
     request.
  3. **A claimed F2 request with a unit:**
     - when F2's end event says `ok` and nothing is left: pin the rules with `step-pin`, then write the `done` mark and finish
       the request;
     - otherwise, when the unit is gone or the heartbeat is stale: stop the unit if it is still active, remove leftovers, then
       write the `failed` mark and refuse the request.
  4. **A pending plan request** (F2, `plan`, F3 select, F6 result): claim it.
     - F2: `ensureTrialRoot`, then `startBuildUnit`.
     - `plan`: write `start`.
     - F3 select and F6 result: run in process.

     In each case, write the marks.
  5. **The next phase:** when the next phase is `todo` and the one before it is `done`, file its attempt 1 with `stepFile`.
     The screening phases write `start` instead.
  6. **A running batch:** write `done` (or `failed`) from `batchStatus`.
  7. **`ready`:** after the last phase, write `ready` once, with `waitingOn: 'owner-close'`, or `controller` when select
     `ships`.

  Every mark carries `waitingOn`.
- **Tick changes:**
  - `STALE_CLAIM_MS` skips a claimed F2 whose unit is active.
  - Requests with a phase are served by `planTick`, not by `serve`.
  - `publish()` passes `redactSecrets` before the scrubber (item 8).
  - The `f2` and `f6` refusal reasons now apply only to unphased requests (F2 without a phase stays command-line only).
- [ ] **Step 1: Write the failing tests.** These cover:
  - `phaseViews` on each state combination;
  - `planTick` from the freeze to `ready` over a fake store (every phase, one action per tick);
  - **Review Focus 1:** snapshot the fake store after each tick, rebuild the runner (new memo), replay, and expect no double
    filing, no double mark (the unique-key answer `existed` is accepted), and no second unit start;
  - a failed build, then Retry (attempt 2), then success;
  - the attempt cap;
  - stop;
  - a stale heartbeat with the unit active;
  - a pool-file mismatch, giving `failed` (Review Focus 4);
  - a trial root removed for an ended step;
  - `publish()` redacting a secret form.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the runner suite.** Expected: PASS.
- [ ] **Step 4: Commit.** `evolve(16): the plan advances itself in the step tick (S16-R1..R4; item 8)`.

