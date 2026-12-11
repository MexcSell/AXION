### Task 1: the contract, migration 0075, the server store and routes (S15-R1, R2, R3; M2)

**Files:**
- Create:
  - `shared/contracts/src/evolve-steps.ts`;
  - `server/migrations/0075_evolve_steps.up.sql` and `.down.sql`;
  - `server/src/evolve-loop/steps.ts` (store and routes);
  - `server/test/evolve15-steps.test.ts`.
- Modify:
  - `server/src/app.ts`, or wherever `evolveLoopRoutes` is registered: register the steps routes next to it;
  - `shared/contracts/src/index.ts` (export);
  - `evolve/protected.txt` (add `shared/contracts/src/evolve-steps.ts` and `server/src/cli/**`, with a comment citing S15-R1).

**Interfaces:**
- Produces (contract):

  ```ts
  export type StepFunction = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6';
  export type StepState = 'draft' | 'frozen' | 'closed' | 'abandoned';
  export type StepBatch = 'A' | 'B';
  export interface StepRules {
    schema: 1;
    pool: { reserveFile: 'reserve.json'; reserveVersion: number; benchBase: string; excludeSet: { file: 'tasks.json'; version: number; splits: ('train' | 'holdout')[] };
      poolSha256: string; poolCount: number };
    screening: { maxResults: number; earlyStopSame: number; countEarlierScreen: boolean; batchBResults: number; capMin: number; dailyCapMin: number };
    select: { pickLow: number; pickHigh: number; trainSize: number; powerBound: number };
    calibration: { trainRuns: number };
    reviews: { perDay: number };
  }
  export const STEP_RULE_RANGES: { maxResults: [3, 20]; earlyStopSame: [3, 20]; batchBResults: [0, 12]; capMin: [1, 2000]; dailyCapMin: [1, 1440];
    trainRuns: [8, 32]; perDay: [0, 10]; trainSize: [8, 24] };
  export function parseStepRules(x: unknown): StepRules;   // throws a fixed text on any violation; benchBase and poolSha256 are lowercase hex (40 and 64)
  export function canonicalJson(x: unknown): string;     // sorted keys at every depth, no spaces
  export type StepRequestParams =
    | { fn: 'F3'; base: string; n: number }
    | { fn: 'F4'; from?: string; to?: string; model: boolean }
    | { fn: 'F5' } | { fn: 'F6' };
  export function parseStepRequest(x: unknown): StepRequestParams;   // shas 40 lowercase hex; n within trainRuns; anything else throws
  export interface StepEventDto { at: string; fn: StepFunction | 'note'; actor: 'runner' | 'owner' | 'controller'; summary: Record<string, number | string | boolean | number[]>; textMd: string | null }
  export interface StepDto { number: number; title: string; goal: string; state: StepState; designMd: string | null; designState: 'pending-scrub' | 'published';
    rules: { version: number; rules: StepRules; sha256: string; frozenAt: string; frozenBy: string } | null; events: StepEventDto[]; requests: { id: string; fn: StepFunction; state: string; reason: string | null; at: string }[];
    golive: { line: string | null; stale: boolean; checks: { name: string; ok: boolean }[] } | null }
  ```

  `summary` values are numbers, booleans, short fixed strings (at most 80 characters) or number arrays. The routes reject
  anything else.
- Produces (server routes, all `requireAdmin`):
  - `GET /evolve/steps` → `StepDto[]` (newest first);
  - `GET /evolve/steps/:n` → `StepDto`;
  - `PUT /evolve/steps/:n` → `{title, goal, designMd}` for a draft only; it creates the row when there is none and stores
    `design_state = 'pending-scrub'`;
  - `POST /evolve/steps/:n/freeze` → `{rules}`, with `requireFirstAdmin`; refused while the design is pending;
  - `POST /evolve/steps/:n/requests` → a `StepRequestParams`.

  Each writes an audit row (`evolve.step.*`).
- Produces (DB):
  - tables `evolve_steps`, `evolve_step_rules`, `evolve_step_events` and `evolve_step_requests`, as design S15-R1;
  - nullable `evolve_bench_runs.step_number`, `rules_sha256` and `step_batch`;
  - store functions `readSteps(db, tenant)`, `readStep(db, tenant, n)`, `writeDraft(...)`, `freezeRules(c, tenant, n, rules, by)`,
    `fileRequest(...)` and `requireFirstAdmin(req)`.

- [ ] **Step 1: Write the failing tests** (`evolve15-steps.test.ts`, test DB).
  - **Contract** (pure, in the same file): `parseStepRules` accepts step 15's values and refuses each out-of-range field, an extra
    key and uppercase hex; `canonicalJson({b:1,a:{d:2,c:3}})` is `{"a":{"c":3,"d":2},"b":1}`; `parseStepRequest` refuses an
    unknown fn, `n: '16'`, a sha with `;`, and a 2 MB string.
  - **Triggers:**
    - UPDATE and DELETE on `evolve_step_rules` and `evolve_step_events` raise;
    - a second rules version before any stamped run succeeds;
    - a rules version after a bench run carries the step's number raises;
    - `state` back from `frozen` to `draft` raises;
    - `design_md` change after version 1 raises;
    - a bench run stamped with a hash other than the step's highest version raises;
    - an unstamped bench run inserts as before.
  - **Routes:** a member gets 403 on all five; a non-first admin gets 403 on freeze; a freeze of a pending draft gets 409; a PUT
    on a frozen step gets 409; a request with a hostile parameter gets 400 and no row; a GET returns events with their summaries
    only.
  - **Migration:** up then down then up leaves the schema equal. Down drops only what up added.
- [ ] **Step 2: Implement the contract, the migration, the store and the routes.**
  - Triggers are plpgsql, named `evolve_step_*_guard`.
  - The stamp check is a trigger on `evolve_bench_runs` insert and update that fires only when `step_number` is not null.
  - `requireFirstAdmin` uses the same query as the CLI's `firstAdmin` (oldest approved admin of the tenant), moved to a shared
    helper in `steps.ts` so the server needs no CLI import.
- [ ] **Step 3: Run the type checks** (server and web). Expected: exit 0. The controller runs the server test.
- [ ] **Step 4: Commit.** `evolve(15): step tables, rules versions and their DB rules, steps routes (S15-R1..R3); migration 0075`.

