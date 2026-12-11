# Task 1 re-review: b9249b9f..0540f933

## Verdicts

1. CRITICAL (swap freeze case) - ADDRESSED. `server/test/tenant/swap.ts` now sends `SWAP_STEP_RULES` (valid synthetic rules, made-up hex) to `/evolve/steps/3/freeze`. The body passes `FreezeIn` and `parseStepRules`, so the plain answer is the step lookup: 404, or 403 when the viewer is not the owner. It is stable and not 400. No case creates step 3. A forged body field now makes the strict zod parse answer 400, which c81-swap accepts ("the same answer as without, or 400", c81-swap.test.ts:21). Controller run: c81-swap passes.

2. R6 (freeze files an owner F1 request) - ADDRESSED.
   - Route: `server/src/evolve-loop/steps.ts` `POST /evolve/steps/:n/freeze` keeps `requireFirstAdmin` (403 for a non-first admin) and parses the rules with `parseStepRules` (400 otherwise). It calls the new `requestFreeze`, which files `{fn:'F1', rules}` through `fileRequest`. It no longer writes a rules version or an event.
   - Refusals in `requestFreeze`: 404 unknown, 409 closed or abandoned, 409 pending-scrub, 409 final (a bench run carries the step), 409 equal to the current version, 409 when the open-request cap is reached.
   - Contract: `shared/contracts/src/evolve-steps.ts` adds `{fn:'F1'; rules: StepRules}` to `StepRequestParams`. `parseStepRequest` handles F1 with `exact(['fn','rules'])` plus `parseStepRules`. F1 is added to `STEP_REQUEST_FNS`; the DB check constraint already allowed F1.
   - `/requests` rejects F1 with the fixed `STEP_REQUEST_INVALID` 400 (steps.ts, the `params.fn === 'F1'` line), so F1 can only come through the owner's freeze.
   - `freezeRules` takes required `codePins` and runs `parseCodePins` first. Empty or malformed pins throw `STEP_PINS_INVALID` before any write. It now appends the F1 event itself, with an `actor` parameter and a `pins` count.
   - Tests: the contract cases, the pins test, the owner-403 test, the F1 request test and the hostile F1 case are in `server/test/evolve15-steps.test.ts`. `coverage.test.ts` was moved to the runner path plus an amendment request.

3. Stamped bench runs can't be deleted - ADDRESSED. `0075_evolve_steps.up.sql` adds `evolve_step_stamp_delete_guard`: `before delete ... for each row when (old.step_number is not null)` with a fixed error text and no "append-only" wording. The down migration drops the trigger and the function, and the trigger count in the test goes from 9 to 10. The name matches `^evolve_step_\w+_guard$`. The new test checks the single-row delete raising, the tenant-wide delete failing as a whole, unstamped deletes still working, and a later version still refused. The migration remains expand-only (create function and trigger only).

4. Pending-scrub title and goal - ADDRESSED. `stepDto` uses `hidden ? STEP_PENDING_TITLE : row.title` and `hidden ? '' : row.goal`, in addition to the design. This applies to GET one and to the list, since both go through `stepDto`. The test asserts the hidden values and that the draft text is absent from the list JSON. It also asserts that the author, and the other admin after publish, see everything.

## New problems from the fix

Critical: 0. Important: 0. Minor: 2.

- Minor: `requestFreeze` compares the rules only with the current version, not with pending F1 requests. An owner can queue the same or conflicting rules several times, up to the cap of 10 open requests. The runner's `freezeRules` returns 'unchanged' for an equal duplicate, so it is harmless. The runner (Tasks 2, 3, 10) should mark such requests refused or done.
- Minor: the new delete trigger also fires on the FK cascade from `tenants`. A tenant with a stamped run can no longer be deleted. No tenant-delete path exists in src or tests, and the append-only tables already behave the same way, so this is probably intended. It should be stated in the design.
- Cosmetic: `r.kind === 'busy' ? 'busy' : r.kind` in `requestFreeze` is redundant.

## Out-of-scope observations

- `server/src/cli/e2e-strategy-fixture.ts:44` deletes all of a tenant's bench runs. It still works on unstamped rows. It would now fail against a tenant that holds stamped runs, which is acceptable for a fixture but worth remembering when the e2e tenant starts running steps.
- Task 2's `step-freeze` must pass non-empty pins. The implementer noted this.
