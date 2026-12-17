### Spec Compliance (✅ / ❌ file:line; ⚠️ cannot verify)
- ✅ `step-state` (`server/src/cli/evolve-missions.ts:1045-1079`, `stepState`) answers everything the brief lists:
  - `ended`, also when no step governs;
  - `planRequests`, the governing step's requests that have a phase, in every state, oldest first, with exactly the keys `{id, fn, phase, attempt, state, reason, at}`;
  - `phase` and `attempt` on pending and claimed requests, null when absent;
  - `rules.frozenAt`, which is version 1's `frozen_at` (a subselect), not the highest version's;
  - `rules.rules` as schema 1 or 2.

  The existing keys are unchanged, so a step 15 runner sees extra keys only.
- ✅ `step-file` (`evolve-missions.ts:1233-1253`):
  - Input: `{fn, ...params}` goes through the contract's `parseStepRequest`, so only contract words, integers and 40-hex shas get in (the S16-R4 boundary). A `fn` key inside `params` is refused, and so is a request without a phase (exit 2).
  - Filing: rows are inserted with `requested_by 'runner'` and the `phase` and `attempt` columns.
  - Exactly once: an existing (step, phase, attempt) key answers `{ok:true, existed:true}`. A lost race goes through `on conflict do nothing`, which covers Task 2's `evolve_step_requests_phase_once` (checked in `/home/luca/AXION-s16-t2`).
  - Refusals: `no_such_step`, `step_closed` (item 12) and `busy`.
- ✅ `step-pin` (`evolve-missions.ts:1261-1289`, `stepPin`) follows S16-R3:
  - it parses the input in the `pinned` form, schema 2 only;
  - it locks the step row;
  - `already_pinned`: any `frozen_by 'runner'` row already exists;
  - `not_build`: the previous version is not schema 2 with a build pool and no `STEP_PIN_FIELDS`;
  - `differs`: `canonicalJson(withoutPin(new))` is not equal to `canonicalJson(prev.rules)`;
  - it copies the previous version's code pins, sets `frozen_by 'runner'`, writes one F1 event with actor `runner`, and writes an audit row;
  - trigger errors go through `stepDbRefusal`.

  0076's pin trigger messages all start with `evolve_step_rules:`, and its bench-run message keeps 0075's text, so the `rules_final` regex at `:1111` still matches.
- ✅ `step-freeze` (`evolve-missions.ts:1116-1143`):
  - `by: 'runner'` is refused before the user lookup;
  - schema 2 is stored in the `frozen` form: a build pool carrying a pin field is exit 2, and so is a reserve pool without its two pins;
  - any freeze after a runner version is `rules_final`.

  The controller accepted schema 2 here.
- ✅ `step-event` (`evolve-missions.ts:1191-1215`):
  - fn `plan` with actor `runner` is accepted;
  - `mark`, `phase` and `attempt` are checked against the contract's lists when present;
  - a unique violation on a plan event is answered `existed: true` under a savepoint, so the transaction stays usable.
- ✅ `step-close`, ruling A (`evolve-missions.ts:1159-1176`):
  - pending and claimed requests become `refused` with reason exactly `the step ended`, in the same transaction;
  - `ready` is not required;
  - step 15's behaviour is otherwise unchanged.
- ✅ Item 9 (`server/src/evolve-loop/store.ts`, `benchTaskCounts` step mode): an unstamped batch A screen run counts only if `b.started_at` is earlier than version 1's `frozen_at`. A step with no version 1 compares against NULL, so none of its unstamped runs count.
- ✅ Item 10 (`store.ts`, step 13 mode): `step_number is null` is applied to both the counts and the `seconds` query.
- ✅ Wrappers (`evolve/runner/effects.ts:894-1007`, `stepcli.ts`):
  - `stepFile` answers `{id|null, existed}` and `stepPin` answers `{version, sha256, previous}`. Both pass refusals through and throw on a bad answer.
  - `stepState` defaults `ended`, `planRequests`, `phase`, `attempt` and `frozenAt` when an older image omits them. A test with a step 15-shaped answer covers this.
  - `stepEvent` passes `existed` through, and `stepFreeze` takes `AnyStepRules`.
  - `loop.ts` needs no edit, because `MissionCli extends StepCli` (`loop.ts:174`).
