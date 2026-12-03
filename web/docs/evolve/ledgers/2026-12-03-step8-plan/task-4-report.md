# Task 4 report: runner plumbing (purposes, task subset, CLI wrappers)

Status: DONE

## Implemented
- bench.ts: BenchPurpose adds repeat, rejudge; SELF_IMPROVE_PURPOSES = cycle, aa, seed, repeat, rejudge; BenchRunOptions.tasks (S8-R15).
  Validated in benchRun after the task set is read and before the manual cap, config read and bench-start: any other purpose or split,
  an empty subset, or an id not in the train split is an `error` with a text that names no id; no run row, no history line. A valid subset
  makes `tasks` the subset (set order), so `total`, the start line's count and bench-end follow its size; per-task lines are the bench's own.
- loop.ts: CliConfig.sequential?; HistoryEntry runs?, mean?, repeatRuns?.
- oneoff.ts: PopulationMember (+runs, meanSolved, rejudgedAt, rejudgeReason), PopulationSetBody (+runs, meanSolved), RejudgeBody,
  PopulationCli.benchUsage (+rejudgeSeconds), PopulationCli.strategyRejudge; the pool-join member literal gets the new fields (null / body values).
- selfimprove.ts: StrategyBench (+runs, meanSolved, againstMean), AggScore (+runs, mean).
- effects.ts: config passes `sequential: true` only on `=== true`; benchUsage requires rejudgeSeconds (int >= 0); populationSet / strategyDecide
  send runs, meanSolved, againstMean field by field only when given (0 is sent); strategyRejudge (benchWrite, bench field by field; exit 1
  refusals -> { ok: false, refusal }); populationMembersOf reads the four fields (absent or null -> null; a malformed present value drops the row).
- server/test/evolve2-runner-bodies.test.ts: config keys include 'sequential'; its MissionCli benchUsage returns rejudgeSeconds; strategyRejudge added.

## Tests
- bench.test.ts: 3 new tests (subset run, subset refusals incl. no id in text and no bench-start/engineer/history, repeat+rejudge stop like cycle).
- effects.test.ts: 5 new tests (config sequential, bench-usage needs rejudgeSeconds, strategy-rejudge, runs/means only when given, population-list new fields);
  the step 7 (Task 4a) test's bench-usage stub and expectation carry rejudgeSeconds.
- RED: new tests run against HEAD sources (git archive copy in scratchpad): 9 step 8 tests failed (all 8 new + the edited step 7 test), as expected
  (unknown purposes accepted/ignored, no rejudgeSeconds, no strategyRejudge, fields dropped).
- GREEN: `node --test evolve/runner/*.test.ts`: 672/672. `npx tsc --noEmit -p .` in server/: clean (no output).
  `vitest run --maxWorkers=4 test/evolve2-runner-bodies.test.ts`: 25/25.

## Notes
- The two population.ts:408-409 tsc errors cleared by the BenchPurpose widening alone; population.ts untouched (casts left in place, not needed to remove).
- Not run: web tsc (no web files touched). No Task 3 shape contradicted the brief (config sequential, bench-usage rejudgeSeconds, strategy-rejudge
  body/refusals, runs 1..3 on decide, 1..1000 on population-set all match the CLI header and schemas).
- Cosmetic: populationMembersOf accepts a meanSolved above 1 (it is a count mean, 0..100000 on the server), unlike fitness/novelty.

## Fix round 1 (review: effects.ts local BENCH_PURPOSES not widened)
- Change: the purposes list is now one source: bench.ts exports `BENCH_PURPOSES = [...] as const` (adds repeat, rejudge) and
  `BenchPurpose` is derived from it; effects.ts drops its hand-kept copy and imports it, so `benchRunOf` (and `bench-results`) accept repeat and rejudge runs.
- Test: bench.test.ts, in the existing benchRunOf test beside aa/seed: `benchRunOf({ ...row, purpose: 'repeat' | 'rejudge' })` reads the purpose; an unknown purpose still throws.
- Commands/output: `node --test evolve/runner/bench.test.ts evolve/runner/effects.test.ts`: pass 92, fail 0.
  `node --test evolve/runner/*.test.ts`: 672 pass, 0 fail (no Task 5 file failing). `npx tsc --noEmit -p .` in server/: clean.
