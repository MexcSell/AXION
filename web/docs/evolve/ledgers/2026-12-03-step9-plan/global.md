## Global Constraints

- A stored 0 = no limit for `changesPerDay`, `wallMinutes`, `engineerMinutes`, `rollbacksToPause`, `benchCyclesPerDay`,
  `benchWeeklyMinutes`; it lifts the host ceiling too (S9-R1). Non-zero values keep their ranges and their ceiling min().
- Ranges (contract): `changesPerDay` 0 or 1..48; `wallMinutes` 0 or 10..45; `engineerMinutes` 0 or 5..30; `rollbacksToPause`
  0 or 1..2; `benchCyclesPerDay` 0..20 (default 1); `benchWeeklyMinutes` 0 or 60..10080 (default 240). Defaults otherwise
  unchanged (48/45/30/2).
- **Absent is never 0** (S9-R3): absent `benchCyclesPerDay` → no cycles (as today); absent `benchWeeklyMinutes` → 240; a
  `null` settings row → HOST_LIMITS. A wrong type stays a `ConfigError` (fail closed).
- Runner: no-limit is `null` in `Limits` (never Infinity); one helper `underLimit(n: number, limit: number | null): boolean`;
  the status sync / scorecard / CLI carry 0 and print "no limit" (S9-R4).
- Hang guard (S9-R4b): `HANG_GUARD_MS = 4 * 60 * 60_000`, a host constant: the wall of a change and the engineer cap when the
  setting is 0. The Workshop's engineer clamp follows the setting: non-zero → min(setting, host 30 min); 0 → HANG_GUARD_MS.
- Host constants that are not settings do not change (S9-R5): `SELF_IMPROVE_WALL_MS`, re-judge 60/45, `stoppedPerPurposePerDay`,
  `MANUAL_BENCH_PER_DAY`, one-off 150, the quota courtesy. The cycle reserve (70) and the re-judge week check apply only
  while `benchWeeklyMinutes` is non-zero.
- Anti-gaming (step 4 §6.5, binding): no task id, per-task result or repeat subset in any reason, line, page or CLI output.
- Server vitest always with `--maxWorkers=4`. Runner tests: `cd evolve/runner && node --test --experimental-strip-types`
  (see package scripts). Never edit `/srv/axion-evolve/*`. No commits to `main`.
- Copy and UI: plain words; the page fits one screen at 1440×900; 0 shown as "no limit" everywhere a limit is shown.

## Review Focus

1. A Guard rollback to a step 8 image: `config` answers without `benchWeeklyMinutes`; the runner must use 240, not "no limit".
2. `rollbacksToPause 0`: `pauseOnStreak`/`streakPause` must never pause (today `0 < 0` is false → pauses on every call).
3. `changesPerDay 0` in `bench.ts`' claimable check: "a mission is claimable" must still stop a bench run (the logic flips).
4. `wallMinutes 0`: the checkpoint never throws for the wall before the 4 h hang guard; `capMs` math never yields 60 s.
5. A sync envelope with a no-limit value passes the CLI's `int4` schema (carried as 0) — one bad envelope drops the whole sync.

---
