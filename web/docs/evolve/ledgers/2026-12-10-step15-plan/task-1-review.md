# Task 1 review: contract, migration 0075, store and routes (60bc8623..b9249b9f)

## Spec Compliance

✅ **Spec compliant.** Everything the brief lists for S15-R1, R2 and R3 is in the diff:

- **Contract:** the types match the brief. `parseStepRules`, `canonicalJson` and `parseStepRequest` are there. Hex is lowercase, 40 or 64 characters.
- **DB:** the four tables and the three nullable bench-run columns exist. The 9 plpgsql triggers are all named `evolve_step_*_guard`. The stamp trigger fires on insert and update only for stamped rows.
- **Routes:** all five use `requireAdmin`. Freeze uses `requireFirstAdmin`, which refuses a pending design. Each route writes an `evolve.step.*` audit row.
- **Store functions:** all present, with the brief's signatures. `freezeRules` adds an optional `codePins`.
- **Owner query:** `firstAdmin` is the CLI's query, character for character. Checked against `server/src/cli/evolve-missions.ts:510`.
- **Golive ruling:** `goliveOf` follows the controller's ruling (`steps.ts` lines 67-74). It reads the newest F5 event: `text_md` becomes the line, `summary.stale === true` becomes `stale`, and the `check_*` booleans become the checks in fixed order. It returns null when there is no F5 event.
- **Protected paths:** `protected.txt` adds both paths, citing S15-R1.

The tests cover every bullet in the brief's Step 1.

⚠️ **Cannot verify from the diff:** that the SQL behaves as I read it. The controller's run is the evidence here: 29/29 pass. It includes the race tests and the up/down/up schema-equality test.

The task does not fully pass, because of the c81 failure below. It is a fault in a fixture the implementer added, not in the product code.

## Strengths

**Locking (named risk 1) is right.**
- The rules-insert guard takes `FOR UPDATE` on the step row, and the stamp guard takes `FOR SHARE`. A freeze and a stamp in two transactions are therefore ordered.
- These are volatile plpgsql functions under READ COMMITTED, so the statements that run after the lock wait take a fresh snapshot and see the other side's commit.
- Both orders are tested: a freeze waits for a stamp and is then refused, and two freezes become versions 2 and 3.
- `freezeRules` also locks first. This makes "equal rules" and "next version" race-free.

**Expand-only (named risk 2) holds.**
- The migration adds only nullable columns, column checks, an all-or-none check that existing all-null rows pass, a partial index, new tables and new triggers.
- Both bench-run triggers have `WHEN` clauses, so the step 14 image's unstamped inserts and updates never fire them. This is tested with the raw step 14 statement and with `startBenchRun`/`endBenchRun`.
- Nothing in `server/src` or `evolve/runner` reads `evolve_bench_runs` with `select *`.

**The boundary (named risk 3) holds.**
- The request allow-list is exact-key. It checks length before running the regex, and F1 and F2 cannot be requested from the site.
- Error texts are fixed, and `field` is a schema path. A test pins that `T-901` is not echoed.
- The summary shape is enforced twice: by `parseStepSummary` and by a DB insert trigger. Their key regex and limits agree.
- Free text (title, goal, designMd) goes only to stored columns. No route writes `golive` or a bench run.

**The down migration (named risk 4) is exact and re-runnable.** It drops the 2 triggers, the index, the check, the 3 columns, the 4 tables (with their sequence, indexes and triggers) and the 6 functions. The test compares a full catalog snapshot, function bodies included, against migration 74 and through the runner.

**Anti-gaming (named risk 5) holds.**
- The fixtures use step numbers 901-913 and synthetic shas such as `'a'.repeat(40)`.
- The one id-shaped string, `T-901`, is 9xx.
- No real task id, task text or rate appears in the tests, comments or names. The step numbers 14, 15 and 16 in the route tests are step numbers, not task ids.

**The c80 discovery trap is handled with care.** Only the rules and events guards use the word "append-only". The test checks the catalog.

## Issues

### Critical (Must Fix)

**1. `server/test/tenant/swap.ts:102`: the `POST /evolve/steps/:n/freeze` swap case makes c81 MR2 fail for both the `body` and the `all` forges. This is the controller's failing test.**

