# Task 1 report (S13-R2): the `screen` purpose on the server, contract and page

Commit 23e9fd87 on evolve-step13.

## Implemented
- Migration 0073 (up/down): drop and re-add `evolve_bench_runs_purpose_check` with `screen` appended. Down deletes `screen` runs (results cascade), then restores 0071's six; re-runnable (`drop constraint if exists`).
- Contract: `BENCH_PURPOSES` += `'screen'` (last). `FULL_SET_PURPOSES` unchanged, so bench-cached never returns a screen run.
- store.ts: `currentBenchBase` adds `purpose <> 'screen'`; the `activateStrategy` busy list adds `'screen'`; new `benchTaskCounts` (train runs of base+purpose in done/stopped per task, ordered by task_id; `seconds` = sum over every run of base+purpose, any state and split); doc comments for `benchUsage` (its week/one-off/rejudge sums already name purposes explicitly, so screen is excluded with no code change).
- CLI: `bench-task-counts` (strict zod `{benchBase: 40hex, purpose: enum BENCH_PURPOSES}`, stdin command, in COMMANDS and STEP4_STDIN); `config` answers `screening: true`. `bench-start` needed no change (the manual cap is only on `manual`).
- Page: StrategyPanel title is `Manual run` / `Screening run` / `Self-improvement cycle`. api-evolve-strategy.mjs gains check 2b: it stubs GET /evolve/bench-runs with a screen run and a manual run and checks both titles (not run).
- Existing tests updated: BENCH_PURPOSES lists (evolve7-population-cli, evolve8-judge-cli, evolve8-judge-store) and the `config` key/shape pins (evolve3-missions-cli, evolve4-cli, evolve7-population-cli, evolve8-judge-cli) now include `screening`.

## Tests written (not run; no DB env): server/test/evolve13-screen.test.ts
- migration: 2 statements, expand-only, c80 lint clean; CHECK accepts screen and refuses an unknown purpose; down removes screen runs with results, keeps 0071's six, up/down re-runnable.
- purpose: list order and FULL_SET_PURPOSES; bench-start screen 4 times in a day ok while manual still caps at the third; benchUsage ignores done/error/stopped screen runs (store and CLI); currentBenchBase (null with only screen, skips a newer screen run, still takes repeat); activateStrategy `busy` while a screen run runs, `ok` after it ends.
- bench-task-counts: done+stopped counted, error/running not, other base/purpose/holdout not counted for tasks, seconds include the error run; empty answer; strict-input refusals (bad base, unknown key, bad/missing purpose, bad JSON, no stdin) exit 2 and echo no task id; config has screening: true.
- All task ids are synthetic (S-1 ...).

## Type-check
- worktree had no node_modules; I symlinked server/node_modules and web/node_modules to /home/luca/AXION's (untracked and ignored; leave or remove).
- `web`: tsc clean.
- `server`: tsc clean except 2 errors in test/evolve2-runner-bodies.test.ts (`benchTaskCounts` missing in the MissionCli stub, `benchReserve` missing in RunnerEffects stub). They come from the runner implementers' in-flight interface additions (evolve/runner/effects.ts), not from this task; that test's stubs need the new members from whoever owns the runner task.

## Self-review / concerns
- `bench-task-counts.seconds` includes holdout screen runs by design (spec: any state of that base+purpose); the per-task counts are train only. Screening is train only, so it should not matter.
- The runner side must treat a missing `screening` key as "no screening" (old image fails closed).
- The page check 2b relies on RunsList showing the first 5 stubbed runs by startedAt desc; both stubs have equal timestamps, 2 runs, so both render.
