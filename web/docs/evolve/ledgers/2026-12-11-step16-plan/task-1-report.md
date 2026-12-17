# Task 1 report: the contract, schema 2, and its host copies

Status: DONE_WITH_CONCERNS. Commit e57c756a "evolve(16): rules schema 2 (plan, build pool, pin forms), plan requests and events, summary string keys (S16-R1, R3; S16-R10 items 4, 11)" on evolve-step16.

## Implemented
- shared/contracts/src/evolve-steps.ts: STEP_PHASES, STEP_PLAN_MARKS, STEP_WAITING_ON, STEP_ATTEMPTS, STEP_EVENT_FNS (+plan), STEP_REQUEST_FNS (F1..F6, plan, stop), StepRequestFn, STEP_PIN_FIELDS, StepPoolReserve/StepPoolBuild/StepRules2/AnyStepRules/StepRulesForm, parseStepRules(x, form = 'frozen') (schema 1 body unchanged, same check order; schema 2 per form), withoutPin, new StepRequestParams (F2, F3 select form, F6 result, plan, stop), STEP_SUMMARY_STRING_KEYS (+ enforced in parseStepSummary), StepPhaseDto, StepDto gains draftRules/phases/waitingOn/attention, StepEventDto.fn = StepEventFn, StepRequestDto.fn = StepRequestFn.
- evolve/runner/stepcli.ts: host copy of all of it (slice of the contract copied; checkStepSummary enforces the string keys; STEP_EVENT_FN_NAMES + 'plan'; STEP_REQUEST_FN_NAMES, STEP_PHASES, STEP_ATTEMPTS, STEP_PIN_FIELDS, STEP_SUMMARY_STRING_KEYS).
- web/src/features/evolution/stepHash.ts: UNCHANGED. It holds no copy of the parsers: it imports canonicalJson from the contract and has only its own sha256Hex.
- Summary string keys, from grep of every step 15 writer (f2-build, f3-calibrate, f4-review, f5-golive, f6-release, screen.ts, server steps.ts freeze event, close note): stage, phase, refused, sha12, from12, to12, version, rulesSha256, previousSha256, state, from, reason (F3 refusals) + new mark, waitingOn, kind, reason, + verdict. NOTE: no writer and no fixture uses `verdict`; it is in the list only because the brief's test requires `{verdict:'x'}` to pass. Fixtures (evolve/runner/steps/fixtures/*.json) hold no string summaries.