- ✅ Step 15 tests the diff did not touch still hold:
  - `evolve15-screen-counts.test.ts`: its unstamped `u-1` starts on 2026-11-30, before `frozenStep`'s `now()`, so item 9 keeps it.
  - `evolve13-screen.test.ts`: it has no stamped runs.
  - The step-close test in `evolve15-step-cli` inserts no requests, and no old test expects a valid schema 2 freeze to fail.
- ✅ Anti-gaming:
  - refusal words are fixed;
  - error texts name a field, never a value (test at `evolve16-step-cli.test.ts:155-156`);
  - the server tests use 9xx fixtures;
  - no task id, check name or rate appears in code, comments, test names or the commit message.

  There is one fixture nit (Minor 6).
- ⚠️ I could not verify any DB-backed test by running it, because they need 0076.
- ❌ One new DB test cannot pass as written (Important 1).

### Strengths
- `step-pin` refuses in the order S16-R3 gives:
  - `already_pinned` comes before `not_build` and `differs`;
  - the comparison uses the contract's own `withoutPin` and `canonicalJson` against the stored jsonb, so it matches what 0076's trigger repeats in SQL;
  - the code pins come from the previous version, and the input schema has no field for them.
- `step-file` is exactly once by two mechanisms: a pre-check under the step row lock, and `on conflict do nothing`. A concurrency test covers it.
- `step-event` handles a repeated plan mark with a savepoint, so the transaction stays usable. A test writes a note right after a repeated mark to prove it.
- The runner's `stepState` now parses the rules with the host copy (the `frozen` form, then `pinned`) instead of only checking their shape.
- Item 9 handles a step with no version 1 safely: the NULL bound counts none of its unstamped runs.
- The tests are thorough:
  - every refusal word;
  - seven separate `differs` edits;
  - a direct-SQL trigger check;
  - ruling A, including done and refused requests and other steps' requests being left alone;
  - item 9 with runs on either side of the freeze;
  - item 10, including seconds.
- The report is candid about the type ripple and the gap in the `ready` key.

### Issues

**Critical:** none.

**Important**

1. **One new test cannot pass: `server/test/evolve16-step-cli.test.ts:163-165`** (test at `:159`, "refuses an unknown step and a closed or abandoned one").
   - **What:** the test sets step 901 to `closed`, then runs `update evolve_steps set state = 'abandoned' where number = 901`.
   - **Why it fails:**
     - 0075's `evolve_step_state_guard` (`server/migrations/0075_evolve_steps.up.sql:86-88`) allows only draft→frozen|abandoned and frozen→closed|abandoned.
     - closed→abandoned therefore raises "the state moves only forward", and the test throws.
     - The abandoned refusal and the `busy` check after it never run.
     - Task 2's 0076 does not change this guard, so the controller's DB run of this file will fail.
   - **Also:** the title claims "the idempotent answer still holds there", but no line files `{phase:'build', attempt:1}` again on the closed step.
   - **Fix:**
     - Abandon a separate step. For example, `buildStep(903)` followed by frozen→abandoned, or create a draft and abandon it.
     - After the close, add `expect(ok(await file(901, 'F2', BUILD))).toEqual({ ok: true, existed: true })`.

**Minor**

2. **`step-file` does not check the step or the plan** (`evolve-missions.ts:1233-1253`).
   - **What:** it does not require the step to be `frozen`, or the phase to be in the highest version's `plan.phases`. A draft step, or a `build` phase on a reserve-pool step, gets filed.
   - **Why:** the CLI is the boundary "by mechanism" (S16-R3/R4). Refusing F2 once a runner version exists is a cheap extra check, the same one S16-R1 states for the site's retry.
   - **Fix:** add these refusals, or record in the ledger that the runner is trusted here.

