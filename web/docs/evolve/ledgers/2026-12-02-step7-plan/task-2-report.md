# Task 2 report: server, migration 0070, store, CLI, API (evolution step 7)

Branch evolve-step7. Commits: `6ff587cd evolve(7): server: migration 0070, population store, CLI and API`, `dc96671c evolve(7): server: live counts only for changes that went live`.

## What was implemented

- **Migration 0070** (`server/migrations/0070_evolve_population.up.sql` / `.down.sql`): tables `evolve_population` (pk tenant, bench_base, version; FK to evolve_strategies; check in_pool <=> left_at null; fitness/novelty 0..1), `evolve_selections` (pk tenant, id; weights jsonb array <= 5; neighbours int[] <= 2; index on at desc), `evolve_bench_margins` (margin 2..4, flips >= 0). CHECK widening of `evolve_bench_runs.state` (+`raced-out`) and `purpose` (+`aa`, `seed`) by drop and re-add of the same name on the same table (the c80 exception). The down file narrows the CHECKs back (deleting the rows that use the new values first) and drops the three tables; it is re-runnable (drop if exists, then add).
- **Store** (`server/src/evolve-loop/store.ts`): `benchResultRuns`, `benchUsage`, `listPopulation`, `setPopulationMember`, `recordSelection`, `listSelections`, `readMargin`, `raiseMargin`, `currentBenchBase`, `lineage`, `liveByVersion`. `decideStrategy` now takes `againstVersion` and refuses `active_changed` (also when absent) and `idea_changed` against the ACTIVE's idea guidance; `parent_not_active` is gone. `insertCandidate` already accepted any existing parent.
- **CLI** (`server/src/cli/evolve-missions.ts`, header comment updated, `STEP4_STDIN` extended, `COMMANDS` extended): `bench-results`, `bench-usage` (S7-R17 semantics), `population-list`, `population-set`, `selection-record`, `bench-margin`, all strict zod. `bench-start` accepts `aa`/`seed`; `bench-end` accepts `raced-out` (`z.enum(BENCH_RUN_STATES).exclude(['running'])`); `bench-cached` unchanged (`done` only). `strategy-decide`: `bench.againstVersion` (optional in the bench schema, required by a refine when `state: 'active'`; exit 2 without it). `config` answers `population: true` (top level, next to `settings`; step 6 had no config capability flag, only `settings.outcomeEnabled`, so this is a new top-level key).
- **API**: `GET /evolve/population` (admin) returns `{benchBase, margin, flips, members, lineage, selections (last 10), live}`; base = newest bench run's base.
- **Shared contract** (`shared/contracts/src/evolve-loop.ts`): `BENCH_RUN_STATES`+`raced-out`, `BENCH_PURPOSES`+`aa`,`seed`, `StrategyBench.againstVersion?`, `EVOLVE_MARGIN`, `PopulationMemberDto`, `SelectionWeightDto`, `SelectionDto`, `PopulationDto`. Also `metric-guard.ts` note for the fixture, contract `validators.ts`/`registry.ts`/`coverage.test.ts` (route registered and exercised).
- **`server/src/cli/e2e-strategy-fixture.ts`**: keeps its step 4 rows and output keys; additionally seeds the pool (v1 active 7/12 novelty 0.62, v3 9/12 0.41 in pool; v2 left "near duplicate of v1"), margin 3 with 2 flips, one selection (`e2e-selection-1`, seed `e2e-cycle-1`, v3 chosen, neighbour v1); prints a new `population` key.

## TDD evidence

RED (before any implementation; new tests only):
```
cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve7-population-store.test.ts test/evolve7-population-cli.test.ts test/evolve7-population-api.test.ts
 Test Files  3 failed (3)
      Tests  60 failed | 4 passed (64)      (e.g. "TypeError: liveByVersion is not a function")
```
GREEN after implementation: `Test Files 3 passed (3), Tests 64 passed (64)`.

Final run of everything relevant (4 workers max):
```
test/evolve4-* evolve3-* evolve5-* evolve6-* c80-migration-lint evolve7-* evolve3-migration test/contracts test/c66-metric-guard-route
 Test Files  18 passed (18)   Tests  229 passed (229)
```
(then the store/api/coverage files again after the `live` change: 29 passed). `npx tsc --noEmit -p .` in web/: clean. In server/: exactly one error, `test/evolve2-runner-bodies.test.ts(260): Property 'benchTasksV1' is missing in type ... RunnerEffects`. It is not mine: T3's commit b0019f15 made `benchTasksV1` required in `evolve/runner/effects.ts`, and the fake runner in that test was not updated (T3/T4 follow-up).

