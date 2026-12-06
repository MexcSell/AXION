# Task 2 report: runner bench takes the reserve for `screen`, version 4 parses

Status: DONE. Commit e4853996 "evolve(13): S13-R2 the bench takes the reserve for screen runs (drop union), version 4 parses" (by path: bench.ts, bench.test.ts, effects.ts, effects.test.ts, loop.ts, loop.test.ts, selfimprove.test.ts).

## Implemented
- bench.ts: `screen` appended last to BENCH_PURPOSES and in SELF_IMPROVE_PURPOSES (not FULL_PURPOSES); `BenchTaskSet.version?: 2|3|4`; parseTaskSet accepts 4 (`version is not 1, 2, 3 or 4`); exported `RESERVE_UNUSABLE`; `BenchEffects.benchReserve()` (RunnerEffects extends BenchEffects, next to benchTasks); `BenchRunOptions.source?: 'reserve'`; benchRun checks: screen w/o reserve, reserve w/ other purpose, screen w/o tasks (fixed texts, before any read/start); reserve parsed (null/torn/malformed -> RESERVE_UNUSABLE, no run row); set = reserve (start reason `N tasks on <reserve base 12>`, benchStart/benchPrepare base = reserve base); drop = sorted union of both sets' benchDropList; S8-R15 subset check widened to repeat|rejudge|screen (text now "...repeat, rejudge or screen"); no manual-cap read (only for manual).
- loop.ts: `missions.benchTaskCounts(q)` type, `CliConfig.screening?: boolean`.
- effects.ts: option `reserveFile` (default ../bench/reserve.json), `benchReserve` via readOldTaskSet (null on ENOENT, torn throws), strict `benchTaskCounts` wrapper (stdin {benchBase, purpose}; validates task id by TASK_ID_RE, non-negative integers, solved <= of, seconds; error text lists only top-level keys, never ids), config passes `screening: true` only when exactly true.
- Fakes: benchReserve added to bench.test.ts fakeBench, loop.test.ts, selfimprove.test.ts.

## TDD
RED (before implementation): `node --test --experimental-strip-types bench.test.ts effects.test.ts` -> bench.test.ts failed to load (RESERVE_UNUSABLE missing); effects: "benchTaskCounts is not a function", screening undefined.
GREEN: `cd evolve/runner && node --test --experimental-strip-types *.test.ts` -> tests 811, pass 811, fail 0.
One existing test (S12-R5 parseTaskSet) asserted version 4 is refused; changed it to version 5 (intended behaviour change).

## Notes / concerns
- No runner tsconfig (per ruling), so no type check; the full suite is the check.
- calibrate.ts/tests and server/shared/web untouched; unrelated modified files in the tree are other implementers' and were not committed.
- Tests use synthetic ids only (t101, t102, t999).

## Fix round 1
- server/test/evolve2-runner-bodies.test.ts: added stubs `benchReserve` (null) and `missions.benchTaskCounts` (`{tasks: [], seconds: 0}`). `cd server && npx tsc --noEmit -p .` -> no output, exit 0.
- effects.ts `benchTaskCounts`: a repeated taskId throws the fixed text `evolve-missions bench-task-counts: a task id is repeated` (Set check, no id). One effects.test.ts case added (asserts the text and that it lacks the id).
- `node --test --experimental-strip-types effects.test.ts`: 75/75. Full runner suite: 811 tests, 811 pass, 0 fail. Server vitest not run.
- Note: evolve2-runner-bodies.test.ts line ~92 pins the `config` output's exact key list (no `screening`); once the server's config emits `screening: true` that assertion needs the key added (server task, not changed here).

## Fix round 2
server/test/evolve2-runner-bodies.test.ts: the pinned `config` key list now includes 'screening' (between 'revertRequests' and 'sequential'); comment extended with "step 13: screening". Nothing else changed. `cd server && npx tsc --noEmit -p .` clean (exit 0). Vitest not run (the controller runs it).
