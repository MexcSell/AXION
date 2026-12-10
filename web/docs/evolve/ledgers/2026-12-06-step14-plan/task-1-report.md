# Task 1 report: budget fixes M2 and M6 (S14-R7)

Status: DONE_WITH_CONCERNS. Commit: see `git log -1` on evolve-step14 ("evolve(14): weekly minimum 120 and cycle reserve 110 ...").

## Changes
- `shared/contracts/src/evolve-loop.ts`: `EVOLVE_BENCH_WEEKLY.min` 60 -> 120. The server schema (`server/src/evolve-loop/schemas.ts`) reads the constant (no typed 60 there or in routes), so it follows.
- `evolve/runner/population.ts`: `cycleReserveMin` 70 -> 110, comment cites S14-R7. Comments updated in `rejudge.ts` and `selfimprove.ts` (no typed 70 left).
- Migration 0074 (`server/migrations/0074_evolve_weekly_min.{up,down}.sql`): up = update 1..119 -> 120, then drop and re-add `evolve_settings_bench_weekly_minutes_check` (0 or 120..10080). Down = `drop constraint if exists` + re-add with 60..10080. Name: 0072 added the check inline on the column, so Postgres named it `<table>_<column>_check`, as the repo already relies on for 0067's cycles check (0072 up drops it by that name with a plain drop; down files use `if exists`). Up uses a plain drop (the repo pattern), down uses `if exists`.
- Web (for grep): the help range is built in `web/src/help/pages/evolve-loop.ts` line 23 by string concatenation from `EVOLVE_BENCH_WEEKLY.min`/`.max` (import added; no typed 60 or 10080). The settings validation message is built in `web/src/features/evolution/EvolutionSettings.tsx` `benchErrors` (line 109) from `EVOLVE_BENCH_WEEKLY.min`/`.max`; the two comments there now say "EVOLVE_BENCH_WEEKLY.min..max". The input's `max` also comes from the constant (unchanged). No web unit test (dropped per controller).

## Tests
- Runner: `population.test.ts` (constants pin 110; `cycleBudget` edges derived from `POPULATION.cycleReserveMin`, plus `EVOLVE_BENCH_WEEKLY.min >= reserve`), `selfimprove.test.ts` (budget reasons derived from `POPULATION`; the 170-minute fixture became `CYCLE_WEEK_EDGE`). No pins in `cli.test.ts` or `limits.test.ts` needed changing.
- Re-judge interplay (notable): with the cycle reserve (110) above the re-judge reserve (80), the cycle's edge (130 of 240) is now below the re-judge's (160). The old scenarios "member held back while the cycle runs in the same tick" cannot occur. I rewrote three tests in `selfimprove.test.ts` (the re-judge budget test, the S13-R6 "165 minutes" test, the S9-R5 no-weekly-budget test) to the new geometry: over 160 -> neither starts, cycle records `budget`; 131..160 -> a member starts and no cycle; and the rejudge.ts comment was rewritten accordingly. Matches the spec's "cycle at 130 or less, re-judge member at 160 or less".
- Server (not run, per instructions): new `server/test/evolve14-weekly-min.test.ts` (constant, schema, migration shape and lint, constraint name, DB bounds, up step raising 60/90/1/119 to 120 while leaving 0, 120, 121, 240, 10080, down step re-allowing 60 and re-runnable, PUT 119 -> 400, 120 -> 200, 0 -> 200). Updated pins in `evolve9-no-limit.test.ts`, `evolve3-web-parts.test.ts` (range built from the constant) and `evolve3-missions-cli.test.ts` (settings-set 60 -> 120, 59/60/119 refused).

## Results
- Runner suite: 849 pass, 0 fail. `server` tsc exit 0, `web` tsc exit 0.

## Concerns
- Install=deploy: after 0074, a step 13 image still running could accept 60..119 through its older API and hit the new CHECK (500). Live holds 0 and the controller deploys together, so low risk; the migration is not expand-only in that sense.
- The re-judge/cycle ordering change above is a behavioral consequence of S14-R7 that the spec text implies but does not spell out; the reviewer may want to confirm.
- 0074 down presumes the column exists (as 0072 up leaves it); running 0072 down first and then 0074 down would fail.
- Server vitest not run by me; the migration-test flow runs 0072's down/up inside `evolve9-no-limit.test.ts` and then inserts only cycle values, which still works.

## Fix round 1
- Important 1: `server/test/evolve3-api.test.ts` now imports `EVOLVE_BENCH_WEEKLY`; the range-edge PUT and its stored-value assertion use `EVOLVE_BENCH_WEEKLY.min` (was 60), the 400 list gains 60 and `min - 1`, and the stale comment says "0 or EVOLVE_BENCH_WEEKLY.min..max". A grep of server/test, web/src and the runner tests found no other test that PUTs or stores a weekly value in 1..119 expecting success (coverage.test.ts uses 0, strategy-store uses 240).
- Important 2: `evolve14-weekly-min.test.ts` drops the `[1, 120]` case (the down state's check cannot hold 1); title now says 60..119.
- Minor 2 (duplicate `put` helper): shared through a `helpers()` function. Minor 1 (exact-SQL pin duplicates the DB test): left as is, since the shape pin is cheap and not a one-line change. Minor 3 (STATE.md text): left for the step 14 STATE update, which must state the new minimum.
- Both type checks exit 0; no vitest run.
