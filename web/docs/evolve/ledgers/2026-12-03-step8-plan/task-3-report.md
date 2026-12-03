# Task 3 report: server — migration 0071, store, mission CLI, contracts

**Status:** DONE_WITH_CONCERNS (the concerns are about other tasks' files; see Issues)
**Commit:** `dd1c3d0c evolve(8): server: migration 0071, strategy-rejudge, bench-usage re-judge sum, bench-cached full-set filter, population runs and means`

## What I implemented

- **Migration 0071** (`server/migrations/0071_evolve_sequential.{up,down}.sql`). The up file holds exactly the six statements from the brief, with header comments. The down file can be run again: it deletes `repeat`/`rejudge` runs (their results go with them through 0067's `on delete cascade`), narrows the CHECK back to 0070's four purposes, and runs `drop column if exists` four times.
- **Contracts** (`shared/contracts/src/evolve-loop.ts`):
  - `BENCH_PURPOSES` now has six values.
  - New `FULL_SET_PURPOSES = ['cycle','manual','aa','seed'] as const`.
  - `StrategyBench` gains `runs?`, `meanSolved?` and `againstMean?`.
  - `PopulationMemberDto` gains `runs`, `meanSolved`, `rejudgedAt` and `rejudgeReason` (all nullable).
  - New `EVOLVE_REJUDGE_REASON_MAX = 600`.
  - `EVOLVE_SEQUENTIAL_PASS3` from Task 1 is kept.
- **Validators** (`server/test/contracts/validators.ts`): `strategyBench` and `populationMember` cover the new fields.
- **Store** (`server/src/evolve-loop/store.ts`):
  - `benchUsage`: `rejudgeSeconds` counts `rejudge` runs on this base in any state and of any age. The week now also counts `repeat` and `rejudge` runs in any state.
  - `cachedBenchRun`: filters on `purpose in ('cycle','manual','aa','seed')`. The list is written as a SQL literal because the store imports only types from the contracts (see its header). A test pins it equal to `FULL_SET_PURPOSES`.
  - `activateStrategy`'s busy check now covers `repeat` and `rejudge`.
  - `PopulationSet` gains `runs?` and `meanSolved?`. They are kept with coalesce like the other fields. `MEMBER_COLS` and `memberDto` read the four new columns.
  - New `rejudgeStrategy` and `RejudgeWrite`, modelled on `decideStrategy`. It runs under `lockStrategies` and locks the population row `for update`. The checks run in this order: `no_such_strategy`, `not_in_pool`, `already_rejudged`, `not_rejudgeable`, then for `active` only `cooling_off`, `active_changed` and `idea_changed`.
    - `active`: the old active is retired first, then the member becomes active with `decided_at`, `decision_reason` and `bench`. Nothing is written to `evolve_settings`.
    - `refused`: the strategy is not changed.
    - Both outcomes set `rejudged_at` and `rejudge_reason`. The reason is cut to 600 code points, and the same cut reason is used for `decision_reason`.
    - `previous` returns the member's state and decision reason as they were before the write.
- **Mission CLI** (`server/src/cli/evolve-missions.ts`):
  - The header doc has a new "Step 8" section, and the bench-start line now lists the new purposes.
  - `strategy-rejudge` is added in three places: the dispatch, `COMMANDS` (the usage string) and `STEP4_STDIN`.
  - The new `RejudgeIn` schema is strict. `reason` uses `plain(600)`, so a longer reason is refused (exit 2) rather than cut. `againstVersion` is a top-level version and `bench` is required (`BenchIn`).
  - The command writes an audit entry `evolve.strategy.rejudge` (actor `axion-evolve`, subject `strategy-v<n>`) with detail `{outcome, retired, previousState, previousReason, bench}`. It returns `{ok, version, outcome, retired}`, or exit 1 `{error, reason}`.
  - `BenchIn` gains `runs` (int 1..3), `meanSolved` and `againstMean` (numbers 0..100000), all optional.
  - `PopulationSetIn` gains `runs` (int 1..1000) and `meanSolved` (0..100000). It refuses `meanSolved > trainTotal` when both are given.
  - `config` now answers `sequential: true`.

## Tests

- New `server/test/evolve8-judge-store.test.ts` (11 tests) and `server/test/evolve8-judge-cli.test.ts` (7 tests) cover every case in the brief. Extra checks:
  - the down file's cascade, with a result row on the deleted runs;
  - the up file's three new column CHECKs;
  - a `refused` re-judge is still recorded during the cooling-off;
  - the order of checks: after an `active` re-judge the answer is `already_rejudged`, not `not_rejudgeable`;
  - another base allows one more re-judge;
  - `readsStdin(['strategy-rejudge'])`;
  - refusals are not audited.
- Step 7 assertions edited as the brief says:
  - `evolve7-population-store.test.ts`: six `benchUsage`/`bench-usage` toEquals gain `rejudgeSeconds: 0`;
  - `evolve7-population-cli.test.ts`: `BENCH_PURPOSES` has six values, and the config keys gain `sequential`.
- **Edits beyond the brief's file list.** Each one is an exact-shape assertion that my change breaks. I added to them and deleted nothing:
  - `evolve7-population-store.test.ts` › `population-list answers the members of a base`: the member `toEqual` gains the four nulls.
  - `evolve4-cli.test.ts:198`: the config keys gain `sequential`. This file is in the brief's Step 4 run.
  - `evolve3-missions-cli.test.ts:89`: the config `toEqual` gains `sequential: true`.
  - `contracts/coverage.test.ts`: the population fixture gives v2 `runs: 2, meanSolved: 1.5`, and a plain `update` sets `rejudged_at`/`rejudge_reason` on v1's row. Without this, the API coverage run reports the four new nullable fields as never non-null.

### TDD evidence

- **RED.** Command:
  `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve8-judge-store.test.ts test/evolve8-judge-cli.test.ts`
  Result: `Tests 17 failed | 1 passed (18)`. The failures were the expected ones for missing code:
  - `expected [ 'cycle', 'manual', 'aa', 'seed' ] to deeply equal [ …(6) ]`;
  - `bench: Unrecognized keys: "runs", "meanSolved", "againstMean"` (exit 2);
  - `expected { weekSeconds: +0, oneOffSeconds: +0 } to deeply equal { weekSeconds: 220, …}`;
  - `repeat: expected 'ok' to be 'busy'`;
  - `TypeError: rejudgeStrategy is not a function`;
  - `config … expected undefined to be true`.

  The one test that passed was the migration test. I wrote the 0071 files before the tests, so it never went red; the order was the only reason.
- **GREEN.** The brief's Step 4 command (8 files) gives `Test Files 8 passed (8) / Tests 149 passed (149)`, with no stderr or warnings. After the two later fixes, `test/contracts/coverage.test.ts test/evolve3-missions-cli.test.ts` gives `Tests 25 passed (25)`.
- **Full server suite** (`--maxWorkers=4`, run before those two fixes): `Test Files 3 failed | 242 passed | 1 skipped (246)`, `Tests 25 failed | 5104 passed`. The 25 failures:
  - coverage (1) and evolve3 config (1): both fixed as described above.
  - `evolve2-runner-bodies.test.ts` (24): every failure comes from the fake `MissionCli.config()` at line 90. It asserts the config keys exactly, then throws, and the runner pauses or fails downstream. I checked this by adding `'sequential'` to that line on my side only: the file then passed 25/25. I then reverted the line, so the file is unchanged and uncommitted (`git diff` is clean). This is Task 4's file, per the brief.
- **`npx tsc --noEmit -p .` in `server/`:** no errors in any file I touched. Three remain, all in runner files I must not edit:
  - `evolve/runner/calibrate.ts(118,35)` TS2322 (Task 1's file; it imports only `node:`, so my change cannot cause it);
  - `evolve/runner/population.ts(408,39)` and `(409,40)` TS2367: they compare the runner's own `BenchPurpose` (`evolve/runner/bench.ts:47`, still four values) with `'repeat'`/`'rejudge'`. This is Task 2's file and waits on Task 4's runner type.
  - The expected `evolve2-runner-bodies.test.ts` `MissionCli` type error did not appear.
- **`npx tsc --noEmit -p .` in `web/`:** passes.

## Files changed

- Created: `server/migrations/0071_evolve_sequential.up.sql`, `server/migrations/0071_evolve_sequential.down.sql`, `server/test/evolve8-judge-store.test.ts`, `server/test/evolve8-judge-cli.test.ts`
- Modified: `server/src/evolve-loop/store.ts`, `server/src/cli/evolve-missions.ts`, `shared/contracts/src/evolve-loop.ts`, `server/test/contracts/validators.ts`, `server/test/evolve7-population-store.test.ts`, `server/test/evolve7-population-cli.test.ts`, `server/test/evolve4-cli.test.ts`, `server/test/evolve3-missions-cli.test.ts`, `server/test/contracts/coverage.test.ts`

## Self-review

- Anti-gaming: re-judge and refusal reasons hold no task ids. The population row and the audit store only aggregates (the bench object and counts or means).
- `strategy-rejudge` with outcome `refused` does not check `againstVersion`, the cooling-off or the idea text. This follows the brief: those three refusals apply to `active` only.
- The audit `correlationId` is `evolve-rejudge-<version>`. `strategy-decide` uses `evolve-strategy-<version>`; the brief does not fix this value.

## Issues and concerns

1. For Task 4: `server/test/evolve2-runner-bodies.test.ts:90` must add `'sequential'` to its config key list. Until then, 24 tests in that file fail, all from that one assertion.
2. For Task 4 or the controller: `server tsc` reports errors in `evolve/runner/population.ts:408-409` and `evolve/runner/calibrate.ts:118`. Neither is caused by this task.
3. Four edits fall outside the brief's file list: `evolve4-cli`, `evolve3-missions-cli`, `coverage.test.ts`, and the population-list `toEqual` in the step 7 store test. Each one only adds the new keys or fields.

## Fix round 1 (review finding: the promotion guard was duplicated)

**Commit:** `0efd67cc evolve(8): server: one promotion guard for strategy-decide and strategy-rejudge (review fix)`. Only `server/src/evolve-loop/store.ts` changed.

**Change.** I added one private helper:

```ts
retireForPromotion(c, tenant, { now, againstVersion, ideaGuidance, comparedWith })
```

It holds the rules that were copied in two places: the cooling-off check, the active lookup, the `active_changed` and `idea_changed` refusals, and the retire of the old active (retired first, because of the partial unique index).

- It returns either `{ kind: 'refused', error, reason }` or `{ kind: 'ok', retired }`.
- `decideStrategy` and `rejudgeStrategy` both call it, and each then makes its own strategy active.
- Each function keeps its own `active_changed` wording through `comparedWith`:
  - `decideStrategy` passes "the bench compared the candidate with";
  - `rejudgeStrategy` passes "the re-judge compared the member with".
- Behaviour is unchanged. Every reason text is byte-identical. The `?? '?'` fallback for a missing `againstVersion` only ever applied to decide, since re-judge always passes a number.

**Covering tests.** Command:

```
cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve8-judge-store.test.ts test/evolve4-strategy-store.test.ts test/evolve4-cli.test.ts test/evolve8-judge-cli.test.ts test/evolve7-population-store.test.ts
```

Output: `Test Files 5 passed (5)`, `Tests 58 passed (58)`, no stderr. The step 7 store test is added to the controller's list because it covers decide's `active_changed` reason text.

**Typecheck.** `npx tsc --noEmit -p .` in `server/` now reports no errors at all. The runner errors noted in the first report have since been fixed in other tasks' commits.
