# Task 2 report: migration 0076, the server store and the routes (S16-R1, R2, R3; S16-R10 item 12)

Tree /home/luca/AXION-s16-t2, branch s16-t2, two commits: 67e7633c (the work) and a follow-up (see `git log`): a build retry is refused once the pool is pinned (S16-R2), and the step 15 image test now runs its old queries beside a plan request and a plan event.

## Implemented

- server/migrations/0076_evolve_step_plan.up.sql and .down.sql:
  - `evolve_steps.draft_rules jsonb null`;
  - `evolve_step_requests.phase` (CHECK in the five phases), `attempt` (CHECK 1..3), a both-or-neither CHECK, and the unique index `evolve_step_requests_phase_once (tenant_id, step_number, phase, attempt) where phase is not null`;
  - the fn CHECKs widened by drop and re-add under the same name, in separate statements (the c80 lint rule): requests add `plan` and `stop`, events add `plan`;
  - the unique partial index `evolve_step_events_plan_once (tenant_id, step_number, summary->>'phase', summary->>'attempt', summary->>'mark') where fn = 'plan'` (verbatim, plus the tenant and step columns; there is no `step_id`);
  - the pin trigger by `create or replace function evolve_step_rules_insert_guard()`: no new trigger, the 0075 count of 10 stays. The new checks:
    - after a `runner` version, every version is refused (message "the pool is pinned");
    - a `runner` version needs a previous schema 2 build pool with no pin field, all three pin fields, `rules - 'pool'` equal and `pool - pins` equal (all with `is distinct from`, so a null refuses);
    - any other `frozen_by` whose build pool carries a pin field is refused ("only the runner writes a pool pin"). Applied only to `source = 'build'`, so schema 1 and a reserve pool's own two fields are unaffected.
  - The down file restores 0075's guard body byte-identically (a test compares the bodies) and re-adds the narrow checks. It adds them `not valid` only when plan or stop rows exist (events cannot be deleted), so up, down, up gives equal snapshots on an empty schema.
