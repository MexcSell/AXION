# Task 2 report: runner (step 9)

Worktree /home/luca/AXION-s9, branch evolve-step9, base aa110558 (Task 1); the branch also gained 322f538b (a T1 fix) meanwhile.
Commits:
- **be9c1822** `evolve(9/T2): runner: a stored 0 = no limit ...`: all code and tests.
- **5feb0ba6** `evolve(9/T2): runner: --now usage and header text ...`: the USAGE line, the cli.ts header and an oneoff.ts comment. Text only.
Only `evolve/runner/*` touched (no web/, server/ or shared/ change).

## What changed, by file

- **limits.ts**
  - `Limits` fields are now `number | null`; null means no limit. `HOST_LIMITS` stays numeric.
  - `effectiveLimits` order: `int()` first (wrong type → ConfigError), then `< 0` → ConfigError, `=== 0` → null (the ceiling is lifted too), otherwise `min(v, ceiling)`. The old floor at 1 for rollbacks is gone, because 0 now means no limit. `null` settings → HOST_LIMITS.
  - New: `HANG_GUARD_MS = 4 h`, `BENCH_WEEKLY_DEFAULT_MIN = 240`, `underLimit(n, limit)`, `limitText(limit, unit)` ("no limit" | "N unit"), and `limitNum` (null → 0, used by the sync).
  - `weeklyBudgetMin(st)`: absent (or a null row) → 240; 0 → null; any other integer as stored. A present value that is not an integer, or is negative, is a ConfigError (fail closed, never null).
- **selfimprove.ts**
  - `cyclesPerDay(st)` returns `number | null | 'off'`. Absent, not an integer or negative → `'off'`; 0 → null; otherwise `min(v, 20)`.
  - `selfImproveTick`: `'off'` → null. Every day-cap comparison goes through `underLimit`, in both the step 4 and population paths, including the "known done" short-circuit.
  - `populationTick`: reads `weeklyBudgetMin(st)` first inside its try. A ConfigError there means "not started": no one-off, no re-judge, no cycle. It passes `weeklyMin` to `rejudgeStep` and `cycleBudget`.
  - New: the `budget` line is written once per UTC day (history, or an in-memory `budgetDay`). Later budget refusals that day write no line and take no slot, and the cycle runs as soon as the week's minutes allow. Cap 1 behaves exactly as before.
- **population.ts**
  - `cycleBudget(weekSeconds, weeklyMin)`: null → no check and no 70-minute reserve. The text names the budget in force ("cap N").
  - `rejudgeBudget({..., weeklyMin})`: null → no week check. The 60-minute cap and the 45-minute reserve per base stay.
  - `budgetCheck` (one-off, 150) is unchanged (S9-R5). `POPULATION.weeklyEngineerMin` stays 240 as the documented default; a test pins it equal to `BENCH_WEEKLY_DEFAULT_MIN`.
- **rejudge.ts**: `rejudgeStep(fx, set, { ownerStop, weeklyMin })`. `weeklyMin` is required, so the compiler finds every caller; it is passed on to `rejudgeBudget`.
- **loop.ts**
  - `pauseOnStreak` and `streakPause` take `number | null`; null never pauses. The settle `limit` callbacks are `Promise<number | null>`.
  - Wall: `wallMs = lim.wallMs ?? HANG_GUARD_MS`. The checkpoint's Stop text names the 4 h hang guard when no wall is set.
  - Engineer cap: `max(60 s, min(engineerMs ?? HANG_GUARD_MS, wallMs - elapsed))`. It sends `noEngineerLimit: true` when `engineerMs` is null.
  - Day cap: `capped = !underLimit(count, changesPerDay)`; the requeue text uses `limitText`.
  - S9-R9: the idle branch calls `selfImproveTick` unconditionally once no idea was filed. A due round still runs first, and a filed idea is still claimed in the same tick.
  - startup's settle now uses the setting in force (unreadable → host 2), so `rollbacksToPause 0` cannot be undone by a restart.
  - approve's `finally` used `limits?.rollbacksToPause ?? HOST`, which would have turned null back into 2. It now reads `limits !== null ? ... : HOST`.
  - `RunnerEffects.engineer` gets `noEngineerLimit?: true`.
- **workshop.ts**: `runEngineer` with `noEngineerLimit` clamps to `HANG_GUARD_MS` instead of `cfg.engineerCapMs` (30 min). A missing or invalid `capMs` still gets 30 min (fail closed).
- **effects.ts**: a comment only (the flag passes through `engineer(e)` unchanged).
- **bench.ts**
  - `benchStopReason`: `if (!underLimit(claims, changesPerDay)) return null`, then it falls through to the claimable check.
  - New `benchCapMs(lim)` (hang guard for an unset limit). `runTask` passes `noEngineerLimit`.