## Tests and results
- server/test/evolve16-contract.test.ts (new, pure, 21 tests): PASS.
- evolve/runner/stepcli16.test.ts (new, 7 tests; differential against the contract): PASS.
- server/test/evolve15-runner-copies.test.ts extended (plan constants, schema 2 / request / summary differential, and the 72c9cbc6 hash through contract, host copy and web stepHash.ts via vi.mock('@contracts')): PASS (8 tests). The web has no unit runner, hence this case.
- server/test/evolve15-runner-imports.test.ts: PASS.
- All 32 runner test files (evolve/runner/*.test.ts, steps/*.test.ts): 0 failures.
- `cd server && npx tsc --noEmit -p .` exit 0; `cd web && npx tsc --noEmit -p .` exit 0.
- NOT run (DB-backed, controller): evolve15-steps, evolve15-step-cli, evolve15-step-events, contracts/coverage and the rest.

## TDD evidence
- RED (contract): `cd server && npx vitest run test/evolve16-contract.test.ts` before implementing -> "Tests 18 failed | 3 passed (21)" (no schema 2, no new exports).
- GREEN: same command after -> "Tests 21 passed (21)".
- RED (host copy): the host test was written AFTER the implementation. RED shown by stashing stepcli.ts: `SyntaxError: The requested module './stepcli.ts' does not provide an export named 'STEP_ATTEMPTS'`, pass 0 / fail 1. GREEN: `node --test --experimental-strip-types stepcli16.test.ts` -> pass 7 / fail 0.

## Files changed (beyond the brief's three; needed so both type checks pass and step 15 keeps behaving)
evolve/runner/screen.ts, evolve/runner/steps/tick.ts, server/src/cli/evolve-missions.ts, server/src/evolve-loop/steps.ts, server/test/contracts/validators.ts, web/src/features/evolution/StepRules.tsx, StepTimeline.tsx; tests edited: evolve/runner/steps/scrub.test.ts, evolve/runner/effects.test.ts, server/test/evolve15-steps.test.ts, evolve15-step-cli.test.ts, evolve15-runner-copies.test.ts.

## Interim guards later tasks must remove or replace
- Site freeze route and CLI `step-freeze` refuse schema 2 (schema1 helper in steps.ts; inline check in evolve-missions.ts).
- Site requests route refuses F1, F2, plan, stop, F3 select form and F6 with a phase (F6 `result` without phase is accepted).
- screen.ts governing-step read returns null for schema 2.
- tick.ts `parsed()` treats F2/plan/stop/F3 select/F1 schema 2 as outside the allow-list; kindOf keeps an empty-params F6 as 'f6' (same reason text as step 15).
- Web: checkRulesText refuses schema 2; the rules card shows no rows for schema 2; freeze form draft only from schema 1; F6 Run now sends { fn: 'F6', kind: 'result' }.
- steps.ts StepDto placeholders: draftRules null, phases [], waitingOn null, attention false.

## Step 15 behaviour that changed (deliberate, per the brief)
- `{fn:'F6'}` is now refused by parseStepRequest (kind required); step 15 tests updated to `{fn:'F6', kind:'result'}`.
- Any string summary under a key outside the list is refused (parseStepSummary throws; scrubSummary returns null instead of dropping the key). Step 15 tests that used `note`/`edge`/`s` keys were changed to `reason`.
- Applies on READ too: effects.ts stepEvents and server summaryOf re-parse stored summaries. A stored event with an unlisted string key would read as empty (server) or make stepEvents throw (runner). I could not query live data; the grep of all writers found no other key.

## Interpretations
- F6: `phase` and `attempt` both or neither. F3 with `mode` is the select form only (exact keys). poolCount range stays 1..10000 for build pools.
- Error fields: plan problems report 'plan.phases'; pin presence problems report 'pool'; value problems report the specific field.

## Self-review
- No task id, text, check name in any error text, test name, comment or message. Contract stays dependency-free (structuredClone is a global; no node:*).
- Schema 1 parse keeps the original check order (parseTail `between` callback checks the pool's number fields at the old position).
- Concern: screen.ts and the tick silently ignore schema 2 until the runner task.

## Fix round 1 (review: three Important findings)
1. server/test/evolve15-steps.test.ts: the PUT-draft expectation now has draftRules: null, phases: [], waitingOn: null, attention: false. Grepped server/test and web/scripts for full-StepDto equality: only that assertion deep-equals a StepDto. evolve15-step-cli.test.ts:84 is a step-state answer (not a StepDto); web/scripts/api-evolve-steps.mjs builds a mock server body and asserts no equality on it (left unchanged).
2. evolve/runner/screen.ts: governingStep now returns 'plan' when the governing step's raw rules have `schema !== 1`, checked BEFORE parseStepRules (so a pinned version 2 no longer throws), and readState answers off for it; it never falls through to step 14's reserve path. New test in screen.test.ts: a frozen schema 2 governing step (build pool, and the pinned form) in a world where step 14's path would run (a control assertion shows that) gives state off, screeningStep 'none', no bench start, nothing prepared. Verified RED against the previous screen.ts (pass 36 / fail 1), GREEN after (pass 37 / fail 0).
3. F1 rules parse by schema in both copies (contract parseStepRequest, stepcli.ts): schema 2 in the 'draft' form, schema 1 'frozen'. Samples added in evolve16-contract.test.ts, stepcli16.test.ts (differential) and evolve15-runner-copies.test.ts: a schema 2 reserve pool without pins passes F1; with pins it is refused; a build pool with a pin is refused; step 15's fixture still passes.

Commands and results:
- `cd server && npx vitest run test/evolve16-contract.test.ts test/evolve15-runner-copies.test.ts test/evolve15-runner-imports.test.ts` -> Test Files 3 passed, Tests 34 passed (the copies test is pure).
- `cd evolve/runner && node --test --experimental-strip-types <file>` -> screen.test.ts pass 37 / fail 0; stepcli16.test.ts pass 7 / fail 0; effects.test.ts pass 87 / fail 0; steps/tick.test.ts pass 18 / fail 0.
- `cd server && npx tsc --noEmit -p .` and `cd web && npx tsc --noEmit -p .` exit 0.
- Not run (controller): evolve15-steps (the fixed assertion), evolve15-step-cli.
