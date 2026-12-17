### Spec Compliance (✅ / ❌ file:line; ⚠️ cannot verify)

How I reviewed:
- I read the diff once, in four passes (1600 lines).
- I made one check outside the diff for each named risk:
  - the contract's `parseStepRules` forms;
  - coverage's exercised.ts and validators.ts;
  - the step 15 CLI queries in server/src/cli/evolve-missions.ts;
  - the task-1 report and progress.md, for coverage history.
- I re-ran no tests.
- Line numbers refer to the files in /home/luca/AXION-s16-t2.

**Migration 0076** (server/migrations/0076_evolve_step_plan.up.sql)
- ✅ `evolve_steps.draft_rules jsonb null`, with an object CHECK: 0076 up.sql:8.
- ✅ `phase` (CHECK in the 5 phases) and `attempt` (CHECK 1..3), plus the both-or-neither CHECK (a controller ruling): up.sql:12-15.
- ✅ The unique partial index on requests: up.sql:16. It uses `(tenant_id, step_number)` because the table has no `step_id`, which is equivalent.
- ✅ The fn CHECKs are widened by a drop and a re-add under the same name (requests add `plan` and `stop`, events add `plan`): up.sql:19-22.
- ✅ `evolve_step_events_plan_once` on (tenant, step, phase, attempt, mark) where fn = 'plan': up.sql:25.
- ✅ The S16-R3 pin trigger: up.sql:33-74, the same trigger with a new function body, so the 0075 count stays.
  - The 0075 checks run first, so a stamped run still makes the rules final.
  - Every version after a runner version is refused (:53).
  - A runner version needs all of these:
    - the previous version is schema 2, a build pool, with no pin field (:56-60);
    - all three pin fields, on a build pool (:62-64);
    - `rules - 'pool'` equal, and the pool minus the pins equal, both compared with `is distinct from` (:66-68).
  - A non-runner build pool with any pin field is refused (:70).
- ✅ The down file restores 0075's guard body, and a test compares the two bodies.
  - It re-adds the narrow checks `not valid` only when plan or stop rows exist.
  - Up, down, up is tested.

**Store** (server/src/evolve-loop/steps.ts)
- ✅ `writeDraft` takes `rules?` and checks it in the draft form. An edit without rules keeps the stored ones: steps.ts:192-203.
- ✅ `readStep` returns `draftRules`, `phases`, `waitingOn` and `attention` (steps.ts:150-165):
  - each phase shows its latest start, done or failed mark, or `todo` without one;
  - `waitingOn` comes from the newest plan event;
  - `attention` follows the brief;
  - an ended step answers null and false, as the controller ruled (:155-158).
- ✅ `fileRequest` refuses on `closed` and on `abandoned` (item 12): steps.ts:274.
- ✅ `endStep` (steps.ts:342-358):
  - refuses while the build runs;
  - close needs a frozen step whose newest plan mark is `ready`;
  - refuses pending and claimed requests with 'the step ended';
  - writes a `note` event.

**Routes** (server/src/evolve-loop/steps.ts)
- ✅ All routes use `requireAdmin`. Retry, stop, close and freeze also use `requireFirstAdmin` (:437, :460, :484, :503).
  - Bodies are checked by hand (`exactBody`, :371). They accept only fixed words, and anything else gets a 400 with a fixed text.
  - Every 409 text is fixed and names only a state.
  - The requests route refuses F2, plan, stop, the F3 select form and F6 with a phase, and accepts `{fn:'F6',kind:'result'}` (:529).
- ✅ A build retry is refused after the pin (controller ruling): steps.ts:310-313.
- ✅ The freeze takes `{}` (the draft rules, :242) or `{rules}` (controller ruling).
  - It parses schema 2 in the `draft` form (:442), not literally the `frozen` form. That is the right call:
    - shared/contracts/src/evolve-steps.ts:274-284: the frozen form *requires* a reserve pool's two hashes;
    - the F1 request parser (:343) parses schema 2 in the draft form, which *forbids* them;
    - so the frozen form would file F1 rows that the runner refuses.
  - Neither form lets a build pin field through, which is the point of the ruling.

**Tests and evidence**
- ✅ The step 15 image's queries run on schema 76 beside a plan request and a plan event: server/test/evolve16-steps.test.ts:162-219.
  - The step-state and step-events SQL matches evolve-missions.ts:1021-1029 and :1048 in the worktree.
- ✅ The tests the brief lists are present:
  - every trigger case;
  - 403 for a member, and for a non-first admin on the owner routes;
  - the wrong-state 409s with no row (double retry, close before `ready`, abandon while the build runs at test :599-603);
  - `fileRequest` on a closed step;
  - up, down, up.
- ❌ The gate has a failing test: server/test/contracts/coverage.test.ts, whose block at :742-767 this task added, fails with 25 entries (I-1).
- ⚠️ Abandon while the build runs: the design and the brief disagree.
  - The design, S16-R2, says "Abandon then files the owner's `stop`".
  - The brief says 409 with no row. The code follows the brief (steps.ts:348).
  - This needs a controller ruling, not an implementer change.
- ⚠️ I did not verify the type check (brief Step 3) myself. The report claims `tsc --noEmit` exit 0 for server and web.
- ⚠️ I could not run anything on the DB. I rely on the controller's 307/308; the one failure is I-1.

### Strengths

- The trigger is tight and checks things in the right order:
  - the bench-run finality, the version sequence and "pinned" all come before the runner branch;
  - `is distinct from` means a missing key refuses instead of passing as NULL;
  - the human-pin refusal applies only to `source = 'build'`, so a reserve pool's own fields and schema 1 are untouched.
- The migration really is expand-only:
  - a pure test checks that the only drops are the two fn checks and that no trigger is created;
  - it runs the c80 lint, with the two step tables append-only;
  - the down body is checked byte for byte against 0075.