- server/src/evolve-loop/steps.ts:
  - `writeDraft` takes `rules?: StepRules2`, re-checked in the draft form and stored as `draft_rules`; an edit without rules keeps the stored ones.
  - `readStep` and `readSteps` return `draftRules`, `phases`, `waitingOn` and `attention`. The Task 1 placeholder and its comment are gone.
    - `phases` is the latest start, done or failed mark per phase of the plan, `todo` with attempt 0 and null time and reason otherwise. The plan is the highest rules version's if schema 2, else the draft's, else empty.
    - The plan events are read in their own query (`at desc, id desc`, limit 500), not from the DTO's capped 200 events.
    - `waitingOn` is the newest plan event's `summary.waitingOn` if it is a contract word.
    - `attention` is true for a published draft, or when `waitingOn` starts with `owner`.
    - An ended (closed or abandoned) step has `waitingOn` null and `attention` false. This is my refinement: the `ready` event stays newest forever, so without it a closed step would keep its badge.
  - `fileRequest` refuses on closed and abandoned (kind `closed`), and stores `phase` and `attempt` in their columns while keeping them in `params`.
  - New store functions:
    - `retryPhase`: needs a frozen step, the phase in the plan, its latest mark `failed`, attempt < 3, and no request at attempt+1. It builds F2, `plan`, F3 select or F6 result from the plan alone and passes it through `parseStepRequest`.
    - `requestStop`: needs a frozen step with the build running and no open stop.
    - `endStep(c, tenant, n, outcome, by)`: refuses while the build runs. Close needs a frozen step whose newest plan event has mark `ready`. A draft can only be abandoned. It marks pending and claimed requests `refused` with the exported `STEP_ENDED_REASON = 'the step ended'`, moves the state, and writes a `note` event (actor owner, summary `{state, from}`).
  - `requestFreeze(c, tenant, n, rules | null, by)`: null uses `draft_rules`. New result kinds are `no-rules` and `pinned`. "Unchanged" compares schema 2 pairs without the three pin fields (`withoutPin`), so a draft never differs from a runner-filled reserve version. `freezeRules` now takes `AnyStepRules`.
  - The schema 2 refusal of the freeze (Task 1's interim guard) is gone.
  - Routes, fixed 409 texts that name the state and never a value:
    - PUT takes `rules?`;
    - freeze takes `{}` or `{rules}`;
    - new `POST /evolve/steps/:n/retry`, `/stop` and `/close`, all `requireFirstAdmin`, with hand-checked bodies (a fixed 400 text, no zod message that could quote a key or value).
    - The requests route keeps refusing F1, F2, plan, stop, F3 select and F6 with a phase, and accepts `{fn:'F6',kind:'result'}`.
    - The "abandoned" 409 text on requests is now "closed or abandoned".
    - `dbRefusal` maps the pin trigger errors to 409 "The pool is pinned, so the rules are final."
    - Audit actions: `evolve.step.retry`, `evolve.step.stop`, `evolve.step.close`.

## Existing files changed because the new routes and columns break them (not in the brief's file list)

- server/test/evolve15-steps.test.ts: the up/down/up test ended with `migrate(up)` to latest and expected the 0075 snapshot. It now stops at 75.
- server/test/contracts/registry.ts: three route entries. The inventory test fails without them.
- server/test/tenant/writes.ts: three WRITE_EXCEPTIONS lines.
- server/test/tenant/swap.ts: three swap cases (steps 4, 5, 6, which no case creates, so 404 each run).
- server/test/contracts/coverage.test.ts: a block with steps 902, 903 and 904, each given schema 2 draft rules through PUT, frozen as the runner would, plan events seeded. It makes a 2xx call for retry (failed batchA), stop (running build) and close (ready), plus a GET.

The step 15 freeze tests post `{rules}` and still pass: a body with `rules` is an amendment. `{}` with no draft rules gives 400, as before.

## Tests written (server/test/evolve16-steps.test.ts, 29 tests)

- Pure (3, run):
  - the fixtures parse in their forms;
  - the migration is expand-only (the only drops are the two fn checks, no trigger created) and passes the c80 `lintMigration` with `evolve_step_rules` and `evolve_step_events` as append-only;
  - the down file restores the 0075 function body.
- DB (26, not run):
  - up, down, down, up, down, `migrate up` snapshot equality;
  - a down with plan and stop rows in place;
  - the c80 append-only guards;
  - the step 15 image's queries copied from b321fbc8 (step-state's four, step-events, step-create, step-publish, step-request, the draft and freeze writes), run on schema 76 with a plan request (phase columns set) and a plan event present before the old queries;
  - every trigger case: human pin refused for each field, a reserve pool's pins allowed, one pin accepted, later versions refused, a pin on a human amendment, and nine refused pin shapes;
  - unique and CHECK behaviour of the new columns and indexes;
  - PUT with rules (nine bad shapes);
  - freeze from the draft: `{}`, the amendment, equal rules for build and reserve, pinned, no rules, pending, unknown;
  - the phase map and `waitingOn` and `attention` through every mark, with a closed step, and with 230 notes (the event list capped at 200);
  - 403 for a member and for a non-first admin on retry, stop and close, plus 12 hostile bodies;
  - retry for each of the five phases, a build retry after the pin, (row shape, columns, `parseStepRequest` round trip, audit) and its 409s (draft, not in plan, not failed in three states, double retry, the cap, ended step, open-request cap);
  - stop;
  - close and abandon: the 409 matrix with no row or state change, abandon while the build runs files no stop, and the close at ready (refused reasons, done and refused kept, note event, audit, nothing fileable afterwards);
  - `endStep` on the store;
  - the requests route's 400s for F2, plan, stop, F3 select and F6 with a phase, and the F6 result accepted;
  - `fileRequest`'s columns and the unique-key failure.

## Verification run

- `cd server && npx tsc --noEmit -p .` exit 0, and `cd web && npx tsc --noEmit -p .` exit 0.
- `npx vitest run test/evolve16-steps.test.ts -t pure`: 3 passed (the lint of 0076 included).
- Other pure suites that read files I changed: evolve15-runner-imports, evolve15-runner-copies and evolve16-contract (34 passed); c80-migration-lint `-t fixtures` (41 passed, 3 skipped); `node --experimental-strip-types --test evolve/runner/steps/separation.test.ts` (3 passed; it is a node:test file, not vitest).
- TDD: the DB tests were not run (not allowed). There is no failing-first evidence for them, and I could not run the migration SQL against Postgres. Manual review only.

