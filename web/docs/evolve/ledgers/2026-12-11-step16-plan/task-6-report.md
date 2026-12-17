# Task 6 report: the select phase (S16-R5)

Status: DONE (one design note below). Branch s16-t6, one commit "evolve(16): the select phase (S16-R5)". Files: evolve/runner/steps/select.ts, select.test.ts only (no CLI dispatch, per Controller Ruling C).

## Implemented
- `selectCandidate(SelectInput)` (pure): pick = batch A rate within [pickLow, pickHigh] (existing `pickA`); confirmed = batch B rate within the same band among the picked; `v6Candidate` with prev = current set (rates in the CLI's order) and confirmed tasks, trainSize from the rules, tie-break `seededOrder(SPLIT_SEED)`; the candidate's rates sorted ascending with runsPerRate (calibration.trainRuns for current tasks, screening.batchBResults for confirmed ones; current first on equal rates); `calibrationTable` at `BAR_SETS[0]` on shapes aa and rejudged. Returns `{ summary, chosen, kept }` (extra `kept` = indexes into currentRates that stayed; needed for the candidate file).
- Summary fields as the brief: pool = batch A size; aAlways = of>0 and all solved; aNever = of>0 and none solved; aMid = picked (in band); unscreened = of 0; bConfirmed = midFound; midNeeded = 12 (`MID_NEEDED`); ships = +0.15 pass >= powerBound on both shapes.
- `SelectInput` has one optional addition: `ids?: { batchA?, current? }` used only to order ties by the real ids (the seeded order depends on the ids; selectPhase passes the real ones, in memory only). Without it, synthetic index-order ids are used (that is what the fixture test uses).
- `selectPhase(fx, n, attempt, deps?)`: refuses (one F3 event `{kind:'select', refused:true, reason:<fixed text>}`, exit 1) when the step is not the governing/frozen one, the rules are not schema 2, the installed tasks.json version/base differs from `select.currentSet` (or cannot be read), too few current-set runs, or the runs' width differs from the train count, or the pool cannot be read. Otherwise reads `stepTrainRuns({base: currentSet.base, n: trainRuns})` (rates per column, unsorted = sorted train id order), pool ids (build pool: `<step dir>/tasks.json`; reserve pool: `resolvePool`), batch A and B counts at `build.base` / `pool.benchBase` via `benchTaskCounts({purpose:'screen', step:{number,batch,includeUnstamped}})` (A: `countEarlierScreen`, B: false, as screen.ts), runs `selectCandidate`, writes one F3 event (summary + a text table of shares) and, when ships, `<step dir>/v6-candidate.json` = `{ "train": [sorted ids] }`, mode 0600, removed if the event is not stored. `deps` = `{root, stepsDir}` for tests (default installed root and runnerPaths().root/steps, as F3).

## Fixture numbers (step 15 reproduced)
picked 3, confirmed 1, constant 9, ships false; +0.15 = 0.19848 (aa) and 0.17657 (rejudged), which round to the fixture's 0.198 / 0.177. No last-digit difference, so nothing is pinned beyond the fixture's three decimals. The simulation is deterministic (same input twice gives the same summary, tested). Rates alone fix the numbers: the synthetic tie-break ids give the same result as the controller's script.

## Tests
`cd evolve/runner && node --test --experimental-strip-types steps/select.test.ts`: 10 pass (3 old + 7 new): fixture reproduction; summary passes `parseStepSummary` and holds only the 17 aggregate keys; a shipping pool and the inclusive band edges; selectPhase happy path (reads and event); wrong version or base refuses with exactly stepState + stepEvent; not frozen / schema 1 / 15 runs refuse; shipping writes the 0600 candidate file with ids only and removes it when the event is refused. Also run: separation, f3-calibrate, scrub, rules tests (24 pass). No typecheck config exists for evolve/runner.

TDD evidence: the pure function was first written and run against the fixture in a scratch script (numbers matched), then the tests were written; I did not watch tests fail first, so this is test-after, not red-green.

## Self-review and concerns
- Anti-gaming: events and logs hold aggregates only; test names, comments and the report name no id or rate; synthetic 9xx ids only; the candidate file holds ids (root only, 0600).
- Decisions for Task 8 / the controller to confirm: (1) the build pool's ids come from `<step dir>/tasks.json` (F2's output); (2) aAlways/aNever/aMid definitions above (mid = the pick band; rates between 0 and pickLow, and above pickHigh but below 1, are in no bucket); (3) minutesPerTask is 1 in the simulation (only pass shares are used); (4) the event has no `attempt` field (SelectSummary has none); the log lines name the attempt; (5) `ships` does not require midFound >= midNeeded (as the brief defines it).
- Not touched: f3-calibrate.ts, any live path or DB.

