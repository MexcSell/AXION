# Go-live 2 fix round 1 (from the review gl2-review.md in this folder: read I1, M1, M3, M4, M5, M7 there)

Worktree /home/luca/AXION-s13, branch evolve-step13 (HEAD 98ad1990). Same rules as gl2-bars-brief.md (no ids or bench data
anywhere, no vitest, no db env, no subagents, runner suite + both tsc only). One commit:
`evolve(13): go-live 2 review fixes: the re-judge budget tests exercise the new cap and reserve; stale texts; committed-file load test`.

1. **I1 (Important).**
   - `evolve/runner/selfimprove.test.ts` ~3059-3076 ("two stopped rejudge runs past 15 minutes never cut the started member"):
     make the budget bite again. A member started only through stopped runs must be over the cap (use a `usage` of
     `rejudgeSeconds: (POPULATION.rejudgeCapMin - POPULATION.rejudgeReserveMin) * 60 + 1` or equivalent derived from
     `POPULATION`), and prove it is still not cut. Retitle with the cap built from the constant. Keep the test's original
     point: final review F1, a started member is never cut.
   - `evolve/runner/population.test.ts`: the `rejudgeBudget` `started: true` case must have both the week and the cap over
     (e.g. `rejudgeSeconds: 241 * 60`).
   - Move the tick-level week cases at ~2916 and ~3415 (`weekSeconds: 195 * 60 + 1`) to the new reserve's edge
     (`(240 - 80) * 60 + 1`, derived from `POPULATION` if readable). Check that what each asserts still holds there (the cycle's
     own 70 reserve does not trip at 161, so an assertion of `budget` may now be a cycle start instead: keep the test's intent,
     the re-judge member does not start, and assert whatever the tick now does, with a comment).
2. **M1.** `evolve/runner/rejudge.ts:302`: fix the comment (80 > 70: between 160 and 170 minutes of a 240 week the re-judge
   member is held back and the cycle starts in the same tick). Add one tick test at `weekSeconds: 165 * 60` with the default
   weekly 240: no re-judge member starts, the cycle runs.
3. **M3.** `evolve/runner/calibrate.ts` CLI (~320-339): when the file's base is not the current set's, simulate at the bars the
   file was chosen under (the same rule as the test helper) and print one line saying so ("calibration.json is the previous
   set's (B12): tables at set (a), the bars it was chosen under; the install bars are (b)", built from barText, no typed bars).
   Share one small exported helper between the CLI and the test if that is clean; else duplicate it in 3 lines.
4. **M4.** The helper's previous-set branch is a one-time fact: key it on B12's base (`363189c61e73a15a419d2894d17a58eda0f6cd11`)
   → `BAR_SETS[0]`, and fail with a clear message for any other previous-set base ("record the bar set the previous file was
   chosen under"). Doc comment says so.
5. **M5.** `evolve/runner/rejudge.ts:8` ("reserves 45") and `selfimprove.test.ts:2788` ("60 minutes per base"): build or state the
   new values (prefer naming `POPULATION.rejudgeReserveMin` / `rejudgeCapMin`). `selfimprove.test.ts:2602` (and nothing else):
   d = 5/3 is a third under the run-3 bar, not a sixth.
6. **M7.** Add one committed-file test (where the "calibration is for the current task set or the previous one" test lives, or
   in a bench test file if it fits better) that loads the real `evolve/bench/tasks.json` and runs `loadOldSets` with a fake
   `RunnerEffects` reading the real `tasks-v<k>.json` and `reserve.json` from disk: `ok` is true, the old versions are
   `requiredOldVersions(set.version)`, the reserve is present. Counts/booleans only in messages.

Report to `gl2-fix-report.md` in this folder: per item what changed; runner count; tsc; commit. Return status, commit, one-line
summary, concerns.
