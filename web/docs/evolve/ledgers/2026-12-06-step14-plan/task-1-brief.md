### Task 1: the budget fixes (S14-R7; M2 and M6)

**Files:**
- Create `server/migrations/0074_evolve_weekly_min.up.sql` and `.down.sql`.
- Modify:
  - `shared/contracts/src/evolve-loop.ts:24` (`EVOLVE_BENCH_WEEKLY.min` 60 → 120);
  - `evolve/runner/population.ts:47` (`cycleReserveMin` 70 → 110, with its comment citing S14-R7);
  - `web/src/features/evolution/EvolutionSettings.tsx` (the comments and any message stating 60);
  - `web/src/help/pages/evolve-loop.ts` (any text stating the weekly range: built from `EVOLVE_BENCH_WEEKLY`).
- Check the server schemas and routes, which read the constant (`server/src/evolve-loop/schemas.ts`, `routes.ts`). Change them only
  if a 60 is typed there.
- Tests:
  - `server/test/evolve14-weekly-min.test.ts` (new; the controller runs it);
  - existing pins in `evolve/runner/population.test.ts`, `selfimprove.test.ts`, `cli.test.ts` and `limits.test.ts`, and the server
    tests that pin 60 (`server/test/evolve9-no-limit.test.ts`, `evolve3-web-parts.test.ts`).

**Interfaces:** produces nothing new. Every reader of `EVOLVE_BENCH_WEEKLY` and `POPULATION.cycleReserveMin` follows the constant.

- [ ] **Step 1: Write the failing tests.**
  - Runner:
    - `cycleBudget(weekSeconds, 240)` is null at `(240 - POPULATION.cycleReserveMin) * 60` and a reason one second over;
    - `POPULATION.cycleReserveMin === 110`.
  - Server (`evolve14-weekly-min.test.ts`):
    - `PUT /evolve/settings` with `benchWeeklyMinutes: 119` → 400, with 120 → 200, with 0 → 200;
    - after the migration's up step on a row holding 90, the row reads 120;
    - the down step re-allows 60.
  - Web: a pure check that the help's weekly text contains `String(EVOLVE_BENCH_WEEKLY.min)` and no `60 to`.
- [ ] **Step 2: Run the runner tests and confirm they fail.**
- [ ] **Step 3: Change the code.**
  - Change the constants.
  - Write migration 0074:
    - up: `update evolve_settings set bench_weekly_minutes = 120 where bench_weekly_minutes between 1 and 119`, then drop and
      re-add the column check as `bench_weekly_minutes = 0 or bench_weekly_minutes between 120 and 10080`;
    - down: the check back to `60 and 10080`.

    Name the check constraint the way 0072 created it (read 0072 for the name or the default naming).
  - Sweep every typed 60 and 70 that means these two numbers. Re-derive the runner test pins from `POPULATION`.
- [ ] **Step 4: Run the runner suite, then both type checks.** Expected: all pass and exit 0.
- [ ] **Step 5: Commit.** `evolve(14): weekly minimum 120 and cycle reserve 110 (S14-R7, M2/M6); migration 0074`.