- The phase map comes from `plan` events in their own query, not from the DTO's 200-event list. The 230-notes test (:440) proves it.
- Retry builds its request with a `switch` over fixed phase words and re-runs `parseStepRequest`, so the route cannot store a shape the runner would refuse.
- Double retry is refused twice over: by an explicit pre-check (:315) and by the unique index, which maps to a 409.
- The anti-gaming and boundary rules hold:
  - 400 texts are fixed and name no key or value, and a test checks that hostile values are not echoed;
  - audit details hold only numbers, fixed words and ids;
  - fixtures use 9xx numbers and repeated-character shas.
- The tenant files are updated consistently: each new route has a swap case and a WRITE_EXCEPTIONS line.

### Issues

**Critical:** none.

**Important**

**I-1: server/test/contracts/coverage.test.ts:740-767 and server/test/contracts/exercised.ts. The coverage run fails with 25 entries.**

What: the coverage test requires each nullable field of a route's response to be non-null, and each object array to be non-empty, in at least one call to that route. The only exception is a regex in exercised.ts with a reason, and exercised.ts has no step entries. I traced about 10 of the 25 entries to these causes:
- `GET /evolve/steps` is called at :740, before steps 902-904 exist. So `[].phases[]`, `[].draftRules` and `[].waitingOn` are never filled.
- The freeze is only called on step 901, which has no draft rules, so `.draftRules` is never non-null.
- `GET /evolve/steps/:n .phases[].reason` is never non-null: the only late GET is on 903, whose build is running. A GET on 902, which has a failed mark with a reason, would fill it.
- Retry, stop and close are each called once, on steps with no F5 go-live, no event text and no refused request. So `.golive`, `.events[].textMd` and `.requests[].reason` are never filled, and close's `.requests[]` is never non-empty.
- `PUT /evolve/steps/:n .phases[].at` and `.reason` can never be non-null: PUT edits drafts only, and a draft has no plan marks.

Why: a gate test is red, in a file this task changed. The report suggests the new block covers the routes.
- History: Task 1 added these DTO fields as placeholders and did not run coverage (task-1 report:18). So the red probably dates from Task 1.
- This task is the one that makes the fields real, and its block is the place where the fix belongs.

Fix: work from the controller's full list of 25, not only the causes above. For each entry, either exercise it or add an honest reason:
- move or repeat `GET /evolve/steps` after the step 16 block;
- add a `GET /evolve/steps/902`;
- call `POST …/freeze` with `{}` on a published draft that has draft rules, before its runner freeze;
- before the owner calls on one of 902-904, seed an F5 event with text, an event with `text_md`, and a refused request with a reason;
- or add exercised.ts entries with reasons, in the style of `ONE_OUTCOME` at exercised.ts:11, for:
  - the owner routes' single outcomes;
  - `PUT /evolve/steps/:n .phases[].(at|reason)` (a draft has no plan marks by construction).

Then re-run coverage.test.ts.

**Minor**

- **M-1: steps.ts:448.** Two statements share one line (`if (r.kind === 'pinned') …;        if (r.kind === 'closed') …`). Split them.
- **M-2: steps.ts:399.** `dbRefusal` matches `/pool pin/`, so it maps "only the runner writes a pool pin" and "a pool pin follows a schema 2 build pool…" to "The pool is pinned, so the rules are final.". Those errors mean something else.
  - No route can reach them today, because the draft form forbids pins.
  - Match `/pool is pinned/` only, and let the rest fall to the generic 409.
- **M-3: steps.ts:242-245.** `requestFreeze` checks `no-rules` before the step's state. `{}` on an abandoned step without draft rules answers 400 rather than 409 "closed or abandoned". Check the state first.
- **M-4: steps.ts:342-343.** `endStep` takes `by` and discards it (`void by`).
  - The note summary cannot hold a user id (aggregates only), and the route's audit carries the actor.
  - Say so in the doc comment, or drop the parameter, which the brief does name.
- **M-5: steps.ts:315.** The `filed` check counts a request at attempt n+1 in any state. If the runner refuses that request without writing a `failed` mark for attempt n+1, Retry stays blocked for good.
  - Handoff note for Tasks 3 and 8: the runner must always write the mark.
- **M-6: up.sql:25.** The plan-once index does not dedupe a `ready` mark that has no `phase`, because NULLs are distinct. The test itself writes two `ready` marks (test :431, :433).
  - Handoff note for Task 8: write `ready` with a phase, or dedupe it in the runner. The implementer flagged this too.
- **M-7: steps.ts:118-122.** `plannedOf` falls back to the draft's plan when the top version is schema 1.
  - Example: a step drafted with schema 2 rules, then frozen through a schema 1 `{rules}` amendment, would show phases its frozen rules do not have.
  - This is unlikely. To avoid it, use the draft's plan only while `state = 'draft'`.
- **M-8: steps.ts:171.** `readSteps` now makes two more queries per step, so a list of 50 steps runs about 300 queries. Acceptable at the current scale; noted only.

### Assessment

**Task quality: Needs fixes.**

The implementation matches S16-R1, R2 and R3 and the controller's rulings:
- the trigger is correct and well tested;
- the migration is expand-only, with a faithful down file;
- the store and the routes keep the owner-only and fixed-word boundary;
- the step 15 image's SQL is shown to run on schema 76.

It cannot be approved while coverage.test.ts, which this task changed, fails with 25 entries (I-1). The fix is limited to the test fixtures and exercised.ts reasons, plus a re-run. M-1 to M-3 are cheap to do in the same pass. M-5 and M-6 are handoff notes for Tasks 3 and 8. The gap between the design and the brief on abandon while the build runs needs a controller ruling, not an implementer change.
