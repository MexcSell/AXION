# Task 2 report: S10-R1, S10-R7, S10-R8

## Changes
- evolve/runner/popcycle.ts: new exported pure `youngLeaver(pool, now, child, trainTotal)`; in `joinPool` (non-force only), when `trimPool` returns ok:false the turnover branch runs. It applies only when the pool (child excluded) holds exactly P=5 members and no old non-active member is stuck. A refused write logs and falls to the "pool full" path unchanged. The reason is `left the pool (replaced by v<child>: fitness + 0.5 × novelty <c> beats <m> by at least one task, S10-R1)`, redacted (`ctx.red`), cut to 300. Then `pop` is updated, a `left` line is written, and the join goes on as today. The cycle's end reason still ends "; v<N> left the pool" (`left` is set).
- evolve/runner/bench.ts: exported `MISSION_CLAIMABLE = 'a mission is claimable'`, used by `benchStopReason`; the two between-task stop reasons are now `stopped before task ${i+1} of ${tasks.length}: ...` (no task id).
- evolve/runner/oneoff.ts: `stoppedToday` skips a `stopped` line whose reason includes `MISSION_CLAIMABLE`, for purposes `cycle` and `repeat` only (decision below).
- Tests updated for the new stop text: bench.test.ts (`before task 2 of \d+`), selfimprove.test.ts line ~868.

## Decision (concern)
Skipping claimable stops in `stoppedToday` for every purpose broke the existing rejudge F1 test (two claimable-stopped rejudge runs make the re-judge wait for the day). Design S10-R7 names only the cycle rule, so the skip is limited to `cycle` and `repeat`; the A/A, seed and rejudge counts are unchanged.

## New tests
- selfimprove.test.ts "S10-R1: youngLeaver ...": pure helper. Exactly 1/N above (float sixths) returns the member; 1e-6 under, half a task and equal return null; the active is never returned even when it is the lowest; null fitness is 0; novelty counts with λ; an empty pool, an active only and old members only return null; a tie follows evictee's order.
- selfimprove.test.ts "S10-R1: every member under 3 days old ...": cycle. (b) the child above the weakest young member: `left` line v7 with the S10-R1 reason (regex, ≤300), the child `joined`, 5 members in the pool, the active stays, the end reason ends "; v7 left the pool", no task id in the population lines. (c) under the margin: "pool full", no writes. (d) one member 5 days old: it leaves by the old rule (no S10-R1 text). Fails without the popcycle change (checked by stash).
- selfimprove.test.ts "S10-R7": `stoppedToday` one claimable + one other = 1; two claimable = 0; an old line with a task id counts the same; aa and rejudge keep counting; an error counts; two claimable stops leave the cycle running (propose called, no hold log); two other stops plus one claimable hold the cycles.
- bench.test.ts "S10-R8": the stop reason matches `/^stopped before task \d+ of \d+: /`, includes `MISSION_CLAIMABLE`, contains none of the fixture task ids.

## Results
`cd evolve/runner && node --test --experimental-strip-types *.test.ts`: 740 tests, 740 pass, 0 fail.