3. **Plan events do not have to carry a `mark`** (`planSummary`, `evolve-missions.ts:1191-1197`).
   - **What:** `mark`, `phase` and `attempt` are each checked only when present.
   - **Why:** a plan event with no mark, or a `ready` mark without a phase and an attempt, puts NULL into the unique key, so it is not exactly once. The implementer flagged the `ready` case for Task 8.
   - **Fix:** require `mark` for fn `plan`, and require `phase` and `attempt` unless the mark is `ready`. Or record in the ledger that Task 8 writes `ready` once.

4. **A closed step can get the wrong refusal word** (`evolve-missions.ts:1134`).
   - **What:** the runner-version pre-check in `step-freeze` runs before `freezeRules`' closed check, so a pinned step that was later closed answers `rules_final` instead of `step_closed`.
   - **Fix:** check the step state first. Cosmetic.

5. **The wider type leaves `step status` wrong** (`evolve/runner/steps/command.ts:167`).
   - **What:** widening `rules.rules` to `AnyStepRules` adds a type error. At run time, `axion-evolve step status` on a schema 2 step runs the schema 1 `checkPool` and prints a misleading pool line.
   - **Why it is not caught:** the strip-types runner has no type check.
   - It is disclosed, together with Task 1's errors at `:120`, `:125` and `:132`, and needs to be on Task 8's list.

6. **One fixture uses the real build range** (`evolve/runner/effects16.test.ts:41`).
   - **What:** it uses `missionFrom: 314, missionTo: 400`, the design's real build range. The server test uses 901–950.
   - **Fix:** a range is a selector, not a task id, but use 9xx for consistency.

7. **Item 10 also drops the stamped runs' `seconds`** (`store.ts`).
   - **What:** this goes beyond the literal "counts exclude stamped runs".
   - **Why it is probably right:** it is consistent with a step's runs belonging to its own caps, and it is disclosed.
   - **Action:** the controller should accept or reject this explicitly in the ledger.

8. **Note for the whole-branch review:** the wrapper's throw was a guard, and it is gone.
   - **Before:** a pending `plan` or `stop` request made `stepState` throw, so the tick stalled.
   - **Now:** the request reaches `steps/tick.ts`. There, `parsed()` (`:250-259`) returns null for F2, `plan`, `stop` and F3 `{mode:'select'}`, and `serve()` (`:264-271`) refuses each of them unclaimed as `invalid` or `f2`. Nothing falls through to running F1, F3 or F5, so this is not a safety issue.
   - **Why it still matters:** a plan-filed F2 (attempt 1) or a site `stop` would be refused and use up an attempt. Nothing calls `stepFile` yet, so this is latent, but the tick must learn these requests (Task 8) before anything files them.

### Assessment — Task quality: Needs fixes
The production code meets the brief and the binding rulings:
- S16-R1: exactly-once filing, and `planRequests` in step-state;
- S16-R3: the pin's preconditions, refusal order, canonical comparison and copied code pins;
- S16-R4: the parameter boundary, through the contract's allow-list;
- S16-R6: items 9 and 10;
- ruling A;
- step 15 compatibility: extra keys only, plus wrapper defaults.

I found no correctness defect in the CLI, store or wrapper logic. The one Important item is a test defect: a new DB test asks for a state change that 0075's guard forbids, so it will fail when the controller runs it, and its idempotency claim has no assertion. Fix that test and this can be approved. The Minor items can be deferred or recorded in the ledger.

### Review method
- **Reading:** I read the diff (1649 lines) once, in passes: the CLI and store first, then the runner wrappers and types, then the tests. I ran no tests.
- **Out-of-diff checks:**
  - 0075's state guard;
  - Task 2's `0076_evolve_step_plan.up.sql` in `/home/luca/AXION-s16-t2`: index names, the widened fn CHECKs and the pin trigger's messages;
  - the contract's `parseStepRules`, `parseStepRequest`, `withoutPin` and `canonicalJson`;
  - `freezeRules` and `rulesSha256` in `steps.ts`;
  - the runner's `stepState` consumers: `screen.ts`, `steps/tick.ts` (`kindOf`, `parsed` and `serve`) and `steps/command.ts`;
  - step tests the diff did not touch: `evolve15-screen-counts` (top), `evolve15-step-cli` step-close, and `evolve13-screen`.
- **Git:** I made one read-only `git log -1` call, to see the commit message.
