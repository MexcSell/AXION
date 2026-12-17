# Task 3 report: the mission CLI and the runner wrappers

Status: DONE_WITH_CONCERNS. Commit f2c22078 on branch s16-t3 (worktree /home/luca/AXION-s16-t3):
"evolve(16): step-file, step-pin, step-state ended and plan requests; counts bounded by the freeze (S16-R1, R3, R6)".

## First concern: step-freeze now stores schema 2 (the brief says "as before")
Task 1 made `step-freeze` refuse schema 2 (inline check, "stored by a later step 16 task"). Task 1's review says Tasks 2 and 3 lift the freeze refusals, and
no other task's brief touches the CLI, so I lifted it here: `parseStepRules(b.rules)` in the default `frozen` form (schema 1; schema 2 with a reserve pool carrying its two
pins, or a build pool with none). A human freeze can never carry a pin field of a build pool (exit 2). `freezeRules` (steps.ts, Task 2's file) is untouched: the CLI casts
`rules as StepRules`. No test pinned the old refusal (the `{...RULES, schema: 2}` malformed sample in evolve15-step-cli still gives exit 2).

## Implemented
Server CLI (server/src/cli/evolve-missions.ts), all strict JSON, fixed refusal words, header doc updated:
- `step-file {number, fn, params}`: parses `{fn, ...params}` with the contract's `parseStepRequest` (a `fn` key inside params is refused); the request must carry a phase and an
  attempt (unphased requests, F1, F4, F5, stop are exit 2); inserts as `requested_by 'runner'` with `phase`/`attempt` columns. Order: no_such_step, existing (step, phase, attempt) key ->
  `{ok:true, existed:true}` (even on an ended step), step_closed (closed/abandoned, item 12), busy (10 open), then `insert ... on conflict do nothing` (a race gives existed). Answer `{ok:true, id}`.
- `step-pin {number, rules}`: `parseStepRules(rules, 'pinned')` (else exit 2); locks the step; order of refusals: no_such_step, step_closed, already_pinned (any frozen_by 'runner' row), not_build
  (no previous version, or previous is not schema 2 with a build pool without pin fields), differs (canonicalJson(withoutPin(new)) vs the stored previous rules), then insert version+1 with the previous
  code pins and `frozen_by 'runner'`, F1 event actor runner (summary version, rulesSha256, pins, previousSha256, pinned, poolCount), audit `evolve.step.pin`. DB trigger errors map through `stepDbRefusal`
  (a bench run already carrying the step is `rules_final`). Answer `{ok, version, sha256, previous}`.
- `step-freeze`: schema 2 (above); `by: 'runner'` refused as exit 1 `no_such_user` before the user lookup; any freeze after a runner version is `rules_final` (pre-check under the step lock).
- `step-event`: fn `plan` and actor `runner` were already in the enums (Task 1); added: for fn plan, `mark`/`phase`/`attempt` (when present) must be from their contract lists (exit 2); a unique violation
  on a plan event is caught with a savepoint and answered `{ok:true, number, existed:true}` (the transaction stays usable).
- `step-close` (ruling A): same transaction marks every pending/claimed request of the step `refused`, reason `the step ended`; does not require `ready`.
- `step-state`: adds `ended` (numbers of closed/abandoned steps; also answered when no step governs), `planRequests` (governing step, phase not null, all states, oldest first, `{id, fn, phase, attempt, state, reason, at}`),
  `phase`/`attempt` (null if none) on pending and claimed requests, `rules.frozenAt` (version 1's frozen_at). Existing keys unchanged.
- `bench-task-counts` (server/src/evolve-loop/store.ts, outside the brief's file list but where the SQL lives): item 9: unstamped batch A screen runs count only if `started_at` < version 1's `frozen_at` (no version 1 -> none);
  item 10: without a step filter, `step_number is null` in both the counts and the `seconds` query (decision: the stamped runs' seconds are left out too).

Runner (evolve/runner/stepcli.ts types, effects.ts wrappers; loop.ts needed no change because `MissionCli extends StepCli`):
- `fx.missions.stepFile({number, fn, params})` -> `{ok:true, id|null, existed}` or `{ok:false, refusal}`; `stepPin({number, rules})` -> `{ok:true, version, sha256, previous}` or refusal; `stepEvent` returns `existed: true` when the CLI says so;
  `stepFreeze` takes AnyStepRules.
- `stepState()`: `rules.rules` is AnyStepRules (host `parseStepRules` 'frozen', else 'pinned'; unparsable throws), `rules.frozenAt` (null from an older image), requests/claimed carry `phase`/`attempt` (null default),
  `ended` and `planRequests` default to `[]`; request fn checks now use STEP_REQUEST_FN_NAMES (so a pending plan or stop no longer throws), new host copy STEP_REQUEST_STATE_NAMES.
- Deferred finding fixed: the 81-character samples now use the key `reason` (evolve15-step-cli.test.ts, effects.test.ts, plus the step-events sample in effects.test.ts).

## Tests
- NEW evolve/runner/effects16.test.ts (6 tests, canned CLI answers incl. a step 15-shaped step-state): PASS. TDD evidence: run against the pre-change effects.ts/stepcli.ts it was 6 fail / 0 pass; after: 6 pass.
- Whole runner suite `node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 1052 tests, 1051 pass, 0 fail (1 skipped). effects.test.ts: 87/87 after updating the step 15 expectations (frozenAt null, ended/planRequests, phase/attempt null).
- `cd server && npx tsc --noEmit -p .` exit 0; `cd web && npx tsc --noEmit -p .` exit 0. Non-DB guards `evolve15-runner-copies`, `evolve15-runner-imports`, `evolve16-contract`: 34/34 pass.
- NEW server/test/evolve16-step-cli.test.ts (DB-backed, NOT run): registration and host-copy pins; step-file (happy, existed in every request state, concurrent race, planRequests in step-state, bad input exit 2, no_such_step/step_closed/busy);
  step-pin (happy incl. code pins, F1 event, audit, step-state frozenAt; already_pinned before differs; differs on seven edits; not_build for schema 1, schema 2 reserve, draft; no_such_step/step_closed/rules_final via a stamped run; exit 2 shapes;
  direct-SQL trigger check); step-freeze schema 2 and `by: 'runner'`; step-event plan (existed, mark/phase/attempt bounds); step-close ruling A; bench-task-counts item 9 (runs either side of the freeze, step never frozen) and item 10.
- Step 15 DB tests updated by reading (not run): evolve15-step-cli (no-step shape, rules.frozenAt, requests phase/attempt, ended), evolve15-step-events (claimed phase/attempt), evolve15-screen-counts (without step: unstamped runs only, seconds 40),
  evolve2-runner-bodies (fake MissionCli names stepFile/stepPin).

## DB test files for the controller (run on the tree merged with Task 2: step-state now selects phase and attempt, so every step-state test needs migration 0076)
server/test/evolve16-step-cli.test.ts (new), evolve15-step-cli.test.ts, evolve15-step-events.test.ts, evolve15-screen-counts.test.ts, evolve13-screen.test.ts, evolve2-runner-bodies.test.ts.

## Files changed
server/src/cli/evolve-missions.ts, server/src/evolve-loop/store.ts, evolve/runner/effects.ts, evolve/runner/stepcli.ts, evolve/runner/effects.test.ts, evolve/runner/effects16.test.ts (new),
server/test/evolve16-step-cli.test.ts (new), server/test/evolve15-step-cli.test.ts, evolve15-step-events.test.ts, evolve15-screen-counts.test.ts, evolve2-runner-bodies.test.ts. steps.ts untouched.

## Self-review and concerns
- Assumptions about Task 2's unseen migration: the names in the brief (phase/attempt columns, unique indexes, widened fn CHECKs). `on conflict do nothing` (no target) covers whatever the index is named. The direct-SQL trigger test and the
  `rules_final` mapping (0075's "a bench run already carries" message must survive) depend on the trigger as briefed.
- A `ready` plan mark without phase and attempt is not exactly-once in the DB (the key columns are null, nulls are distinct): Task 8 must write `ready` once itself or give it a phase/attempt.
- Decisions beyond the brief: step-file accepts `plan` (it carries a phase) but refuses unphased requests, and applies `busy`; step-event existed answer keeps `number`; `by: 'runner'` answers `no_such_user`; wrapper `frozenAt` is nullable; stepFile returns `{id|null, existed}`.
- Type ripple: `evolve/runner/steps/command.ts:167` (`checkPool(s.rules.rules, root)`) is a new runner type error from widening `rules.rules` to AnyStepRules; it sits next to three already there from Task 1 (command.ts 120, 125, 132). Not covered by the server/web tsc (strip-types runner); checked with an ad-hoc tsconfig. Task 8 or whoever rewrites command.ts should fix all four.
- The step 15 runner's step-state wrapper (the installed image's) throws on a pending plan/stop fn; that comes from the contract, not this code.
- Anti-gaming: no task id, check name, per-task result or rate in any reason, summary, test name, comment or commit message; fixtures are synthetic (9xx steps, T-9xx ids as in step 15's tests).

## Fix round 1 (task review, Important test defect)
- server/test/evolve16-step-cli.test.ts, test "refuses an unknown step and a closed or abandoned one": the closed -> abandoned update would raise in 0075's state guard. Now: step 901 is closed (step_closed for attempt 2),
  and an abandoned step is a separate step 903 (buildStep, then frozen -> abandoned), refused with step_closed.
- The title claim is now asserted. step-file checks an existing (step, phase, attempt) key BEFORE the closed check, by design (a restart replays safely), so after the close
  `file(901, 'F2', BUILD)` is expected to answer `{ok:true, existed:true}`; that assertion was added (the title is kept).
- evolve/runner/effects16.test.ts: build pool fixture `missionFrom: 314, missionTo: 400` -> `901, 950`.
- Commands: `cd server && npx tsc --noEmit -p .` -> exit 0, no output. `cd evolve/runner && node --test --experimental-strip-types effects16.test.ts` -> tests 6, pass 6, fail 0.
- The DB test is not run here (the controller runs it merged with Task 2).
