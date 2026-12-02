### Task 2: server, migration 0070, store, CLI, API (wave 1)

**Files:**
- Create: `server/migrations/0070_evolve_population.up.sql`, `.down.sql`; `server/test/evolve7-population-store.test.ts`,
  `server/test/evolve7-population-cli.test.ts`, `server/test/evolve7-population-api.test.ts`
- Modify: `server/src/evolve-loop/store.ts`, `server/src/evolve-loop/schemas.ts`, `server/src/evolve-loop/routes.ts`,
  `server/src/cli/evolve-missions.ts`, the shared DTO types the web reads (where `StrategyDto` and `BenchRunDto` live),
  `server/src/cli/e2e-strategy-fixture.ts` (population rows for Task 5's browser script).

**Interfaces:**
- Produces (CLI, stdin JSON, strict zod like the step 4 commands):
  - `bench-results` {strategyVersion, benchBase, split: 'train'} → {runs: BenchRunDto[]}: every `done` and `raced-out` run,
    any age, newest first, at most 20.
  - `bench-usage` {benchBase} → {weekSeconds, oneOffSeconds} (S7-R17): `weekSeconds` = engineer seconds of runs started in
    the last 7 days (all bases) that are `cycle` or `manual` in any state, or `aa`/`seed` not `done`; `oneOffSeconds` = `aa`+`seed`
    runs that are `done` on that base (all time).
  - `population-list` {benchBase} → {members: PopulationMemberDto[]}, with `PopulationMemberDto = {version, inPool,
    joinedAt, leftAt, leftReason, fitness, novelty, trainSolved, trainTotal, engineerSeconds}`.
  - `population-set` {benchBase, version, inPool, reason (≤ 300), fitness?, novelty?, trainSolved?, trainTotal?,
    engineerSeconds?} → {ok}: upsert; leaving sets `left_at`/`left_reason`; the active can never leave (refusal
    `active_stays`).
  - `selection-record` {id, benchBase, cycleId, seed, weights: [{version, fitness, novelty, weight}] (≤ 5), chosenVersion,
    neighbours: number[] (≤ 2)} → {ok}.
  - `bench-margin` {benchBase, raiseTo?, flips?} → {margin: number | null, flips: number}: raise-only (a lower value is
    ignored), 2..4.
  - `strategy-decide`: the bench gains `againstVersion` (required for `state: 'active'`). The store refuses with
    `active_changed` when the active now is not `againstVersion`; `parent_not_active` goes away (S7-R8); `idea_changed`
    compares with the active's idea guidance.
  - `strategy-candidate`: any existing version may be the parent.
  - `bench-start` accepts purposes `aa`, `seed`; `bench-end` accepts `raced-out`; `bench-cached` unchanged (`done` only).
  - `config` answers `population: true`.
- Produces (API, admin like `/evolve/strategies`): `GET /evolve/population` → `{benchBase: string | null, margin: number |
  null, flips: number, members: PopulationMemberDto[], lineage: {version, parent: number | null, state}[],
  selections: SelectionDto[] (last 10), live: {version, built, kept, reverted}[]}`. `benchBase` comes from the newest bench
  run. `live` counts improve missions by their recorded strategy version and outcome verdict.
- Migration 0070: tables `evolve_population` (unique tenant, bench_base, version), `evolve_selections`,
  `evolve_bench_margins` (tenant, bench_base pk, margin 2..4, flips ≥ 0, updated_at); CHECK widening of
  `evolve_bench_runs.state` (+`raced-out`) and `purpose` (+`aa`, `seed`).

- [ ] **Step 1: failing tests:**
  - Store: `population-set upserts and the active cannot leave`; `bench-results returns done and raced-out of any age, only that
    base`; `bench-usage splits week and one-off`; `margin is raise-only and 2..4`;
    `decide: a child of a non-active parent promotes when againstVersion is the active`;
    `decide: active_changed when the active moved`; `decide: idea_changed against the active's idea guidance`.
  - CLI: each command's strict schema refuses unknown keys and out-of-range values; `config reports population: true`.
  - API: `GET /evolve/population` is admin-only (403 for a member) and returns the shape above with fixture rows.
  - Migration: `0070 passes the c80 lint`; `an older reader of bench-cached ignores raced-out, aa and seed rows`.
- [ ] **Step 2:** they fail.
- [ ] **Step 3: implement** the migration, store, CLI and route (mirror `cachedBenchRun`, `decideStrategy` and the step 4
  route patterns).
- [ ] **Step 4:** the new tests and `evolve4-*`/`evolve6-*` server tests pass; `npx tsc --noEmit -p .` in `server/`.
- [ ] **Step 5: commit** `evolve(7): server: migration 0070, population store, CLI and API`.

