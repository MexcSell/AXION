# Step 14 final fix wave: report

Branch evolve-step14, base 5f41ca63. One commit (sha in the return message). Files: evolve/bench/reselect.ts, evolve/bench/reselect.test.ts, evolve/runner/screen.test.ts, evolve/runner/selfimprove.test.ts. No bench data read or printed; synthetic fixtures only; no vitest, no DB env, no subagents.

## 1. I1: the too-few rule in code
- `reselect.ts`: `export const NEXT_MIN_VARYING = 14` and pure `nextShips(observedVarying, prevObservedVarying, train = 16)` = `ov >= Math.min(14, train) || ov > prevOv`. The `min` with `train` only matters for the tests' small trains (a train of 2 cannot be asked for 14 varying); at the real train 16 it is exactly 14.
- `--next` CLI prints the counts line, then `ships: true|false`. When false it exits 1 with a fixed text on stderr (`the new set does not ship: too few train tasks vary and not more than the previous set has; nothing written`) and does not write `--out` (the write now happens after the ship decision).
- Tests: boundaries 14 vs 15 true, 13 vs 12 true, 13 vs 13 false, 13 vs 14 false (plus 15/15, 0/0 and small-train cases); CLI refusal test (exit 1, two stdout lines, fixed err, `--out` absent).

## 2. T4 m3: one task per mission
- `selectNext` throws `a mission is in more than one task of the new set` if any mission appears in two tasks of the output (train and holdout together). Test with a reserve task holding a mission of prev's kept holdout task; control without a shared mission passes.

## 3. Minor 3: `--old` completeness
- `checkOldComplete` (called in `selectNext`, so the CLI inherits it): `old` must hold exactly one set per version 1..prev-1 (undefined version counts as 1) and, since `reserve-v<k>.json` holds version k+2, a second set at each version 3..prev-1 (the old reserves). For v4 -> v5: tasks-v1..v3 plus reserve-v1 (two sets at version 3). Anything missing or extra throws `the older sets are not the sets and old reserves of every earlier version`. Documented in a comment. For prev v3 the rule needs v1 and v2 only.
- Tests: each of the 4 sets missing in turn, empty, and one extra all throw; the CLI refuses the short list with exit 1, fixed text, nothing written.
- Consequence for the existing selectNext tests: they had `old: []` at prev v3; they now pass a synthetic `oldFor(v)` (ids 970 and up, 9xx). The holdout-fill test moved to prev v4 / reserve v4 with an explicit v1, v2, v3 plus old reserve (version 3). The existing CLI test's `--old` list now uses the synthetic v1 and v2 sets, and its expected output has the extra `ships: true` line.

## 4. Step 14 fixture ids (evolve/runner tests)
- selfimprove.test.ts (V4_OLD, RESERVE14 and their uses): t444 -> t944, t701 -> t947; the two step 14 occurrences of t501 inside new fixtures (the unusable reserve-v1 payload, the torn-reserve error text) -> t951.
- screen.test.ts RESERVE_V3: t401 -> t941.
- Older fixtures (step 13 and earlier: t501 in RESERVE13, t401 in V3, M-190, etc.) untouched. Step 14 fixtures in other files had no non-9xx ids (grep of the added lines of 789b419a and 9e7c1940).

## Suites
- runner: 849/849 pass.
- bench: 81/81 pass (was 77; +4 new tests).

## Notes / concerns
- The `train` parameter of `nextShips` is not just decoration: the brief gave 14 as a named constant and the signature with `train = 16`; I cap the threshold at `train` so the CLI's test sizes behave. Say if you want it ignored instead.
- The old-reserve rule is stated generally (versions 3..prev-1 get a second set); correct for v4 -> v5 (the only go-live 2 use), and for a later step 15 it matches reserve-v1 (v3) and reserve-v2 (v4). Not run on the real files (they stay scratch).
- Not run, by the rules: server vitest, Guard suite, tsc.
