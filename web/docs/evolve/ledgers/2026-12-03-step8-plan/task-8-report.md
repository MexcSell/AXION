# Task 8 report: step 8 evidence collector

## Implemented
- `web/docs/evolve/step8-evidence/collect.mjs`: read-only, step 7's helpers (`jsonl`, `after`, `sh`, `pick`) plus `psql`/`rows` (a failed query returns null).
  One section per design §7 check, in order:
  1. Calibration: runs `evolve/runner/calibrate.ts` (path resolved from the collector's own URL), prints its table, PASS/CHECK for worse child
     <= 2%, 2-tasks-better >= 60%, train minutes <= 40 for every child (the design's "train part" column), and the runner files defining `pass3`
     (readdir + regex over `*.ts` minus tests; expected `calibrate.ts` only).
  2. `axion-evolve population` and `evolve_population` (version, in_pool, runs, mean_solved, train_solved, rejudged_at) on the installed base;
     falls back to the step 7 columns with a note when the new ones are absent.
  3. `population` lines whose outcome starts `rejudge` (so `rejudge` and `rejudge-ended`); audit `evolve.strategy.rejudge` (at, subject, outcome).
  4. `self-improve` lines with `scores`/`repeatRuns`/reason, cycle population lines, count of cycles with a decision recorded.
  5. Bench minutes per purpose and state over 7 days, the week's counted minutes vs 240 (as T3's `benchUsage`: cycle/manual/repeat/rejudge any
     state, aa/seed not done), re-judge minutes on the base vs 60, per cycle end-line `repeatRuns` and `repeat` bench starts between its start and end (<= 2).
  6. Counts of installed task ids (from `/srv/axion-evolve/guard/evolve/bench/tasks.json`, the installed copy) in runner-history reasons,
     `evolve_strategies.decision_reason`, `evolve_population.left_reason`/`rejudge_reason`: counts and field names only. Extra guard: the whole
     document is scrubbed of the ids before printing (`[task id]`), the number scrubbed is printed; so the committed output cannot hold one.
     Switched commits as step 7's; per-task bench lines counted only.
  7. Bench runs ended `stopped` with "a mission is claimable" (time, run id, purpose from the start line; never the reason) and the next two mission
     end lines; missions ended/live, outcome verdicts, pause/resume.
- Absent step 8 fields print "none yet" / a note. `jsonl` tolerates a missing file. `since` default `2026-12-03T00:00:00Z` (validated ISO; it is
  interpolated into SQL).
- `web/docs/evolve/step8-evidence/calibration.md` = `node evolve/runner/calibrate.ts` output on this commit (bounds: worse 1.6%, 2-better 71.4%, max train 36.2 min; no task id).
- `web/docs/improve/STATE.md`: step 8 "in progress" line and S8-R8 under the step 7 "Next: step 8" lines; nothing else changed.

## Tested
- `node --check collect.mjs`: OK. Collector NOT run against live.
- Beyond the brief (no live access): ran a temp copy with the root pointed at a scratch fixture and stub `sudo`/`axion-evolve` on PATH
  (fixture history had a reason with a real task id): all sections rendered, absent fields printed "none yet", the id was counted (check 6 CHECK) and
  scrubbed to `[task id]`. Temp copy deleted. Confirmed `calibration.md` and `collect.mjs` contain none of the 20 task ids.

## Files
web/docs/evolve/step8-evidence/collect.mjs, web/docs/evolve/step8-evidence/calibration.md, web/docs/improve/STATE.md

## Notes / concerns
- Unknown until T4-T7 land: exact outcome names of the re-judge population lines (matched by `/^rejudge/`) and where the end line puts `repeatRuns`
  (read as a top-level field). Adjust if those tasks name them otherwise.
- The cycle-minutes column of the table (train + holdout) is 41.9 for "2 tasks better"; the design's bound is on the train part (34.9), which is what is checked.
