# Recon: runner sites for step 9 (a read-only survey; verify line numbers, they may drift)

## effectiveLimits (evolve/runner/limits.ts:66-80)
`cap = (k, ceiling, floor) => Math.max(floor, Math.min(int(o, k), ceiling))`; changesPerDay floor 0, wallMs/engineerMs floor 0
(×60_000), rollbacksToPause floor 1. `int()` (:58-61) throws ConfigError on a non-integer (keep: fail closed). A stored 0 must
be handled BEFORE min() (min(0, ceiling) = 0). Negative today floors to 0 (limits.test.ts:25) — plan says negatives → ConfigError.

## changesPerDay
- loop.ts:1656 `const capped = count >= limits.changesPerDay;`
- loop.ts:1757 text "The day cap of ${limits.changesPerDay} changes is reached..."
- ideas.ts:306 `if (claimsToday(h, fx.now()) >= limits.changesPerDay) return null;`
- bench.ts:252 reads `effectiveLimits(cfg.settings).changesPerDay`; bench.ts:265 `if (claimsToday(...) >= changesPerDay) return null;`
  ("the day cap: nothing could be claimed today" → the bench may run). With no limit, a claimable mission must still stop the
  bench (Review Focus 3).
- cli.ts:280 status "changes today (UTC): N of ${limits.changesPerDay}"
- scorecard.ts:163 passes it into the synced status.

## wallMinutes / engineerMinutes
- loop.ts:864 `if (elapsed() >= lim.wallMs) throw new Stop(...)` (checkpoint)
- loop.ts:923 `capMs = Math.max(60_000, Math.min(lim.engineerMs, lim.wallMs - elapsed()))`
- bench.ts:419 `capMs: Math.max(60_000, Math.min(lim.engineerMs, lim.wallMs))`
- cli.ts:277 status text; scorecard.ts:164-165 `Math.round(o.limits.wallMs / 60_000)` (Infinity → null in JSON → sync refused)
- workshop.ts:370 `const capMs = typeof o.capMs === 'number' && Number.isFinite(o.capMs) && o.capMs > 0 ? Math.min(o.capMs,
  cfg.engineerCapMs) : cfg.engineerCapMs;` — the host 30-min clamp (WORKSHOP_DEFAULTS.engineerCapMs workshop.ts:89,
  CAPS.engineerMs config.ts:23, used at effects.ts:1020). S9-R4b: non-zero setting → min(setting, 30 min); 0 → HANG_GUARD_MS.
- workshop.ts:272-273 `timeoutMs: capMs + 120_000`, `x.sleep(capMs, ac.signal)`; effects.ts:1065 `setTimeout(resolve, ms)` —
  never pass Infinity (fires at once; > 2^31-1 ms also clamps to 1 ms). HANG_GUARD_MS (4 h = 14_400_000) is safe.

## rollbacksToPause
- loop.ts:745-753 `pauseOnStreak(fx, id, limit)`: `if (rollbackStreak(...) < limit) return null;` — with 0 it pauses on every call.
- loop.ts:759-763 `streakPause`: same.
- Call sites: loop.ts:844, :1493 (`o.limit()`), :1621-1623 (closure with HOST_LIMITS fallback on read error), :1647, :1812,
  :1828, :1845 (startup recovery with HOST_LIMITS.rollbacksToPause), :1945, :2029, :2034.
- cli.ts:281 "rolled back in a row: N (pauses at ${limits.rollbacksToPause})"; scorecard.ts:166.

## benchCyclesPerDay
- selfimprove.ts:557-560 `cyclesPerDay(s)`: `typeof v === 'number' && Number.isInteger(v) ? Math.max(0, Math.min(v,
  BENCH_CYCLES_CEILING)) : 0` — absent reads as 0 = off. Must become `'off'` for absent (S9-R3), `null` for 0.
- selfimprove.ts:602-603 `if (perDay <= 0) return null;`; :621 `>= perDay` (step 4 path); :696 and :716 `>= perDay`
  (populationTick); cli.ts:376-379 `self-improve --now` refuses `perDay <= 0` and `n >= perDay`.
- BENCH_CYCLES_CEILING is already 20 (Task 1). selfimprove.test.ts:663 (`benchCyclesPerDay: 5` → null "ceiling is 2") is red: update.
- cyclesToday at selfimprove.ts:533; `started` in-memory per-day counter.

## Weekly budget (evolve/runner/population.ts)
- POPULATION :39-50: weeklyEngineerMin 240, oneOffEngineerMin 150, cycleReserveMin 70, rejudgeReserveMin 45, rejudgeCapMin 60.
- budgetCheck :282-294 (one-off callers oneoff.ts:235, :299 with oneOff true; the normal-cycle branch looks unused).
- cycleBudget :471-475 (caller selfimprove.ts:723; a hit writes a `self-improve` line outcome `budget`, uses the day slot).
- rejudgeBudget :478-495 (caller rejudge.ts:291).
- Texts with "cap 240": population.test.ts:28, :332-340, :539-553; selfimprove.test.ts:1120-1139, :2127, :2268-2275.

## Status sync
- scorecard.ts:162-168 builds `limits` for EvolveRunnerStatus; loop.ts:1572-1580 syncIfChanged; the mission CLI's sync schema
  (server/src/cli/evolve-missions.ts:642,654) requires `int4` (int, min 0) for each limit: carry 0 for no limit.
- HOST_LIMITS used when limits were never read: loop.ts:1577.

## Old-semantics tests to update
limits.test.ts:13-30; selfimprove.test.ts:632-636, 658-663; loop.test.ts:3139,3145 (`changesPerDay: 0` used as "capped" in the
chat-check/capIdle tests: use a positive cap reached instead); population.test.ts budget texts.

## Scheduling (S9-R9)
loop.ts ~1736-1746 idle branch: `if (idea !== null || !limits.ideasEnabled) await selfImproveTick(...)`. With ideas on and no
round due (`idea === null`), self-improvement now runs too.
