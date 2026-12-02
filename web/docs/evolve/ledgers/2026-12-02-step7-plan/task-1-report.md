# Task 1 report: evolve/runner/population.ts (pure population logic)

Commit: see `git log -1` on evolve-step7, "evolve(7): population.ts, the pure population logic". Files: evolve/runner/population.ts, evolve/runner/population.test.ts (only these).

## Implemented
Everything in the brief's Interfaces list: POPULATION (every value pinned by a test), TaskOutcome/outcomeOf (bench.ts failedSteps 'judge' and 'gates' map; 'build', null, others -> other), wordSet (S7-R15, verbatim regex), textDistance, Member, distance, novelty, drawParent (sha256 first 6 bytes / 2^48, score squared, uniform when all 0, active floor 0.10, picks by cumulative weight in ascending version order), neighbours, nearDuplicate, racedOut (S7-R16), paired, promoteCheck (mirrors decide: totals, margin, holdout, 1.5x minutes; counts only in reason), admit, evictee, nextMargin, mergeAA, flips, quotaCourtesy, budgetCheck, membersOf.

## TDD evidence
RED: `node --test evolve/runner/population.test.ts` -> ERR_MODULE_NOT_FOUND (population.ts missing), 1 test file failed.
GREEN: same command -> tests 32, pass 32, fail 0. Full runner suite `node --test evolve/runner/*.test.ts` -> tests 584, pass 584, fail 0.

## Self-review
Read the diff against the brief; every named test exists (plus outcomeOf and extra edge cases). Output is clean. Cleaned abandoned comments in the distance/novelty tests.

## Judgment calls / concerns (please check)
1. Tie order in evictee: the brief's "ties break by fewer engineer seconds, then lower version" is read as a ranking (fewer seconds and lower version rank better), so the evictee on equal `f+0.5n` is the one with MORE engineer seconds, then the HIGHER version. evictee's pool type therefore takes an optional `engineerSeconds?: number | null` (not in the brief's signature; unknown = last). neighbours uses the literal order (fewer seconds, then lower version first).
2. budgetCheck uses strict "over" (> 240 / > 150 min); exactly at the cap is allowed. One-off mode checks only the one-off cap (outside the weekly minutes, S7-R17); normal mode only the weekly cap.
3. quotaCourtesy: HistoryEntry has no `error` field and no 'quota' event in its union, so both are read through a loose cast. Returns the newest matching line's reason (event 'quota' without a reason -> 'the usage limit was reached'). Lines exactly 24 h old or older do not count.
4. nearDuplicate uses `d < 0.15 - 1e-12` so exactly 15% apart is not refused despite float error. admit compares tasks-behind with a 1e-9 tolerance. Empty pool median = 0.
5. wordSet keeps hyphens per the regex, so a bare "-" bullet counts as a word (verbatim S7-R15 regex; calibration numbers presumably include this).
6. racedOut is false whenever the bar (min(ceil(N/2), activeSolved-2)) is <= 0.
7. BenchPurpose in bench.ts is still 'cycle' | 'manual'; not touched here (another task widens it).

## Fix (controller ruling on concern 4)
wordSet now drops tokens made only of hyphens (a "-" bullet); hyphenated words such as "fail-before" stay. Added test `wordSet: a bare hyphen bullet is not a word` (verified it covers "-", "--" and a real hyphenated word). population.test.ts 33/33 pass; runner suite 585/585 pass. Concern 4 is closed.