- **ideas.ts**: the day cap goes through `underLimit`.
- **scorecard.ts**: `runnerStatus.limits` carries null as 0 (`limitNum`; wall and engineer null → 0). The `EvolveRunnerStatus` shape is unchanged.
- **cli.ts**
  - status: a set limit prints the same text as before. A stored 0 prints "no limit on changes/day", "wall no limit", "engineer no limit", "no pause after rolled-back changes (no limit)", "changes today (UTC): N (no limit)" and "rolled back in a row: N (never pauses: no limit)".
  - The `runner lock:` and `guard:` lines are byte-identical (golive.sh reads them).
  - `self-improve --now`: the up-front `n >= perDay` refusal is gone. The tick decides, so a qualifying re-judge or the one-off work runs at the day cap. When the tick returns null, the error names the bench stop, else the day cap ("N self-improvement cycles today already (at most M per UTC day)"). `'off'` still refuses up front, with a new text.

## Review Focus → pinning tests

1. **Guard rollback to a step 8 image (no `benchWeeklyMinutes`) → 240.**
   - limits.test "weeklyBudgetMin: absent → 240 …" (also a null row, and bad values → ConfigError).
   - selfimprove.test "step 9 (S9-R6): the weekly budget from benchWeeklyMinutes; absent → 240 …": the absent case gives `budget` at 171 + 70 > 240; bad values give no cycle and no line.
   - The existing step 7/8 budget tests (default fixture has no `benchWeeklyMinutes`) still pass at 240.
2. **`rollbacksToPause 0` never pauses.** loop.test "step 9 (Review Focus 2) …" covers:
   - 5 prior rollbacks, then 3 more claims rolled back: never paused.
   - A settled rollback at tick start: no pause.
   - startup with the setting 0: no pause; with unreadable settings: still pauses at host 2.
   - approve: not refused, and a rolled-back approve does not pause.
   - limits.test "a stored 0 → null …" (the floor at 1 is gone).
3. **`changesPerDay 0` in `benchStopReason`.** bench.test "step 9 (Review Focus 3) …": with 500 claims today, a claimable mission still stops the bench (before start and between tasks). Nothing claimable → no stop; −1 → settings unreadable (a stop). loop.test "step 9: changesPerDay 0 → never capped …" covers the tick and ideas.
4. **`wallMinutes 0`.** loop.test "step 9 (Review Focus 4) …":
   - 3 h 59 m at the review checkpoint → live, with engineer cap 30 min (never 60 s).
   - 4 h 01 m → Stop "hit the 4 h hang guard (no wall-time limit is set)".
   - Both 0 → engineer cap HANG_GUARD_MS, then HANG_GUARD_MS minus elapsed, with the flag.
   - Engineer 0 → 45 min from the wall, with the flag.
   - bench.test "step 9 (S9-R4b) …" and workshop.test "step 9 (S9-R4b) …" (the clamp with and without the flag, and invalid capMs → 30 min).
5. **Sync envelope carries 0.**
   - scorecard.test "step 9 (S9-R4, Review Focus 5) …" (all null → 0, survives JSON; one null).
   - loop.test "step 9 (Review Focus 5) …" (the real sync after a tick: integers ≥ 0).
   - The server test `evolve2-runner-bodies` passes.
   - I read the real sync schema without editing it. `server/src/cli/evolve-missions.ts:643` defines `int4 = z.number().int().min(0).max(2 ** 31 - 1)`, and `:655` uses `limits: { changesPerDay, wallMinutes, engineerMinutes, rollbacksToPause: int4, ideasEnabled }`. All four take 0, so there is no Task 1 gap.

## Other required tests

