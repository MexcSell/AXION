# Task 1 review (d32e9a11..aa110558)

### Spec Compliance

- ✅ Spec compliant. No Critical or Important findings.
- Ranges (contract): `changesPerDay` 0 or 1..48, `wallMinutes` 0 or 10..45, `engineerMinutes` 0 or 5..30, `rollbacksToPause` 0 or 1..2: ✅ `schemas.ts:8-10` (`zeroOr(EVOLVE_LIMIT_MINS[k], EVOLVE_LIMITS[k].max)`; exact 0 or lo..hi, integer, so 5 for wallMinutes, negatives, fractions are refused). `benchCyclesPerDay` 0..20: ✅ `schemas.ts:17` (min/max from `EVOLVE_BENCH_CYCLES`, which is now 0..20). `benchWeeklyMinutes` 0 or 60..10080: ✅ `schemas.ts:19`. Defaults 48/45/30/2 unchanged, cycles 1, weekly 240: ✅ `evolve-loop.ts` (EVOLVE_LIMITS), `store.ts:21` (DEFAULTS).
- Absent is never 0 (S9-R3): ✅ for this task's surface. `readSettings` with no row returns DEFAULTS (`benchWeeklyMinutes: 240`); the column default is 240; the patch writes only present keys (`writeSettings` filters on `!== undefined`, so an absent weekly field never writes 0). `DbSettings.benchWeeklyMinutes` is optional (`limits.ts`).
- Migration 0072 up: ✅ cycles CHECK dropped and re-added `between 0 and 20` under the 0067 default name (the controller's run asserts the name via pg_constraint); `bench_weekly_minutes int not null default 240 check (= 0 or between 60 and 10080)`; `changes_per_day set default 48`. Down: ✅ reverses all three (CHECK back to 0..2, drop column if exists, default 12), re-runnable, refuses with a stored value above 2 (tested). c80 lint: ✅ (asserted in `evolve9-no-limit.test.ts`).
- Exported names match the Interfaces block exactly: ✅ `EVOLVE_NO_LIMIT = 0` (with the S9-R1 doc comment), `EVOLVE_LIMIT_MINS = {1,10,5,1}`, `EVOLVE_BENCH_CYCLES = {0,20,1}`, `EVOLVE_BENCH_WEEKLY = {60,10080,240}`, `EvolveSettings.benchWeeklyMinutes: number`, in `EvolveSettingsPatch`, and `DbSettings.benchWeeklyMinutes?: number`. `index.ts:34` re-exports `evolve-loop.ts` with `export *`, so Task 3's `@contracts` import sees all of them. `EVOLVE_LIMITS[k].min` is 0 as required.
- Tests required by the brief: ✅ API accepts 0 for six numbers and 20 cycles (`evolve3-api`), refuses 21 / wallMinutes 5 / 59 / 10081 weekly / negatives / non-integers / a string; GET default 240; CLI `settings-set` equivalents; `config` carries `benchWeeklyMinutes` (config returns the stored settings object, verified through `toMatchObject` and `toEqual(readSettings)`); DB CHECK refuses 21 and 30/59/10081/-1 weekly; migration lint; down reverses.
- Every previously pinned old value updated (12 -> 48 at four sites, 0..2 -> 0..20, validators, fixture, `HostSettingsView` Same<> pin): ✅.
- Sync envelope (review focus 5): ✅ checked `int4 = z.number().int().min(0)` (`evolve-missions.ts:643`) and the runner-status `limits` object (`:655`): 0 passes, so a no-limit carried as 0 does not drop the sync. Task 1 does not change that schema, correctly.
- ⚠️ Cannot verify from this diff: review focus 1-4 (rollback to a step 8 image reading no `benchWeeklyMinutes`, `rollbacksToPause 0`, `changesPerDay 0` in bench.ts, `wallMinutes 0` capMs) all live in the runner (Task 2). This task only provides the optional `DbSettings` field.

### Strengths
- One shared `zeroOr` used by both the API and the CLI via `SettingsIn`, so the two cannot disagree; the "0 or lo..hi" rule is derived from a single exported `EVOLVE_LIMIT_MINS` instead of hard-coded twice.
- Migration is expand-only for the step 8 image and follows the 0071 drop/re-add pattern; the DB test asserts the constraint name, so the "default name" assumption is proven rather than hoped.
- The DB test is thorough: boundaries, error-name matching on the weekly CHECK, stored 0 reads back as 0, the down refusing with a value above 2, then down/up re-runnable.
- The `Same<>` pin was relaxed minimally (only `benchWeeklyMinutes` made optional, as briefed).

### Issues

#### Critical
None.

#### Important
None.

#### Minor
1. `evolve/runner/limits.ts` (`BENCH_CYCLES_CEILING = 20`): the brief said "add only that optional field there". The change is required (evolve4-strategy-store pins `EVOLVE_BENCH_CYCLES.max` equal to it, and S9-R1 says pinned equal), but it leaves `evolve/runner/selfimprove.test.ts:663` red on this commit (the implementer disclosed it). Until Task 2 lands the runner also still reads `benchCyclesPerDay 0` as "no cycles" while the API now documents it as "no limit". Make sure Task 2 owns both and that nothing merges or deploys between the two.
2. `0072_evolve_no_limit.down.sql`: it narrows only the cycles CHECK. A step 8 image after a Guard rollback would still read stored 0s in the four limit columns (no DB CHECK on them). For example `wallMinutes 0` gives it a 0 ms wall, and `rollbacksToPause 0` makes `0 < 0`-style streak checks pause on every call (review focus 2 for the old code). It fails closed, not open, so it is acceptable, but the down file or the go-live note (S9-R8, exit check 5) should say that the settings must be put back inside 1..max before a rollback.
3. `server/test/evolve9-no-limit.test.ts:701` the test title says "three statements" but asserts `toHaveLength(4)` (two ALTERs for the CHECK, one add column, one default). Rename the title.
4. `server/test/evolve9-no-limit.test.ts:696` `null` is included in the refused list with `.some(...)`, fine, but the same test never asserts the `Use 0 (no limit) or lo to hi.` message that the API returns to the page. Task 3 shows server messages; one message assertion would pin it.
5. `schemas.ts:17` `benchCyclesPerDay` is not routed through `zeroOr` (it does not need to: 0 is the contract min), so there are two idioms for "a number in range" side by side; a one-line comment saying so would prevent a later reader from "fixing" it.