*Diagnosis:*
- MR2 tolerates a forged 400 only when the plain answer is not a 400 (`swap.ts:156`: `if (o.status === 400 && p2.status !== 400) continue;`). Otherwise it compares the forged answer byte for byte with plain 2.
- The implementer chose a body that always fails, `{ rules: {} }`. Its plain answer is therefore a 400 from `parseStepRules`: `"The step rules are not valid."` with `fieldErrors {rules: 'not valid'}`.
- The `body` and `all` forges add `tenantId`, `tenant_id` and `tenant` to the body. `FreezeIn` is `.strict()`, so `parse` refuses the forged body first, with `"Some fields are not valid."` and `fieldErrors {_: "Unrecognized key(s) ..."}`.
- The two answers have the same status but different bodies, which is a violation.
- The `query` and `header` forges leave the body alone, which is why they pass.
- The PUT and requests cases pass because their plain answers (200 and 404) are not 400, so the forged 400 is skipped.

*The product is right:* refusing an unknown tenant field with 400 is exactly what MR2 allows. The fixture's own comment, "the freeze body is refused (400) before any step is read", describes the misconception.

*Fix (fixture only):* give the freeze case a valid `StepRules` body (synthetic hex, as in coverage.test.ts) and a step number that no case creates, for example `/evolve/steps/3/freeze`.
- Plain is then a stable 404, or 403 if the swap viewer is not the first admin.
- The forged strict-400 is skipped, as it is for the other two cases.
- Never-created step 3 also avoids freezing the PUT case's step 1, which would make later PUT runs answer 409 and unstable.
- Then re-run `test/tenant/c81-swap.test.ts`.

### Important (Should Fix)

None.

### Minor (Nice to Have)

**1. `server/src/evolve-loop/steps.ts:88`: only `designMd` is hidden for a pending draft.**
- S15-R3 says "a pending draft is shown only to its author". The title (up to 120 characters) and goal (up to 600) are free text from the same unscrubbed PUT, and other administrators see them in full.
- *Fix:* either hide the whole pending draft from non-authors (or blank its title and goal), or make the scrub in Task 3 cover title and goal and state that the design is the only part held back.
- Record the decision so Task 3 and Task 5 agree.

**2. `server/migrations/0075_evolve_steps.up.sql:181-183`: a stamped bench run can still be deleted.**
- With all of a step's stamped runs deleted, a new rules version is allowed again, so "after the first stamped run, the rules are final" does not hold against DELETE. The implementer reported this.
- A tenant-wide delete exists today in `server/src/cli/e2e-strategy-fixture.ts:44`, an e2e fixture.
- *Fix (expand-only):* add a `before delete ... for each row when (old.step_number is not null)` guard. Do not use the word "append-only" in it, to stay out of c80 discovery. Alternatively, record this as an accepted gap.

**3. `server/src/evolve-loop/steps.ts:135` and the freeze route: a site freeze stores `code_pins = {}` in an immutable version.**
- S15-R2's code pins are then empty for that version forever. Unless Task 3 or Task 4 treat empty pins as "refuse to run", a site-frozen step's runs are unpinned.
- This is a cross-task decision the implementer raised. The controller should rule on it before Task 3. Refusing on empty pins is the safe default.

**4. `server/src/evolve-loop/steps.ts:102`: `GET /evolve/steps` makes 4 queries per step, up to 50 steps.** That is 200 round trips at most. It is fine at today's scale. Batching with `step_number = any($2)` would cut it to 4 queries.

**5. The stamp guard does not check the step's state.** A run can be stamped for a closed or abandoned step. Nothing in the spec forbids this. Consider refusing it in the stamp guard, or leave it to the runner.

**6. `freezeRules` refuses a pending design for every caller, the CLI included.** This is correct per S15-R3, but Task 2's `step-create` must store `published` for the controller's own record, or publish before `step-freeze`. Otherwise the controller's freeze path is blocked. This is a hand-off note for Task 2.

## Assessment

**Task quality:** Needs fixes

**Reasoning:** The contract, migration, triggers, locking, store and routes are correct, well tested and meet the brief and the controller's ruling. The one blocker is a fixture fault in `swap.ts:102`: the always-400 freeze swap case conflicts with MR2's rule that a forged 400 is skipped only when the plain answer is not 400. It is a one-line fixture change, then a re-run of c81-swap.