- Each of the four limits at 0: limits.test, loop.test RF2/RF4/changesPerDay, bench.test, workshop.test (engineer cap = HANG_GUARD_MS).
- Absent vs 0, for cycles and weekly: selfimprove.test "cyclesPerDay: absent or invalid → off; 0 → null …" and "benchCyclesPerDay 0 → no day cap …; absent → no cycle at all"; plus limits.test and selfimprove.test for weekly.
- 20 cycles honoured: selfimprove.test "benchCyclesPerDay 20 is honoured …" (19 → runs, 20 → none, 25 → 20; both paths) and --now with 19 today.
- Weekly 0 → no `budget` line and no reserve: population.test (cycleBudget null; rejudgeBudget null keeps its cap) and selfimprove.test (no budget line; a re-judge member starts whatever the week, its 60-minute cap still ends it).
- Budget line bounded: selfimprove.test "the budget line is written once per UTC day …": one line per day, the cycle runs when the week frees up, and with 20 a day only one slot is used.
- S9-R9: loop.test "the idle tick …": cadence wait → the cycle runs; a filed idea → claimed and changed, no cycle. The old "no round → no cycle" assertion is flipped.
- `--now` runs a re-judge at the day cap: selfimprove.test "step 9: self-improve --now runs a qualifying re-judge at the day cap …". It also covers the cap refusal text, 0 → runs, and absent → refused.
- Status prints "no limit": cli.test "step 9 (S9-R4): status prints "no limit" …".

## Old-semantics tests updated

- limits.test: removed "rollbacks 0 → floored 1" and "−3 → 0"; those cases now live in the step 9 test.
- selfimprove.test:635: `benchCyclesPerDay 0 → null` became invalid values → null.
- selfimprove.test:663 (`5 → null "ceiling is 2"`) became "two a day: both used".
- loop.test:3139/3145: `changesPerDay: 0` as "capped" became `changesPerDay: 1` with one claim today (`CLAIMED_TODAY`).
- loop.test idle-tick test: the cadence case flipped.
- population.test: `cycleBudget` and `rejudgeBudget` get `weeklyMin`.
- cli.test:618: the day-cap pre-refusal is gone (moved to the tick, tested in selfimprove.test); the test now checks the absent → off refusal.

## TDD evidence

RED was captured before each implementation; the raw output is in the scratchpad, not committed.
- limits.test against aa110558 (a `git archive` copy): `SyntaxError: ... does not provide an export named 'BENCH_WEEKLY_DEFAULT_MIN'`.
- population.test on the base copy: 4 failing (cycleBudget and rejudgeBudget with weeklyMin, and the null cases).
- selfimprove.test before selfimprove.ts changed: 10 failing. These include the old step 7/8 budget tests: with population.ts already changed, a missing `weeklyMin` (undefined) silently removed the budget, which is the fail-open the required parameter now prevents.
- bench.test: 2 failing. The claimable mission at "no limit" did not stop the bench (`500 >= null` is true); the cap was 60 s.
- workshop.test: 1 failing (clamped to 30 min).
- loop.test: 5 failing, with these actual values:
  - "wall cap of 0 min before attempt 1"
  - `{kind:'cap',count:60}`
  - `'paused'`
  - sync `{changesPerDay: null, wallMinutes: 0, ...}`
  - the S9-R9 case
- cli.test: 2 failing (status text, absent refusal); selfimprove --now: 1 failing (refused at the day cap).

GREEN: every file above passes after its change.

## Final verification (at 5feb0ba6)

- `cd /home/luca/AXION-s9 && node --test evolve/runner/*.test.ts` → **tests 722, pass 722, fail 0** (base was 701 with 1 red, `selfimprove.test.ts:663`). No warnings in the output.
- Runner typecheck: an ad-hoc tsconfig extending server/tsconfig.json over `evolve/runner/*.ts`. **0 errors in non-test files** (baseline 0).
  - Test files: 56 vs a baseline of 55. The one extra is the same pre-existing TS2741 class in workshop.test.ts: the file's `mission` fixture has no `origin`, and the new test calls `runEngineer` with it, like the 43 existing calls.
- `cd server && npx tsc --noEmit -p .` → exit 0.
- `npx vitest run --maxWorkers=4 test/evolve2-runner-bodies.test.ts` (test-DB env sourced) → 1 file, 25 passed.

## Concerns / decisions to check

1. **Negative `benchCyclesPerDay` → `'off'`, not a ConfigError.** `cyclesPerDay`'s callers (`selfImproveTick`, `--now`) must not throw, and `'off'` is the same fail-closed outcome. A negative weekly value and the four Limits numbers do throw a ConfigError.
2. **The budget line is now once per UTC day.** This is a behaviour change, not in the brief. Without it, with cycles 0 (or 20) and the weekly budget reached, every 30-second idle tick would write a `budget` line and take a slot. Cap 1 behaves exactly as before. While over budget, each idle tick still makes one `bench-usage` CLI call, so the cycle can start as soon as the rolling week frees.
3. **startup now reads `config` for its settle's rollback limit**; unreadable settings still fall back to the host 2. This is an extra CLI call at startup. Without it, a restart could pause the runner with `rollbacksToPause 0`. The existing I1 test still passes.
4. **Bench tasks follow the settings.** With `engineerMinutes 0` and `wallMinutes 0` a bench task may run up to 4 h, bounded by the 3 h cycle wall checked before each task. Bench timing is then not comparable with runs made under 30-minute caps.
5. **S9-R9 cost**: a cycle can hold the lock for hours, and a bench stops only for a claimable mission, not for a due idea round. This is accepted in the design.
6. The `--now` day-cap refusal now comes after `killWorkers`, `closeLeftoverBenchRuns` and `benchRemove`, which are harmless under the lock.

