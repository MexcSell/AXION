# Task 3 report: old sets for any version, the reserve forbidden, generic data attributes (S13-R1, S13-R4)

Commit: 110239d9 `evolve(13): S13-R1/R4 old task sets for any version, the reserve forbidden, generic data attributes never bare` (branch evolve-step13).

## Implemented
- selfimprove.ts: `requiredOldVersions(n)` (n -> [1..n-1]), `loadOldSets(fx, set)` (never throws; tasks-v1 must parse with no version, tasks-v<k> with version k; reserve present -> version 3, absent -> ok:false from v4; a v2 set needs v1 only and does not read the reserve, i.e. today's step 7 behaviour), `GENERIC_DATA_ATTRS`, `OLD_SETS_REASON`, new `TASK_SET_SKIP_REASON` text. `oldSetsUsable` and `V1_UNUSABLE_REASON`/`V2_UNUSABLE_REASON`/`V3_OLD_SETS_REASON` removed.
- populationTick fail-closed uses `loadOldSets`; runCycle uses `loadOldSets` for version >= 3 (forbidden union = `[set, ...old, ...(reserve ? [reserve] : [])]`), and for a v2 set keeps the optional tasks-v1 read through `benchTasksOld(1)` (an unusable one ends `error` with `OLD_SETS_REASON`). Evidence `since` still starts at v1's build time.
- `forbiddenPatterns`: `bare` leaves out `GENERIC_DATA_ATTRS` (case-insensitive); the whole valued name stays.
- oneoff.ts: old pool read from `benchTasksOld(set.version - 1)` when `set.version >= 3`.
- loop.ts: `benchTasksV1/V2` replaced by `benchTasksOld(k)`. effects.ts: option `benchOldFile?: (k) => string | URL` (default `../bench/tasks-v<k>.json`); k must be an integer 1..99 (fixed error text otherwise). Reserve reader untouched (Task 2's).
- calibrate.test.ts: the pin's base is the current set's or `tasks-v<n-1>.json`'s base (when n >= 3 and the file exists); the holdout count is checked on the set whose base the calibration has (today: v3, 8).

## TDD evidence
- RED: `cd evolve/runner && node --test --experimental-strip-types selfimprove.test.ts` with the new tests and fake (old impl, temporary V1/V2 delegates in the fake): 134 tests, 9 failed (the 2 re-pinned S12-R5 tests plus the 7 new S13 tests: constants/requiredOldVersions, loadOldSets, v4 tick, reserve in the cycle, v2 optional v1, valued data attrs, v4 one-off seeding).
- GREEN: full runner suite `node --test --experimental-strip-types *.test.ts`: tests 818, pass 818, fail 0 (after the two remaining pinned-text updates below). `cd server && npx tsc --noEmit -p .`: clean.

## Files changed
evolve/runner/{selfimprove.ts, oneoff.ts, loop.ts, effects.ts, selfimprove.test.ts, bench.test.ts, loop.test.ts, calibrate.test.ts}, server/test/evolve2-runner-bodies.test.ts (stub: `benchTasksOld(k)`).
Tests moved: bench.test.ts fake + the two effects tests (benchTasksV1/V2 readers -> `benchTasksOld(k)` via `benchOldFile`, plus the shipped tasks-v1/v2 read); selfimprove.test.ts fake (`benchTasksOld`, new plan fields `setVersion`, `old`, `reserve`, `reserveThrows`); loop.test.ts fake.

## Tests whose pinned text changed
- selfimprove.test.ts: S12-R5 tick test (REASON -> new TASK_SET_SKIP_REASON); S12-R5 cycle test (V2_BAD/V1_BAD/OLD all -> OLD_SETS_REASON); S7-R9 cycle test (v1 unusable: `no usable v1 task set ...` -> OLD_SETS_REASON); F4 test (REASON and the `nothing ran: ...` regex -> new skip text).
- calibrate.test.ts pin test rewritten (names it by S13-R4).

## Self-review
- No reason, log or error quotes a task id, check name or file content; tests assert this for torn and unusable files, the reserve included.
- cli.test.ts and effects.test.ts needed no change (no use of the old names).
- Docs under web/docs mention benchTasksV1/V2 only historically; not touched.

## Concerns
- The calibration pin cannot test "accepts the previous set's base" against a fixture (it reads the real bench files); it is exercised only once a v4 tasks.json exists. The logic is a plain lookup in [current, previous].
- A v2 set ignores the reserve (kept as step 7); only version >= 3 reads it.
- No runner tsconfig, so the runner files were not type-checked (only server tsc, which covers the stub).
