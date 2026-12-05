# Task 4 report (S12-R6: the one-off seeds the old pool's best, cap 180)

Commit: 557dd6d4 evolve(12): S12-R6 the one-off seeds the old pool's best (cap 180)

## Implemented
- evolve/runner/oneoff.ts: exported pure `seedTargets(list, active, oldPool)`; `todaysOrder` holds the old rule (ever active, then refused, newest first, never the active/candidates).
  seedTargets: non-active, in-pool old-pool members still listed (not candidates), by `meanSolved ?? trainSolved ?? -1` desc, ties newest, first 3; filled by today's order, no repeats, total <= 3. oldPool null -> today's rule.
  `oneOffStep`: `seedList()` (memoized per call, lazy) reads the old pool only when `set.version === 3`: `fx.benchTasksV2()` -> `parseTaskSet(raw).benchBase` -> `populationList({benchBase})`. Null/missing file, same base as the new one, torn file, unusable file, failed read -> today's rule, one fixed `quiet` log line ("the old base's pool is not available / could not be read; seeding by the usual rule"), no task id, no error text. Both the cap branch and the seeding loop use `seedList()`.
- evolve/runner/population.ts: `oneOffEngineerMin: 180`; comments in oneoff.ts updated (150 -> 180).
- Type note: the brief says `oldPool: Member[]`, but population.ts `Member` has no meanSolved/count; I used `PopulationMember` (oneoff.ts, the populationList row: inPool, meanSolved, trainSolved) and `CliStrategyRow` for StrategyRow.

## Tests (evolve/runner/selfimprove.test.ts; the one-off tests live there, no oneoff.test.ts exists)
Fake: plan `oldMembers` (array or 'throws'); `populationList(q)` answers by base.
New tests: old pool v1(active)/v14 7.5/v18 7.5/v17 7.0/v23 8.0 -> 23, 18, 14; count stands in for missing mean, left/unlisted/candidate not seeded; one old member -> it then 23, 18; only-active/empty old pool -> today's rule; read throws / tasks-v2 null / torn / unusable -> today's rule, one fixed log line, no t999/error text; v2 set (no version, or version 2) never reads old pool; cap branch uses same targets (181 min: v17 joins, unlisted-by-old-pool v23 does not); cap 180 (170 continues with an A/A run, 181 ends, reason says 180, POPULATION.oneOffEngineerMin === 180).
Existing tests moved to the new cap: 151*60 -> 181*60, 160*60 -> 190*60 and the "150" text in selfimprove.test.ts; population.test.ts constants/budgetCheck test (179/180/180+1s, /180/).
RED: before implementation 7 tests failed (new seeding tests, cap 150 !== 180, the moved cap test). GREEN: `node --test --experimental-strip-types *.test.ts` in evolve/runner: 795 tests, 795 pass, 0 fail.

## Concerns / notes
- server/src/cli/evolve-missions.ts, server/src/evolve-loop/store.ts and server/test/evolve7-population-store.test.ts mention oneOffSeconds; I did not check them for a hard-coded 150 (outside my files; the cap lives in runner population.ts). Web help text/page mentions of "150 minutes" (if any) are out of my scope.
- A failed read on one call and a good read on a later call can change the target set mid-seeding (at most extra seeding, bounded by the cap).

## Fix round 1 (review: the target list can differ between ticks)
Change (evolve/runner/oneoff.ts): `SEED_MAX = 3` constant (also used by seedTargets); `seedsFull()` = the new base's pool already holds 3 in-pool non-active members. Both the cap branch and the seeding loop skip a target already in the pool (as before) and `break` when `seedsFull()` for one not yet in it. Stateless, so a list that differs between ticks cannot seed more than 3.
Test (selfimprove.test.ts): fake option `oldMembers: 'throws-after-first'`; new test: read ok on call 1 then failing, and the reverse (fails on call 1, ok later) -> exactly 3 non-active pool members and 3 distinct seeded versions over 8 calls. Mutation check: with the guard disabled (>= 99) the new test fails; restored.
Command: `cd evolve/runner && node --test --experimental-strip-types *.test.ts` -> tests 796, pass 796, fail 0 (selfimprove.test.ts alone: 126 pass).