## DB test files for the controller to run

1. server/test/evolve16-steps.test.ts
2. server/test/evolve15-steps.test.ts (up/down/up pinned to 75; the 0075 trigger count 10 must still hold)
3. server/test/c80-migration-lint.test.ts (0076 is outside the baseline, so it is linted) and server/test/c80-guards.test.ts, server/test/c86-guards.test.ts (the generic append-only guards over every migration)
4. server/test/contracts/inventory.test.ts and server/test/contracts/coverage.test.ts (new routes; the new 902 to 904 block)
5. server/test/tenant/real.test.ts, vis.test.ts, c81-swap.test.ts, c81-forged.test.ts, c81-fixes.test.ts (they read WRITE_EXCEPTIONS and SWAP_ID_EXTRA); the mutants-* and vis-mutants-* files in that directory if the controller runs them as part of the gate
6. server/test/evolve15-step-cli.test.ts and server/test/evolve15-step-events.test.ts (step 15 SQL on the new schema)
7. Tests that run `migrate down` through every migration: server/test/agents.test.ts, audit-chain.test.ts, c70-holdout.test.ts, c59-fix.test.ts, eval-evidence-db.test.ts

## Concerns and notes for the controller

- Task 3's `step-file` must write `phase` and `attempt` columns exactly as `fileRequest` does, and keep both in `params`. Its `step-close` must use the reason `the step ended` (`STEP_ENDED_REASON`).
- The plan-once index is verbatim from the brief. A `ready` mark with no `phase` is never deduplicated by it, because NULLs are distinct. This holds only if Task 8 writes a phase on `ready`, or dedupes it itself (the runner writes it "once").
- A published draft has `waitingOn` null (it is read from plan events only) and `attention` true (per the brief). Task 9 should not expect `owner-freeze` for a draft.
- Deviation from the brief, for a ruling: the freeze body is `{}` or `{rules}` (the brief says `{}`). I kept `{rules}` as the amendment path (step 15's tests and the swap case use it, and it lets the owner amend a frozen step before the pin). Consequence: `{rules}` on a draft files F1 with rules that may differ from the stored `draft_rules`. A freeze with no draft rules and no body rules gives 400 (`The step rules are not valid.`).
- Beyond the brief: the both-or-neither CHECK on `phase` and `attempt`. Task 3 wrote its `step-file` SQL without seeing it; it must set both or neither.
- Beyond the brief: Retry of `build` is refused (409) once the pool is pinned, as S16-R2 says F2 is.
- Abandon while the build runs answers 409 and files nothing. The owner presses Stop first, then Abandon.
- Retry does not check that earlier phases are done; the runner governs order.
- A step 15 style frozen step (schema 1, no plan) cannot be closed through the new route (no `ready`). It can only be abandoned there. Closing it stays with the CLI.

## Fix round 1 (review I-1: coverage.test.ts red with 25 entries)

I could not run the DB test, and I did not have the controller's list of 25. I derived the entries from the test's rule (`unexercised` in contracts/walk.ts: an object array that is always empty, or a nullable field that was null in some call and never non-null, over all calls of one route). Then I changed the fixtures so the owner routes see a rich step. Changed files: server/test/contracts/coverage.test.ts and server/test/contracts/exercised.ts. Not run; the controller must run coverage.test.ts.

Fixtures (steps 902 to 904, before the owner's calls):
- Each gets an F5 event with text and checks (fills `.golive`, `.golive.checks[]` and `.events[].textMd`) and a refused request with a reason (fills `.requests[].reason`).
- `GET /evolve/steps/902` is called on the failed phase (fills `.phases[]`, `.phases[].at` and `.reason`, `.waitingOn`, `.draftRules`).
- `POST /requests` is called on 902 (`F6 result`), so the requests route sees a plan step.
- `POST /freeze` is called as an amendment on 902 (a rich frozen step, so the freeze response has rules, phases, waitingOn, draftRules, golive).
- `PUT` then `POST /freeze {}` is called on a new published draft 905 with draft rules (the draft-rules freeze, `rules` null and `draftRules` non-null).
- A pending F5 request is filed on 904 before the close, so close refuses it with the fixed reason.
- `GET /evolve/steps` is repeated after the block (it ran before 902 to 904 existed, so `[].phases[]`, `[].draftRules`, `[].waitingOn` were never filled).

Exemptions added to exercised.ts (each with an honest reason):
- `PUT /evolve/steps/:n .phases[].at`, `.phases[].reason` and `.waitingOn`: PUT edits a draft only, and a draft has no plan marks and nothing to wait for.
- `POST .../stop .phases[].reason`: stop requires the build to be running; a running phase's mark is a start and has no reason. A reason belongs to a failed mark, which stop's precondition excludes.
- `POST .../close .phases[].reason` and `.waitingOn`: after close the step waits for nothing, and a step closes only at ready, so its phases are done, not failed.

If the controller's list shows an entry I did not predict, it is probably a nullable I did not expect to be null in one of these calls. The fix would be another seed in the same loop.

Ruling noted: the route refuses Abandon with a 409 while the build runs; the web files stop first. No code change.

## Fix round 2 (full-suite failures: c65, c66-contracts, c66-writability)

Tree /home/luca/AXION-s16, branch evolve-step16, commit by path (sha in the reply).

Approach (the controller's direction b, plus optional fields; not direction a):
- I did not change the response of retry, stop or close to an action DTO. The web (Steps.tsx `act`/`took`) puts the returned StepDto into the list and the detail, so a narrower answer would mean a refetch in the web.
- exercised.ts: my five lines (comment and three exemptions) are removed. Its diff against 7f31c94 is one deletion (the anchors line, not mine).
- Contract: `StepPhaseDto.at` and `.reason` are optional (absent when there is none), not nullable. The server omits the keys; `validators.ts` uses `opt`. This leaves no null that can fail to be non-null. The web needed one edit (`phasesOf` no longer writes `at: null, reason: null`); `ph.at` and `ph.reason ?? ...` already read absence correctly.
- `waitingOn` (fixes a gap in my Task 2, since Task 9's web already reads `owner-freeze`):
  - a draft whose design waits for the scrub: `runner`;
  - a published draft: `owner-freeze` (so `attention` is true by the waitingOn rule too);
  - a frozen step: the newest plan event's, as before;
  - a closed step: `controller` when its newest plan event says so (a select that ships still waits for the code go-live), else null;
  - an abandoned step: null.
  A step 15 style pending-scrub draft now answers `waitingOn: 'runner'` (the evolve15 PUT test is updated).
- Draft plan fallback only while the step is a draft (review M-7): a frozen step's phases come from its frozen schema 2 rules only.
- shared/contracts/src/metric-guard.ts: ROUTE_NO_INPUT lines for `POST /evolve/steps/:n/retry`, `/stop` and `/close`, in the step 15 style (tables written, owner only, no scorecard, KPI or dimension row reads them).
- coverage.test.ts: a step 906 (ready, waitingOn controller) is closed, so the close response shows both a null and a non-null `waitingOn`. The round 1 fixtures stay.
- evolve16-steps.test.ts: PUT phases are `{phase, state: 'todo', attempt: 0}` with no `at` or `reason`; a pending draft with rules is `runner`; a published one is `owner-freeze`; a running phase has no `reason` key; a closed step with a `controller` ready mark shows `controller`.

Commands:
- `cd server && npx tsc --noEmit` and `cd web && npx tsc --noEmit`: both exit 0.
- `npx vitest run test/contracts/coverage.test.ts test/contracts/inventory.test.ts test/evolve16-steps.test.ts test/c65-contracts.test.ts test/c66-contracts.test.ts test/c66-writability.test.ts test/evolve15-steps.test.ts --maxWorkers=4`: 7 files, 94 tests passed (first run, the DB tests included).
- `npx vitest run test/tenant/real.test.ts test/tenant/vis.test.ts test/tenant/c81-swap.test.ts test/c80-migration-lint.test.ts test/c80-guards.test.ts test/evolve15-step-cli.test.ts test/evolve15-step-events.test.ts test/evolve16-contract.test.ts test/evolve16-step-cli.test.ts --maxWorkers=4`: 9 files, 142 tests passed.

Notes: web/scripts/api-evolve-steps.mjs stubs still write `at: null, reason: null` and `waitingOn: null` for drafts; they are mocks, the web reads them unchanged, and I did not edit them.
