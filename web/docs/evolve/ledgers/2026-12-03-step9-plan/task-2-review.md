# Task 2 review: runner (step 9), 322f538b..5feb0ba6

### Spec Compliance

- ❌ Issues found: one item is missing, the controller ruling on the bench task cap (`bench.ts:465-467`, `:421`, `:470`, `:478`). It is required and was expected to be missing. Details under Important I1.
- ✅ `Limits` is `number | null`. `effectiveLimits` (`limits.ts:96-114`) checks in this order: `int()` (wrong type → ConfigError), then `< 0` → ConfigError, then `0` → null (the ceiling is lifted), otherwise `min(v, ceiling)`. A null row → `HOST_LIMITS`. A present row with a field missing → ConfigError (`int(undefined)`), which is unchanged from before and fails closed. Pinned in `limits.test.ts` "step 9 (S9-R1, S9-R4)".
- ✅ `underLimit`, `limitText`, `limitNum` and `HANG_GUARD_MS = 4 h` are in `limits.ts`. The test pins `HANG_GUARD_MS < 2^31-1`.
- ✅ `weeklyBudgetMin` (`limits.ts:121-127`):
  - absent or a null row → 240 (Review Focus 1);
  - 0 → null;
  - wrong type or negative → ConfigError. `populationTick` reads it first inside its try (`selfimprove.ts:693`), so a bad value starts nothing (not the one-off work, the re-judge or a cycle). That fails closed and never becomes "no limit".
- ✅ `cyclesPerDay` (`selfimprove.ts:560-563`): absent, not an integer or negative → `'off'`; 0 → null; otherwise `min(v, 20)`. Callers: `selfImproveTick` returns at `'off'` (`:607`); `--now` refuses at `'off'` (`cli.ts:384`).
- ✅ Every former `>=`/`<` limit comparison now goes through `underLimit`:
  - `loop.ts:1667` (capped) and `ideas.ts:307`;
  - `bench.ts:265`;
  - `selfimprove.ts:625`, `:705`, `:725`;
  - `pauseOnStreak` and `streakPause` (`loop.ts:746-766`).
- ✅ Review Focus 2: with `rollbacksToPause` null, `pauseOnStreak` and `streakPause` never pause. Every settle `limit` closure keeps null:
  - the tick (`loop.ts:1633`, try/catch → host 2);
  - `:1824` and `:1840`;
  - startup (`:1859`);
  - approve's `finally` (`:2050`): it compares with `!== null` rather than using `??`, which would have turned a stored 0 back into 2.
- ✅ Review Focus 3: `benchStopReason` returns null only when a set cap is reached (`!underLimit`). With no limit it falls through to the claimable check, so a claimable mission still stops the bench. Pinned with 500 claims, before the start and between tasks.
- ✅ Review Focus 4:
  - The wall is `lim.wallMs ?? HANG_GUARD_MS` (`loop.ts:797`), and the checkpoint text names the hang guard (`:869-873`).
  - The change's engineer cap is `max(60 s, min(engineerMs ?? HG, wallMs - elapsed))` (`:933`). It never gives Infinity, and it gives 60 s only in the last minute before the guard, as before.
  - The Workshop clamp (`workshop.ts:372-373`): with the flag → HG; without it → 30 min; a missing or invalid capMs → 30 min (fail closed).
- ✅ Review Focus 5: `runnerStatus.limits` carries null as 0 (`scorecard.ts:166-169`).
  - Checked outside the diff: `server/src/cli/evolve-missions.ts:643` `int4 = z.number().int().min(0)…`, and `:655` uses int4 for all four limits.
  - The status lines print "no limit" (`cli.ts:281-286`); the `runner lock:` and `guard:` lines are unchanged.
- ✅ `cycleBudget(weekSeconds, null)` → no check and no 70-minute reserve. `rejudgeBudget({weeklyMin: null})` → no week check, but the 60-minute cap and the 45-minute reserve stay (`population.ts:475-502`). `weeklyMin` is a required parameter of `rejudgeStep`, so every caller passes it and none can drop it by omission.
- ✅ S9-R9 (`loop.ts:1749-1758`):
  - `ideaTick` still runs first;
  - a filed idea falls through to `next` and is claimed in the tick;
  - otherwise `selfImproveTick` runs unconditionally (ideas off, a round that filed nothing, or no round due).
  - Pinned in loop.test "the idle tick": case b (the cadence wait → a cycle runs) and case e (a due round files → claimed, no cycle).
