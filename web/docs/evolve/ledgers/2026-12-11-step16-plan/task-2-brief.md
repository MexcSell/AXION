### Task 2: migration 0076, the server store and routes (S16-R1, R2, R3; S16-R10 item 12); after Task 1

**Files:**
- Create:
  - `server/migrations/0076_evolve_step_plan.up.sql` and `.down.sql`;
  - `server/test/evolve16-steps.test.ts`.
- Modify: `server/src/evolve-loop/steps.ts`.

**Interfaces:**
- Consumes: Task 1's parsers and types.
- Produces (DB):
  - `evolve_steps.draft_rules jsonb null`;
  - `evolve_step_requests.phase text null` (CHECK in `STEP_PHASES`), `attempt int null` (CHECK 1 to 3), and a unique index
    `(step_id, phase, attempt) where phase is not null`;
  - the `fn` CHECKs widened: requests add `plan` and `stop`; events add `plan`;
  - the unique partial index `evolve_step_events_plan_once` on
    `(step_id, (summary->>'phase'), (summary->>'attempt'), (summary->>'mark')) where fn = 'plan'`.
- **The rules trigger** (extends `0075`'s insert guard):
  - With `frozen_by = 'runner'`, all of these must hold:
    - the previous version is schema 2 with a build pool and no pin fields;
    - no runner version exists yet;
    - `rules - 'pool'` equals the previous version's;
    - `(rules->'pool') - '{poolSha256,poolCount,poolFileSha256}'::text[]` equals the previous version's pool;
    - all three fields are present.
  - Any other `frozen_by` whose build pool carries a pin field is refused.
  - Any version after a runner version is refused.
- **Produces (store):**
  - `writeDraft` also takes `rules?: StepRules2`, checked with the `draft` form and stored in `draft_rules`;
  - `readStep` returns `draftRules`, `phases`, `waitingOn` and `attention`:
    - `phases` is the latest `plan` mark per phase, `todo` for phases without one;
    - `waitingOn` comes from the newest `plan` event's summary;
    - `attention` is true for a published draft, or when `waitingOn` starts with `owner`;
  - `fileRequest` refuses on a `closed` or `abandoned` step (item 12);
  - `endStep(c, tenant, n, outcome, by)`:
    - it marks every pending or claimed request `refused`, with reason `the step ended`;
    - close needs the newest plan mark to be `ready`;
    - both are refused while a `build` phase is `running`.
- **Produces (routes)**, all `requireAdmin`; the ones marked owner also `requireFirstAdmin`:

  | Route | Body | Rule |
  |---|---|---|
  | `PUT /evolve/steps/:n` | `{ title, goal, designMd, rules? }` | draft only |
  | `POST /evolve/steps/:n/freeze` (owner) | `{}` | freezes `draft_rules` (published design, draft form valid), filing F1 with them |
  | `POST /evolve/steps/:n/retry` (owner) | `{ phase }` | phase `failed`, attempt < 3; files the phase's request at attempt + 1 (`F2`, `plan`, `F3` select or `F6` result) |
  | `POST /evolve/steps/:n/stop` (owner) | `{}` | `build` running; files `{ fn: 'stop' }` |
  | `POST /evolve/steps/:n/close` (owner) | `{ outcome }` | `endStep` |
  | `POST /evolve/steps/:n/requests` | as step 15 | plus `{ fn: 'F6', kind: 'result' }`; refuses F2, `plan` and `stop` |

  Each 409 has a fixed text that names the state, never a value.

- [ ] **Step 1: Write the failing tests.** These cover:
  - every trigger case above, on the test DB;
  - the step 15 image's queries (copied from b321fbc8's `evolve-missions.ts` `step-state` and `step-event`) running unchanged
    on schema 76 (Review Focus 2);
  - each route as a member (403) and as a non-first admin on the owner routes (403);
  - each wrong-state call (409, no row), including double Retry, Close before `ready`, and Abandon while `build` runs;
  - `fileRequest` on a closed step;
  - up, down, up.
- [ ] **Step 2: Implement the migration, the store and the routes.**
- [ ] **Step 3: Run the server type check.** Expected: exit 0. The controller runs the test.
- [ ] **Step 4: Commit.** `evolve(16): migration 0076 (plan requests and events, draft rules, the pin trigger), retry, stop and close routes (S16-R1..R3)`.

