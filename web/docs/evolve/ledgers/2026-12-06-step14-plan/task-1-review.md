# Task 1 review (545b152e, S14-R7)

## Spec verdict
Spec: compliant on the code (constants, migration, web, runner), with test gaps. Two server tests will fail when the controller runs them (details below); fix both before the gate closes.

- Contract: `EVOLVE_BENCH_WEEKLY = { min: 120, max: 10080, default: 240 }` (shared/contracts/src/evolve-loop.ts:24). OK.
- `POPULATION.cycleReserveMin = 110`, comment cites S14-R7 (population.ts:47-51). OK. No other typed 70 for the cycle reserve in evolve/runner, server/src, web/src, shared (grepped; the reason text builds from POPULATION).
- Migration 0074 up: update 1..119 -> 120, drop `evolve_settings_bench_weekly_minutes_check`, re-add as `= 0 or between 120 and 10080`. 0 stays 0. Constraint name matches Postgres's default for 0072's inline column check (`<table>_<column>_check`, same rule 0072 relies on for 0067's cycles check). The update runs under the old 60.. check, and 120 satisfies it, so the order is sound. Down: `drop ... if exists` + re-add with 60..10080. OK. The c80 lint does not apply (evolve_settings is not append-only).
- Help text (web/src/help/pages/evolve-loop.ts:23) and settings message (EvolutionSettings.tsx:109) build the range from `EVOLVE_BENCH_WEEKLY.min/.max`. grep for typed 60/120/10080 in both files: none (the only 60 hit is an unrelated "7 days" text at help line 69). OK. Zod schema reads the constant (schemas.ts:19). OK.
- Default 240: cycle starts at <=130, member at <=160. `population.test.ts` derives the edges from POPULATION (240 - R) and `selfimprove.test.ts` from RJ_WEEK_EDGE/CYCLE_WEEK_EDGE. Runner suite run by me: 849 pass, 0 fail.
- Rewritten re-judge/cycle tests still hit their boundaries: edge+1 of re-judge -> neither starts, cycle records `budget`; exactly RJ edge -> a member starts; 135 min is asserted to lie between CYCLE_WEEK_EDGE and RJ_WEEK_EDGE; the cycle exact-edge (`CYCLE_WEEK_EDGE`) test starts a cycle. The flip of order (cycle edge below re-judge edge) is the spec's own 130/160; the controller ruled it accepted.

## Findings

### Important
1. server/test/evolve3-api.test.ts:67 and :69 still PUT `benchWeeklyMinutes: 60` and expect 200 and a stored 60. With min 120 the PUT is 400, so "PUT settings: 0 = no limit ... the range edges (S9-R1)" fails (`expect(edges.status).toBe(200)`), and the `evolve3-api` suite goes red. The brief named "the server tests that pin 60"; this one was missed. Fix: use `EVOLVE_BENCH_WEEKLY.min` or 120 at both lines; also update the stale comment at :50 ("0 or 60..10080").
2. server/test/evolve14-weekly-min.test.ts:63 (the up-step loop): the case `[1, 120]` does `await put(1)` while the DB is in the down state (check 0 or 60..10080, restored by the DOWN before/within the loop), so `put(1)` throws a check violation and the test fails before the up step runs. Rows 1..59 cannot exist under the 60 check. Fix: drop `[1, 120]` from the table (60, 90 and 119 already cover the raised band), or for the low band test the update statement alone against rows inserted with the constraint dropped.

### Minor
1. evolve14-weekly-min.test.ts:36-41 pins the exact SQL text of the migration (statement strings); a harmless reformat breaks it. Acceptable for a migration, but it duplicates the DB test below; keep one.
2. evolve14-weekly-min.test.ts:55 and :60 define the same `put` helper twice; small duplication.
3. web/docs/improve/STATE.md:59 still says "benchWeeklyMinutes (default 240; 0 or 60..10080)": it sits in the step 9 section (history) so it is arguably correct as written; the step 14 STATE update should state the new minimum.

## Cannot verify from diff
- Server vitest was not run (as instructed). Findings 1 and 2 come from reading: for 1, PUT 60 -> 400 follows directly from `zeroOr(min,max)`; for 2, the down state's check is in 0074 down. The other new assertions (constraint name query, PUT 119/120/0 with `body.settings`, `makeTestApp({ staffingStepMs })` + `withAdmin`) match the patterns in evolve9-no-limit.test.ts and evolve3-api.test.ts.
- Install=deploy exposure (step 13 image after a Guard rollback gets a 500 on PUT 60..119): the controller accepted it; unchanged here.
- Whether the web "Settings input's min" needs setting: the input receives only `max` (BENCH_TEXT/benchWeeklyMinutes); it had no `min` before and no 60 is typed, so nothing to change.