- ✅ `--now` (`cli.ts:382-400`): only `'off'` refuses up front; the day cap is the tick's own decision. Tested at the cap: a re-judge runs, a cycle is refused with the cap text, 20 a day lets the 20th run, 0 runs, absent is refused.
- ✅ Host constants that are not settings did not change: `SELF_IMPROVE_WALL_MS`, the `POPULATION` values (rejudgeCapMin 60, rejudgeReserveMin 45, stoppedPerPurposePerDay 2, oneOffEngineerMin 150, quotaCourtesyMs) and `MANUAL_BENCH_PER_DAY` are unchanged in the diff. `budgetCheck` (the one-off's 150) is unchanged.
- ✅ The old-semantics tests named in the recon were updated: `limits.test.ts`; `selfimprove.test.ts:635` and `:663`; `loop.test.ts:3139` and `:3145` (now a positive cap of 1, reached); and the population.test budget texts.
- ✅ Anti-gaming: no new text names a task id or a per-task result. The budget and re-judge reasons are aggregate minutes.
- ⚠️ Cannot verify from this diff:
  - **(a) Exit check 1 says "`axion-evolve status` shows 0 as no limit for each item".** Neither `status` nor `population` (`cli.ts:276-290`, `:346-361`) prints `benchCyclesPerDay` or `benchWeeklyMinutes` at all. The brief only asked for the four Limits in status. The controller should decide whether that covers the exit check.
  - **(b) Before step 9, a stored `bench_cycles_per_day = 0` was a valid value meaning "no cycles" (range 0..2).** After go-live the same row means no day cap. Before go-live, check the live row (memory says 1) or have migration 0072 handle it.
  - **(c) A runner rolled back to the step 8 image while a 0 is stored would fail closed but freeze.** With `wallMinutes 0` the step 8 runner's checkpoint stops every change at once ("wall cap of 0 min"); with `changesPerDay 0` it caps every tick. That is for the go-live and rollback notes, not this task.
  - **(d) Whether the Task 1 `config` answer carries `benchWeeklyMinutes`.** This is Task 1's part.

### Strengths

- Null is threaded through the types, so the compiler found every numeric comparison. I also grepped for raw reads of the DbSettings fields that the compiler would not flag (named risk "a raw settings read bypasses the helpers": `grep wallMinutes|engineerMinutes|benchCyclesPerDay|benchWeeklyMinutes` over non-test `evolve/runner` and `evolve/guard`). Every read goes through `effectiveLimits`, `cyclesPerDay` or `weeklyBudgetMin`.
- The implementer caught two subtle null-to-2 traps that the brief did not name: approve's `??` in the `finally`, and startup's hard-coded host 2 that a restart would have used to undo a stored 0. Both are fixed and pinned.
- Making `weeklyMin` a required parameter of `rejudgeStep` and `cycleBudget` turns "forgot to pass it" (undefined → no budget, a fail-open) into a compile error. The implementer's RED evidence shows this was a real risk.
- The tests are behavioural and cover both sides of each boundary:
  - 3 h 59 m and 4 h 01 m;
  - 19 and 20 of 20, and a stored 25 still caps at 20;
  - absent and 0, for cycles and for the weekly budget;
  - a set cap reached still caps.

### Issues

#### Critical (Must Fix)

None.

#### Important (Should Fix)

**I1. A bench task's engineer cap follows a 0 setting up to the 4 h hang guard (controller ruling missing).** `bench.ts:465-467` (`benchCapMs`), `:421`, `:470`, `:478`.

- **What happens now:** `benchCapMs` returns `max(60 s, min(engineerMs ?? HANG_GUARD_MS, wallMs ?? HANG_GUARD_MS))`, and `:421` passes `noEngineerLimit` when `engineerMs` is null, which lifts the Workshop's 30-minute clamp.
  - With `engineerMinutes 0` and `wallMinutes 0`, each bench task may run 4 h.
  - With `engineerMinutes 0` and wall 45, it may run 45 min.
- **Failure scenario:** the owner sets `engineerMinutes 0` so that real changes have no engineer limit. From then on every cycle, re-judge and one-off run gives the engineer up to 4 h per task. The base's recorded runs (the active's A/A runs, its holdout, the pool's means) were all made at 30 minutes. A child's solved count is then compared with runs made under a different time budget, so the judge can promote on incomparable data, and the calibration (margin M from the A/A flips) no longer describes the runs it judges.
  - The 3 h cycle wall is checked only between tasks, so one task can carry a cycle to about 7 h.
  - The re-judge's 60-minute cap per base is checked only before a member starts, so one member can overrun it by hours.
- **The new test pins the wrong behaviour:** bench.test.ts:230 "step 9 (S9-R4b)" expects `[HANG_GUARD_MS, HANG_GUARD_MS]` and 45 min.
- **Required change (controller ruling):**
  - (1) Change the function to clamp to the host 30 minutes:
    ```ts
    export function benchCapMs(lim: Limits): number {
      // step 9 (controller ruling): bench runs stay comparable with the base's recorded runs: never above the host 30 min, never the hang guard
      return Math.max(60_000, Math.min(lim.engineerMs ?? CAPS.engineerMs, lim.wallMs ?? CAPS.engineerMs, CAPS.engineerMs));
    }
    ```
    Import `CAPS` from `./config.ts`; `bench.ts` already imports `AGENTS` and `TIMING` from there. Drop the `HANG_GUARD_MS` import. A non-zero wall still tightens the cap, as before.
  - (2) Remove the `noEngineerLimit` spread at `:421`, the `noEngineerLimit?: true` parameter of `runTask` (`:470`) and the spread at `:478`. The Workshop's 30-minute clamp then stays as a second line of defence for bench runs.
  - (3) Flip the bench.test.ts:230 expectations:
    - `{engineerMinutes: 0, wallMinutes: 0}` → `[30*60_000, 30*60_000]`;
    - `{engineerMinutes: 0}` → `[30*60_000, 30*60_000]`;
    - `{wallMinutes: 0}` → `[30*60_000, 30*60_000]`;
    - `{engineerMinutes: 10, wallMinutes: 20}` → `[10*60_000, 10*60_000]`.
    Also assert that no bench `engineer` call carries `noEngineerLimit`, and rename the test (for example "a bench task's cap never follows a 0 up: the host 30 min").
  - (4) Update the header comment at `bench.ts:~475` ("the real change's caps") and the report's concern 4.
  - The loop's own change path (`loop.ts:933-935`) is correct as it is and stays.

**I2. Over the weekly budget, with day slots left, every idle tick repeats the full population read (about 10 mission-CLI calls every 30 s), possibly for days.** The cycle runs at `selfimprove.ts:705`, `:721` and `:732-738`.

- **Why:** the only memory short-circuit in `populationTick` (`:705`) needs the day's cycles used *and* `rejudgeKnown === 'none'`.
  - With `benchCyclesPerDay` 0 (null, never "used") or 20, and the week over budget, the new once-a-day budget branch (`:733`) takes no slot. The cap is therefore never reached and `:705` never fires.
  - So each idle tick runs `benchStopReason` (config, claimable, history). It then runs `rejudgeStep` → `step` → `loadPopulation`: strategy-list, strategy-active, bench-margin, population-list, and bench-results once per archived or pooled version. The `none` answer that `rejudgeKnown` remembers is consulted only at `:705`, not inside `rejudgeStep`. Then comes `bench-usage`, and only then the budget refusal.
  - S9-R9 makes this happen on every idle tick while ideas are on, not only after an idea round.
- **Failure scenario:** right after go-live with cycles 20 and the weekly budget left at 240 (S9-R6: the controller does not lift it), the rolling week is already near 240. The runner then spawns roughly 2 × (6 + archive size) mission-CLI processes a minute on the production host until the week frees, which can take days. Nothing is written (row rewrites only on change; `onceADay` and `quietLog` hold the logs), so the budget stays safe. But the report's concern 2 ("each idle tick still makes one bench-usage CLI call") understates the cost.
- **Fix:** remember the budget refusal in memory, the same way `rejudgeKnown` remembers `none`. For example, keep `budgetHeld: WeakMap<fx, {base, at}>` and set it when `why !== null`. At `:705`, also return null when `known === 'done' && rejudgeKnown(fx, base) === 'none' && budgetHeld within N minutes` (for example 15 min, or REJUDGE_QUIET_MS). Then `bench-usage` is re-read at most every N minutes, and the cycle still starts within N minutes of the week freeing.
- **Test:** over budget with cycles 0, three idle ticks a minute apart → the population reads (`strategyList`/`populationList`/`benchUsage`) happen once, not three times.

#### Minor (Nice to Have)

- **M1.** `population.ts:287-294`: `budgetCheck`'s normal-cycle branch (`oneOff: false`) still hard-codes `POPULATION.weeklyEngineerMin` (240). Every caller passes `oneOff: true` (`oneoff.ts:235`, `:299`), so it is dead today. A future caller would silently ignore the setting and 0. Remove the branch, or make it take `weeklyMin`.
- **M2.** `selfimprove.ts:560-563`: a negative `benchCyclesPerDay` → `'off'`. **Judged safe:** it is fail-closed (no cycle). The DB CHECK (0..20) makes it unreachable from the page. It also has to be `'off'` rather than a throw, because `cyclesPerDay` feeds `selfImproveTick`, which never throws. However, it is silent in the tick: no log, and status does not show cycles. A `onceADay` log ("benchCyclesPerDay is not usable; no cycle") would make a corrupt value visible. A wrong type is also `'off'` rather than a ConfigError. That is consistent with the step 4 behaviour and also fails closed.
- **M3.** The `--now` tests cover a re-judge at the day cap but not the one-off work at the day cap (the brief names both). Add one case: the one-off is open, cycles today = cap → `--now` runs the one-off step (exit 0, `outcome: 'one-off'`).
- **M4.** `cli.ts:388-391`: at the cap, `--now` now runs `killWorkers`, `closeLeftoverBenchRuns` and `benchRemove` before the tick refuses. This is harmless under the lock, as the report says. It is noted only because the refusal text now arrives after side effects.
- **M5.** The report's typecheck shows 56 test-file errors against a baseline of 55. The new one is in workshop.test.ts: the fixture `mission` has no `origin` (TS2741). It is pre-existing in kind, but it is new noise; adding `origin: 'owner'` to the fixture, or to the new call, removes it.

### The implementer's three choices, judged

1. **The budget line is written once per UTC day, and later refusals that day take no slot.**
   - Safe: no refusal ever lets a cycle run over the budget.
   - Cap 1 behaves exactly as before (the first line uses the slot, then the `:725` cap stops it).
   - Without this choice, cycles 0 would write a line every 30 s and cycles 20 would burn the day's 20 slots in about 10 minutes.
   - Approved, with I2 as the remaining cost.
2. **Startup's settle reads the stored `rollbacksToPause`.**
   - Safe: unreadable settings → host 2, as before (pinned).
   - A stored 1 is now honoured at startup, which is stricter than the old host 2.
   - A stored 0 is no longer undone by a restart.
   - The `config` read is lazy (only when an open deploy settles rolled back).
   - Approved.
3. **Negative cycles → `'off'`.** Safe (see M2). Approved.

### Checks outside the diff (named risk → what I checked)

- **The sync envelope is refused because of a 0 or a null** → read `server/src/cli/evolve-missions.ts:640-660`. `int4` is `.int().min(0)`, and all four limits use it.
- **A raw settings read bypasses the helpers (fail-open)** → grepped `wallMinutes|engineerMinutes|benchCyclesPerDay|benchWeeklyMinutes` and `.changesPerDay|.wallMs|.engineerMs|.rollbacksToPause` over non-test `evolve/runner` and `evolve/guard`. No bypass.
- **A stale 240 elsewhere** → grepped `weeklyEngineerMin`. Only `budgetCheck`'s dead branch uses it (M1); `cli.ts population` prints no weekly figure.
- **Approve's streak check with null** → `loop.ts:1955-1961`: `limits` is read through `effectiveLimits`; unreadable → refused.
- **Where the bench's `lim` comes from (I1)** → `bench.ts:371-372`: `effectiveLimits` once per run; unreadable → error.
- **The Workshop receives the flag** → `effects.ts:1441-1442` passes `e` whole to `runEngineer`.
- **Idle-tick cost (I2)** → `oneoff.ts:269-272` (the memory short-circuit works); `rejudge.ts:107-152` (no `rejudgeKnown` inside `rejudgeStep`, so `loadPopulation` runs every call); `popcycle.ts:74-110` (its CLI calls) and `:250-262` (it writes only on change); `TIMING.pollMs` 30 s.

### Assessment

**Task quality:** Needs fixes

**Reasoning:** The fail-open and freeze analysis holds everywhere I checked: absent values keep their old defaults, a bad value fails closed, a 0 lifts the limit without Infinity, and the sync carries 0. Two things block approval: the bench task cap still follows a 0 up to the 4 h hang guard (the controller ruling, I1), and an over-budget week with day slots left makes every idle tick poll the population through the mission CLI (I2).
