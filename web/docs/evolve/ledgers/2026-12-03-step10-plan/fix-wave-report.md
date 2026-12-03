# Step 10 final fix wave: report (base 582128e2)

Commits: f6591764 (F1, F2), 4eadeebc (F3, F4, F5), 0dbcca41 (F6). Runner suite: 742 tests, 742 pass, 0 fail (was 740; +2 new tests).
No web file touched (no tsc run needed). No subagents, nothing under /srv.

## F1 + F2 (evolve/runner/bench.ts, commit f6591764)
- bench.ts:484 quota pause reason is now `Claude 1's usage limit was reached (the engineer, a bench task)`.
- bench.ts:428 `stopped in task ${i + 1} of ${tasks.length}: ${a.why}`.
- bench.ts:429 `task ${i + 1} of ${tasks.length}: ${a.text}` for both the end line and the returned error text.
- bench.ts:432 the returned `bench-result ... refused` text now reads `bench-result for task i of n refused: ...` (it named `${t.id}`; it is a return value).
- Scan of every `t.id` in bench.ts: left are the by-design per-task history line (`task:`, non-holdout only), ids passed to the fakes/store (benchResult, benchRemove, refs, mission id), the parse errors of the task set, and four `fx.log(...)` runner-journal lines (426, 506, 513, 529). Those are not a reason/end/history/server/return text, so I left them; see concern 1.
- Test: bench.test.ts "S10-R8/F1/F2 (final review)": exact pause reason, `stopped in task 2 of n`, `stopped in task 1 of n: the runner is stopping`, `task 2 of n:` in both the error end line and the returned text, and a word-boundary scan of every `reason` of every history line of those runs for t1/t2. Red before the change, green after.

## F3 (evolve/runner/popcycle.ts youngLeaver, commit 4eadeebc)
- Candidate unchanged: lowest `f + λn` young non-active member (ties as evictee). It leaves only when `child.fitness >= member.fitness + 1/N - 1e-9` AND `childScore > memberScore`. Return gains `childFitness`, `memberFitness` (kept `childScore`, `memberScore`).
- Reason (popcycle.ts joinPool): `left the pool (replaced by v<child>: it solves at least one task more on average (fitness <c> vs <m>) and scores higher with novelty, S10-R1)`, redacted, slice(0,300), 2 decimals.
- Tests (selfimprove.test.ts "S10-R1 (final review M2): youngLeaver ..."): equal fitness + far more novel child -> null; a hair under one task with full novelty -> null; exactly 1/N fitter but lower f + λn (member novelty 1) -> null; exactly 1/N fitter and higher score -> that member; candidate is the lowest-score member (v7) not the one the child beats on fitness (v8) -> null, and v7 when the child is a task above it. Existing deepEqual updated for the two new fields; cycle-test reason regex updated.
- One setup change to an older test, not an assertion change: "step 7: a child 2 behind joins ... none may leave -> pool full" (S7-R18 branch g). Its young v1/v7 solved 1 of 6 and the child 2 of 6, which under the amended rule (exactly one task fitter, higher score) legitimately replaces one. To keep testing the S7-R18 "nobody may leave" case I gave v1 and v7 2 of 6 (`seeded: {...base.seeded, 1: T(1,2), 7: T(1,2)}`), with a comment. The expected wording is the F4 one.

## F4 (popcycle.ts joinPool, commit 4eadeebc)
- When the S10-R1 branch ran (5 other members, none stuck-old, child row present) and youngLeaver returned null: `pool full: 5 members and none may leave (the active, or under 3 days in the pool and not beaten by at least one task, S10-R1)`. Otherwise the old wording. A refused leave write keeps the old wording (the member was beaten; "not beaten" would be false).
- Tests: selfimprove.test.ts S7-R18 branch and the S10-R1 cycle test "under the margin" pin the new text; the F5 test pins the old text for the oldStuck case.

## F5 (selfimprove.test.ts, commit 4eadeebc)
- New test "the turnover's leave write refused ...": populationSet refuses every leave. Asserts outcome refused, only the refused write v7/inPool false was attempted (the child never written), log `v7 could not leave the pool (conflict)`, no left/joined population line, pool still 5 with v7 in and the child not a member, reason is "pool full" and not "not beaten". Second half: an old (5 day) member whose leave is refused -> old wording, no S10-R1 text.

## F6 (commit 0dbcca41)
- population.ts:408-415 run-2 and run-3 reasons now build every bar from SEQUENTIAL via barText (pass2, continue2, pass3); the output text is unchanged ("+2", "+1", "+1.33"), so the pinned population.test.ts texts are unchanged and still pass.
- cli.ts:383 judge line `+4/3` -> `${barText(SEQUENTIAL.pass3)}` = "+1.33 passes after run 3". Pinned texts updated: cli.test.ts:752 and :776.
- calibrate.ts:118 the `known` closure hoisted above the draw loop (it depends on cal and base only).
- Calibrate check: `node evolve/runner/calibrate.ts` captured before and after (both tables, aa and rejudged): `cmp` IDENTICAL (1219 bytes; saved in the session scratchpad cal-before.txt/cal-after.txt).

## Suite
`cd evolve/runner && node --test --experimental-strip-types *.test.ts`: tests 742, pass 742, fail 0.

## Concerns
1. Four `fx.log` journal lines in bench.ts (426, 506, 513, 529) still name a task id (`bench t12: secret gate hit ...`). They go to the runner log, not history/server/status, and the list called per-task lines by design, so I did not change them. If the runner log counts as a visible surface, they need the same "task i of n" treatment (runTask has no index today).
2. web/src/help/pages/evolve-loop.ts (evolve.population) still says "+4/3 or more passes" and "beats the weakest member under 3 days old by at least one task takes its place". The second sentence is roughly right under F3 (one task fitter, and a higher score); the "+4/3" is prose. Not touched (web out of scope for this wave).
3. The design doc was already amended (S10-R1) by the controller; I did not edit docs.