---

## Fix round 1 (review task-2-review.md): commit 0b4ae776

### What changed

- **I1 (controller ruling): `bench.ts`**
  - `benchCapMs(lim)` is now `max(60 s, min(engineerMs ?? CAPS.engineerMs, wallMs ?? CAPS.engineerMs, CAPS.engineerMs))`, with CAPS from config.ts. The `HANG_GUARD_MS` import is gone.
  - The `noEngineerLimit` spread at the `runTask` call, the `runTask` parameter and the spread at `fx.engineer` are removed, so bench runs keep the Workshop's 30-minute clamp as well.
  - Header comments are updated.
  - Real changes (`loop.ts`) keep the hang guard for 0.
  - This replaces concern 4 of the first report: bench tasks no longer follow a 0 above 30 minutes.
- **I2: `selfimprove.ts`**
  - New `BUDGET_QUIET_MS = 15 min`. A per-runner in-memory `budgetHeld {base, at, weeklyMin}` is set whenever `cycleBudget` refuses and cleared when it passes.
  - `populationTick` now also returns null right after the "known done" check when all three hold:
    - the one-off work is known done;
    - `rejudgeKnown(base) === 'none'`;
    - a refusal on the same base, under the same `weeklyMin`, is under 15 minutes old.
  - Such a tick makes no bench stop check, no population read and no bench-usage call.
  - A changed budget setting is read at once. When the week frees, the cycle starts at most 15 minutes after the last refusal.
- **Exit check 1: `cli.ts` status.** Two lines now follow the limits line:
  - `cycles per day: N | no limit | off` ("off" when self-improvement is off, or the value is absent or unusable);
  - `bench minutes per week: N | no limit` (absent → 240; a bad stored value → `? (<reason>; no cycle starts)`);
  - both print `?` when `config` cannot be read.
  - The other status lines are unchanged.

### Tests

- bench.test: "step 9 (controller ruling): a bench task's cap never follows a 0 up …" pins 30/30/30/10 minutes, a set wall of 20 → 20, and no `noEngineerLimit` on any bench engineer call. It replaces the old 4 h test.
- selfimprove.test: "step 9 (fix round 1, I2) …". Over budget with cycles 0:
  - two more ticks within 15 minutes add no entry to `calls` (no CLI call);
  - at 15 minutes it reads again: bench-usage ×2, still one budget line;
  - when the week frees it waits until 15 minutes, then the cycle runs;
  - a new `benchWeeklyMinutes` is read at once.
  - The earlier "budget line once per UTC day" test is adjusted: ticks within 15 minutes now return null instead of `budget`.
- cli.test: "step 9 (exit check 1): status prints cycles per day and bench minutes per week …" covers 20/600, 0/0 → no limit, switch off → off, absent → off/240, null row → off/240, weekly −5 → "?", and config unreadable → "?".

**RED:** I copied HEAD (5feb0ba6) with `git archive` and ran the new test files against it. All four new or changed tests failed there: cli 1, bench 1, selfimprove 2.

**GREEN:**
- `node --test evolve/runner/*.test.ts` → **tests 724, pass 724, fail 0**.
- Ad-hoc runner tsc: 0 errors in non-test files (56 in total, the same pre-existing test-file count as before).
- `server npx tsc --noEmit -p .` → exit 0.
- server/test/evolve2-runner-bodies.test.ts was **not run** this round. Without the test DB env (as instructed, nothing was sourced) it fails at setup with "TEST_DATABASE_URL missing"; it never reaches the shapes. No shape it pins changed this round: `RunnerEffects.engineer` is unchanged, and `runTask` is internal.

### Concerns

- After the weekly budget frees, or after the owner lifts a budget, a cycle can start up to 15 minutes late. A changed `benchWeeklyMinutes` is read at once.
- After 15 minutes the full read (rejudgeStep → loadPopulation, then bench-usage) happens again. That is about 4 reads an hour while over budget, not about 120.
- Minor items M1–M5 of the review were not part of this round and are left as they were.
