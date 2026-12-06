# Go-live 2 fix round 1: re-review (923f9904 over 98ad1990)

Read-only. Runner tests selfimprove/population/calibrate: 220/220 pass. Temporary mutation (population.ts:484 `if (o.started) return null;` removed) was reverted with `git checkout`; `git status` clean.
No task id, task text, check name, per-task result or rate is named here.

## Verdicts
- I1: ADDRESSED. With the `started` early return removed, 4 tests fail: the F1 "never cut the started member" test (selfimprove.test.ts ~3104), the unit case (population.test.ts:571-576), "re-judge cap and reserve", and the other F1 test. Arithmetic: before = (320-80-15)*60 = 225 min; 225+80 <= 320 lets the member start; after two 8-minute stopped runs 241+80 > 320, so only `started` keeps it. The test also asserts `rejudgeBudget(started:false)` returns 'cap' there. The unit case is week 300 / rejudge 241 with started true (null) and started false ('cap'). The week-edge cases now use RJ_WEEK_EDGE = 160 min (derived from POPULATION and EVOLVE_BENCH_WEEKLY); assertions were updated to what the tick now does (cycle runs, outcome refused) with a second case at CYCLE_WEEK_EDGE for `budget`.
- M1: ADDRESSED. rejudge.ts:303-305 comment now correct (80 > 70, 160..170 held back, cycle starts same tick); new tick test at 165 min asserts between-edges, no re-judge member, cycle runs, no `budget` line.
- M3: ADDRESSED. calibrate.ts CLI prints tables via `chosenBarsOnDisk` at set (a) for B12's file and one note line built from barText; I ran it: install bars (b), note line, tables at (a), `chooseBars: set a` now agrees.
- M4: ADDRESSED. calibrate.ts `chosenBars` keyed on `B12_BASE`; any other previous base throws "record the bar set the previous file was chosen under"; unit test covers every branch; test helper and CLI share it.
- M5: ADDRESSED. rejudge.ts:8-10 names POPULATION.rejudgeReserveMin / rejudgeCapMin (no "45" left); selfimprove.test.ts section header updated ("60 minutes per base" gone); the "a sixth under" comment now reads "a third under". STATE.md left for step close (as in the brief).
- M7: ADDRESSED. selfimprove.test.ts ~2371: parses real tasks.json, loadOldSets with a fake reading real tasks-v<k>.json and reserve.json; asserts ok, asked versions, loaded versions, reserve present; messages counts/booleans only, parse error hidden.

## New breakage check
- calibrate.ts new exports (`barSetIndex`, `B12_BASE`, `chosenBars`, `chosenBarsOnDisk`) are pure/disk-read, imported only by the test and the CLI, no runtime caller. CLI runs, exits normally.
- Bars in CLI/test text: all via barText; none typed. Only added id-shaped text is a pre-existing fixture id in a comment edit (fixture, not a bench id disclosure; M8 stands).
- No new Critical or Important findings.
- Minor, no action: the CLI's note line types "B12" (reachable only for B12 by construction of `chosenBars`).

Ready for go-live 2: Yes