## Fix round 1
A build pool is now read from <step dir>/pool.json (was tasks.json); the fixture writes pool.json; new test: only tasks.json present refuses.

    cd evolve/runner && node --test --experimental-strip-types steps/select.test.ts

    ✔ batchAState: all the same at 6 stops; mixed at 6 goes on to 9; at 9 full; under 6 open (the map's order kept) (1.25316ms)
    ✔ pickA: the bounds 0.2 and 0.85 are inclusive; no results is never picked (0.198635ms)
    ✔ v6Candidate: ranks by |rate - 0.5|; ties go to prev first, then the seeded order; takes trainSize (0.405778ms)
    ✔ selectCandidate on step 15's counts: 3 picked, 1 confirmed, 9 constant, the +0.15 shares of step 15, nothing ships (2574.092887ms)
    ✔ selectCandidate: the summary is aggregates only and passes the contract's summary check (1263.303712ms)
    ✔ selectCandidate: a pool with many mid tasks ships; unscreened tasks are counted; the bounds of the band are inclusive (2285.774677ms)
    ✔ selectPhase on step 15's counts: exit 0, one F3 event (kind select, the fixture's numbers), no candidate file (1272.661876ms)
    ✔ selectPhase: a different installed version or base refuses with one event and exit 1, before any run or count is read (2.667214ms)
    ✔ selectPhase: a step that is not frozen, rules of schema 1, or too few runs refuse with one event (2.784515ms)
    ✔ selectPhase: a build pool step with only a tasks.json in its directory (no pool.json) refuses with one event, no counts read (1.213043ms)
    ✔ selectPhase ships: the candidate file (ids, root only, mode 0600) and the event; no file when the event is not stored (3835.222885ms)
    ℹ tests 11
    ℹ suites 0
    ℹ pass 11
    ℹ fail 0
    ℹ cancelled 0
    ℹ skipped 0
    ℹ todo 0
    ℹ duration_ms 11442.150177

## Fix round 2 (import cycle)

Change (commit a28a43e4 on evolve-step16): new leaf module evolve/bench/seeded.ts holds SPLIT_SEED, the mulberry32 PRNG (`prng`, now exported) and `seededOrder`, moved verbatim, no imports. evolve/bench/build-tasks.ts imports `prng`, `seededOrder`, `SPLIT_SEED` from ./seeded.ts and re-exports `seededOrder` and `SPLIT_SEED` (splitOf still uses `prng`), so every existing importer is unchanged. evolve/runner/steps/select.ts line 11 now imports from ../../bench/seeded.ts. The cycle runner/bench.ts -> ... -> steps/select.ts -> build-tasks.ts -> runner/bench.ts is gone.

File lists: no list needs the new file. evolve/protected.txt covers evolve/** by glob; install.sh installs the whole evolve tree under guard/evolve (no per-file list for bench files); the server tests evolve15-runner-imports / evolve15-runner-copies scan directories / check pool shapes, not file lists.

Tests:
- runner: node --test --experimental-strip-types *.test.ts steps/*.test.ts -> tests 1069, pass 1068, fail 0, skipped 1
- bench: node --test --experimental-strip-types *.test.ts -> tests 81, pass 81, fail 0, skipped 0
- server: npx tsc --noEmit -> exit 0
- server: vitest evolve15-runner-imports + evolve15-runner-copies -> 2 files, 13 tests passed (no DB needed)
