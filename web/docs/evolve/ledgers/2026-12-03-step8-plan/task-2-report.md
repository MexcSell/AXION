# Task 2 report: pure population logic on the mean

Implemented in `evolve/runner/population.ts` (re-exports of SEQUENTIAL/sequentialStep/SeqStep from calibrate.ts; POPULATION gains cycleReserveMin 70, rejudgeReserveMin 45, rejudgeCapMin 60; FULL_PURPOSES, SUBSET_PURPOSES, meanOf, MeanScore, meanScore, repeatSubsetOf, sequentialDecision, finalCheck, poolAggregates, oneDecimal, rejudgeQueue, cycleBudget, rejudgeBudget). promoteCheck/budgetCheck unchanged.

Controller ruling applied: rejudgeQueue fixture uses v7 firstSolved 8, expected [{7, 2.5}, {1, 1.5}, ...]. Fixture also has extra members (v8 active, v9 null score, v10 two full runs, v11 with a rejudge run, v12 tie with v1) to cover each rule.

TDD: RED = `node --test evolve/runner/population.test.ts` failed to load (imports missing, expected). GREEN = same command 47/47 after implementation (one test typo of mine fixed: the "min" in the 1.5x reason).
Full: `node --test evolve/runner/*.test.ts` -> tests 664, pass 664, fail 0, no warnings.

Interpretation notes: "oldest full run" means oldest used full run overall (a later manual run is a counted in fullRuns but not in the mean); with >= 2 aa runs, subset runs must start after the older of the two used aa runs. Sorting by startedAt then id. A full run must name exactly trainIds (no duplicates, no extras). Comparisons in seconds for the budgets (no float edge).
Files: evolve/runner/population.ts, evolve/runner/population.test.ts.