Tests named by the brief are present: `population-set upserts and the active cannot leave`, `bench-results returns done and raced-out of any age, only that base`, `bench-usage splits week and one-off`, `margin is raise-only and 2..4`, the three `decide:` tests, per-command strict-schema tests (unknown key, out-of-range, no stdin), `config reports population: true`, admin-only API test (403 for a member), `0070 passes the c80 lint`, and `an older reader of bench-cached ignores raced-out, aa and seed rows`. Also: the widened CHECKs and the down file run (down, narrow, up again, down again).

## Existing tests changed (consequences of the new rules)

`evolve4-strategy-store/-routes/-cli`, `evolve3-missions-cli` (config shape), `evolve2-runner-bodies` (config keys include `population`), `contracts/coverage` (againstVersion on promotions, a population row, a left member, live counts): promotions now pass `bench.againstVersion`, the stale-parent test became an `active_changed` test.

## Self-review findings, decisions and concerns (for the controller)

1. **Known red test owed to T4b (masked by `benchTasksV1`):** in `server/test/evolve2-runner-bodies.test.ts`, "a screened-out candidate ..." and "promote, rollback, and a cooling-off ..." fail. The first fails because of T3's `benchTasksV1` (not mine). The second sends `strategy-decide` active with a bench without `againstVersion` (the fake at line ~182 and `evolve/runner/selfimprove.ts:749`), which the new server answers with exit 2. `selfimprove.ts:760` also still matches `parent_not_active` (now `active_changed`). T4b must (a) put `againstVersion` into `bench` on promotion, (b) match `active_changed`, (c) update the fake runner for `benchTasksV1`. `bench.againstVersion` sits inside `bench` (S7-R8: "the bench gains againstVersion"); a top-level `againstVersion` on the CLI body is exit 2.
2. **`live.built` meaning:** counts distinct improve missions with a `live`-outcome change row under that version (rejected and rolled-back changes are not counted; injected demo runs and deleted missions are excluded; kept/reverted come from the mission's current-commit outcome record, like `outcomeOf`). The first commit counted any change row; `dc96671c` restricted it to live. One-line change (`c.outcome = 'live'`) if the controller wants all claimed changes.
3. **Guesses beyond the brief:** `bench-margin` flips is raise-only too (greatest of stored and given); a first call with only `flips` creates the row with margin 2; `population-set` `reason` is refused (exit 2) when over 300 characters (not clipped), and is stored only when leaving (`left_reason`); joining keeps `joined_at` while in the pool and restarts it on re-join; a row created already out of the pool gets `joined_at` = creation time; `selection-record` with an existing id is a no-op `{ok}` (retry-safe) and refuses an unknown `chosenVersion` (`no_such_strategy`); `population-set` refuses an unknown version (`no_such_strategy`); the seed is a string (<= 80 chars), as in Task 1's `drawParent(seed: string)`; `weights[].fitness` may be null (an unscored member), `weight` 0..1000.
4. **`schemas.ts` untouched:** it holds only the settings/pause schemas shared by the API and CLI; the new commands' schemas are CLI-only and live next to the step 4 ones in `evolve-missions.ts`.
5. **bench-cached test note:** the "older reader" test excludes aa/seed/raced-out rows by state (running, stopped, raced-out); a `done` aa run IS returned by `bench-cached` (the test pins that), as the brief says "`done` only".
6. **Fixture not executed through the real browser script:** `./scripts/api-e2e.sh api-evolve-strategy.mjs` failed here for environment reasons (no `E2E_DATABASE_URL` in `server/.env`, API got 502), so no browser script ran. I ran the fixture body instead (a temporary copy with the e2e-URL guard replaced by a schema in `axion_test`, deleted afterwards) twice in a row against a freshly migrated schema: both runs succeeded and printed the new `population` key; rows verified (pool v1, v3; v2 left; margin 3/flips 2; one selection). The committed file keeps its guard unchanged.
7. No sibling manifests list the evolve test files (grep for `evolve6-outcome-cli`, `0069_evolve_outcome`, `evolve4-strategy`: only comments and the 0069 test itself).
8. The c80 baseline fixture is unchanged; the generic "every migration outside the baseline passes the lint" test now lints 0070 (clean).

## Files

Created: `/home/luca/AXION-s6/server/migrations/0070_evolve_population.up.sql`, `.down.sql`, `/home/luca/AXION-s6/server/test/evolve7-population-{store,cli,api}.test.ts`.
Modified: `server/src/evolve-loop/{store,routes}.ts`, `server/src/cli/{evolve-missions,e2e-strategy-fixture}.ts`, `shared/contracts/src/{evolve-loop,metric-guard}.ts`, `server/test/contracts/{coverage.test,registry,validators}.ts`, `server/test/evolve{2-runner-bodies,3-missions-cli,4-cli,4-strategy-routes,4-strategy-store}.test.ts`.
