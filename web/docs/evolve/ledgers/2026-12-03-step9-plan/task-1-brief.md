### Task 1: Contract, migration 0072, server (API, CLI, store)

**Files:** `shared/contracts/src/evolve-loop.ts`; `server/migrations/0072_evolve_no_limit.{up,down}.sql`;
`server/src/evolve-loop/{schemas,store,routes}.ts`; `server/src/cli/evolve-missions.ts` (usage text, `config` passes the new
field); server tests listed in the recon (`evolve3-api`, `evolve3-missions-cli`, `evolve4-strategy-store`,
`evolve4-strategy-routes`, `evolve4-cli`, `evolve2-runner-bodies` (the `Same<>` pin needs `DbSettings` in
`evolve/runner/limits.ts` to gain `benchWeeklyMinutes?: number` — add only that optional field there), contracts validators).

**Interfaces — Produces:**
- `EVOLVE_LIMITS` mins 0 (a value between 0 and the old min, e.g. `wallMinutes 5`, is refused: the schema allows `0` or
  `[oldMin..max]`). Export `EVOLVE_LIMIT_MINS = { changesPerDay: 1, wallMinutes: 10, engineerMinutes: 5, rollbacksToPause: 1 }`
  for that rule and for the page text. Keep `EVOLVE_LIMITS[k].min` = 0.
- `EVOLVE_BENCH_CYCLES = { min: 0, max: 20, default: 1 }`.
- `EVOLVE_BENCH_WEEKLY = { min: 60, max: 10080, default: 240 }` (0 also allowed = no limit).
- `EvolveSettings.benchWeeklyMinutes: number`; in `EvolveSettingsPatch`.
- `EVOLVE_NO_LIMIT = 0` with a doc comment ("a stored 0 means no limit, S9-R1").
- Migration 0072 up: drop and re-add the `bench_cycles_per_day` check as `between 0 and 20` (find the constraint's real name
  in a test DB; 0071 lines 7-9 show the drop/re-add pattern); add column `bench_weekly_minutes int not null default 240
  check (bench_weekly_minutes = 0 or bench_weekly_minutes between 60 and 10080)`; `alter column changes_per_day set default
  48` (S9-R4c). Down reverses all three (the CHECK back to 0..2 — a down with stored values above 2 fails, which is correct).
  Passes the c80 migration lint.

- [ ] Tests first: API accepts 0 for each of the six numbers and 20 for cycles; refuses 21 cycles, `wallMinutes 5`, 59 and
      10081 weekly, negatives, non-integers; GET returns `benchWeeklyMinutes 240` by default; CLI `settings-set` the same;
      `config` carries `benchWeeklyMinutes`; DB CHECK refuses 21 and 30 weekly; migration lint; down file reverses.
- [ ] Update every test that pinned the old values (recon list). Run the touched server tests (`--maxWorkers=4`), then the full
      server suite; `tsc` for server and web.
- [ ] Commit.

