### Task 1: the contract, schema 2, and its host copies (S16-R1, R3, R7; S16-R10 items 4 and 11)

**Files:**
- Modify:
  - `shared/contracts/src/evolve-steps.ts`;
  - `evolve/runner/stepcli.ts` (the host copy of the parsers and `canonicalJson`);
  - `web/src/features/evolution/stepHash.ts`.
- Test:
  - `server/test/evolve16-contract.test.ts`;
  - `evolve/runner/stepcli16.test.ts`;
  - the web test next to `stepHash.ts`, if the web has a unit runner; otherwise a case in `server/test/evolve15-runner-copies.test.ts`.

**Interfaces:**
- Produces:

  ```ts
  export const STEP_PHASES = ['build', 'batchA', 'batchB', 'select', 'report'] as const;
  export type StepPhase = (typeof STEP_PHASES)[number];
  export const STEP_PLAN_MARKS = ['start', 'done', 'failed', 'ready'] as const;
  export const STEP_WAITING_ON = ['runner', 'owner-freeze', 'owner-retry', 'owner-close', 'controller'] as const;
  export const STEP_ATTEMPTS = { min: 1, max: 3 } as const;
  export const STEP_EVENT_FNS = [...STEP_FUNCTIONS, 'note', 'plan'] as const;
  export const STEP_REQUEST_FNS = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'plan', 'stop'] as const;   // the site route takes F3..F5 and F6 result only
  export type StepPoolBuild = { source: 'build'; build: { base: string; missionFrom: number; missionTo: number; excludeCommitted: true; maxCandidates: number };
    poolSha256?: string; poolCount?: number; poolFileSha256?: string };
  export type StepPoolReserve = Omit<StepRules['pool'], never> & { source: 'reserve'; poolSha256?: string; poolCount?: number };
  export interface StepRules2 {
    schema: 2; plan: { kind: 'measure'; phases: StepPhase[] }; pool: StepPoolReserve | StepPoolBuild;
    screening: StepRules['screening']; select: StepRules['select'] & { currentSet: { version: number; base: string } };
    calibration: StepRules['calibration']; reviews: StepRules['reviews'];
  }
  export type AnyStepRules = StepRules | StepRules2;   // StepRules stays the schema 1 type
  export type StepRulesForm = 'draft' | 'frozen' | 'pinned';
  export function parseStepRules(x: unknown, form?: StepRulesForm): AnyStepRules;   // default 'frozen'
  export const STEP_PIN_FIELDS = ['poolSha256', 'poolCount', 'poolFileSha256'] as const;
  export function withoutPin(r: StepRules2): StepRules2;   // the rules minus the three pin fields (the pin check compares canonicalJson of these)
  export type StepRequestParams =
    | { fn: 'F1'; rules: AnyStepRules }
    | { fn: 'F2'; phase: 'build'; attempt: number }
    | { fn: 'F3'; base: string; n: number } | { fn: 'F3'; mode: 'select'; phase: 'select'; attempt: number }
    | { fn: 'F4'; from?: string; to?: string; model: boolean } | { fn: 'F5' }
    | { fn: 'F6'; kind: 'result'; phase?: 'report'; attempt?: number }
    | { fn: 'plan'; phase: 'batchA' | 'batchB'; attempt: number }
    | { fn: 'stop' };
  export const STEP_SUMMARY_STRING_KEYS: readonly string[];   // the only keys whose value may be a string
  export interface StepPhaseDto { phase: StepPhase; state: 'todo' | 'running' | 'done' | 'failed'; attempt: number; at: string | null; reason: string | null }
  // StepDto gains: draftRules: StepRules2 | null; phases: StepPhaseDto[]; waitingOn: (typeof STEP_WAITING_ON)[number] | null; attention: boolean
  ```

- **The parse forms:**
  - `draft`: schema 2 only, with no pin field at all.
  - `frozen`:
    - schema 1 exactly as before;
    - schema 2 with a reserve pool needs `poolSha256` and `poolCount`, and no `poolFileSha256`;
    - schema 2 with a build pool has no pin field.
  - `pinned`: schema 2 with a build pool and all three pin fields.
- **Range rules:**
  - `countEarlierScreen` must be false with a build pool.
  - Plan phases: a non-empty subsequence of `STEP_PHASES` in order. `build` is present exactly when the pool is a build pool.
    `batchB` and `select` need `batchA`.
  - `missionFrom` ≤ `missionTo`, both 1 to 999999. `maxCandidates` 1 to 400. `currentSet.version` 1 to 1000.
  - `currentSet.base` and `build.base` are 40-hex.
- **Summaries (item 11):** a string value is allowed only under a key in `STEP_SUMMARY_STRING_KEYS`. Collect the list from every
  step 15 writer with `grep`, plus `phase`, `mark`, `waitingOn`, `kind` and `reason`. Number lists stay as they are.

- [ ] **Step 1: Write the failing tests.**
  - Step 15's fixture parses as schema 1 and hashes to `72c9cbc6…` in all three copies (the same known vector, item 4).
  - The S16-R12 rules parse as `frozen`.
  - The same rules with any pin field fail `frozen` and `draft`. With all three pin fields they pass `pinned`.
  - `countEarlierScreen: true` with a build pool fails.
  - Plans `['batchA', 'build']`, `['select']` and a build pool without `build` each fail.
  - `withoutPin(pinned)` has the same `canonicalJson` as `frozen`.
  - `parseStepRequest({fn: 'F2', phase: 'build', attempt: 4})` fails. `{fn: 'stop', x: 1}` fails.
  - A summary `{verdict: 'x'}` passes, because `verdict` is a step 15 key. `{taskName: 'x'}` fails.
- [ ] **Step 2: Run them.** Expected: FAIL (no schema 2).
- [ ] **Step 3: Implement** in the contract. Mirror it in `stepcli.ts` and `stepHash.ts`. The runner has no `shared/`, so the
  copy is by hand, and `evolve15-runner-copies.test.ts` keeps them equal.
- [ ] **Step 4: Run the tests and both type checks.** Expected: PASS, exit 0.
- [ ] **Step 5: Commit.** `evolve(16): rules schema 2 (plan, build pool, pin forms), plan requests and events, summary string keys (S16-R1, R3; S16-R10 items 4, 11)`.

