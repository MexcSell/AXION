# Step 10 fix wave re-review (582128e2..0dbcca41)

## F1 - ADDRESSED
bench.ts:484 (diff hunk @@ -474) now `Claude 1's usage limit was reached (the engineer, a bench task)`. Pinned exactly and word-boundary scanned for t1/t2 in bench.test.ts "S10-R8/F1/F2 (final review)". No other consumer parses the old "bench <id>" text (grep of evolve/ and web/ finds none).

## F2 - ADDRESSED
bench.ts:428 `stopped in task ${i+1} of ${tasks.length}: ...`; :429 end line and returned error text both `task i of n: ...`; the `bench-result ... refused` return (:432) also moved to "for task i of n" (a sensible extra catch). The test covers the quota stop, the runner-stopping stop (task 1), the error end line and the returned text, and scans every history reason of those runs for ids. Grep of `${t.id}` in bench.ts: what is left is the task-set parse errors (the task file itself), `fx.log` journal lines (:426, :506, :513, :529, parked by controller decision), and :522 (the judge-commit message in the bench scratch tree, pre-existing, not a reason/return/history text; informational only, not a finding).

## F3 - ADDRESSED
popcycle.ts:263-278: the candidate is unchanged (lowest f + λn young non-active, ties as evictee); it leaves only if `child.fitness >= memberFitness + 1/N - 1e-9 && childScore > memberScore`. A null member fitness counts 0 and the child's fitness is `me.fitness ?? 0` (popcycle.ts:311), so both sides are consistent. Reason at popcycle.ts:315 matches the ruling text, 2 decimals, redacted, slice(0,300). Tests (selfimprove.test.ts, S10-R1 youngLeaver): equal fitness + far more novel child -> null; a hair under 1/N -> null; exactly 1/N fitter but lower f + λn -> null; exactly 1/N fitter and higher score -> member; plus the "candidate is v7, not the one v8 the child beats" case. Cycle-test regex updated. The S7-R18 setup change is accepted per controller decision; the expected text there is the F4 wording.

## F4 - ADDRESSED
popcycle.ts:300-312, 332: `notBeaten = y === null` is set only inside the S10-R1 branch (5 other members, no old stuck member, child row present); the "and not beaten by at least one task, S10-R1" suffix appears only then. The old wording stays when the branch did not run and after a refused leave write (y non-null, so notBeaten false). Pinned in the S7-R18 branch, the S10-R1 "under the margin" case, and the F5 test (old wording for the oldStuck case). Trivial edge: trainTotal 0 makes youngLeaver null and the text reads "not beaten"; it is unreachable in practice (a pool member implies a train set).

## F5 - ADDRESSED
selfimprove.test.ts new test "the turnover's leave write refused ...": populationSet refuses every `inPool:false`; asserts only the v7 leave was attempted (child never written), log `v7 could not leave the pool (conflict)`, no left/joined population line, pool still 5 with v7 in and the child absent, reason is "pool full" and not "not beaten". Second half covers the oldStuck old-wording path. The refused write sets neither `ok` nor `out.inPool`, matching the assertions.

## F6 - ADDRESSED
population.ts:408-415: pass2, continue2, pass3 all via `barText(SEQUENTIAL.*)` (barText gives "+2", "+1", "+1.33", calibrate.ts:12, so the output text is byte-identical and the population.test.ts pins stand). cli.ts:229 judge line now `${barText(SEQUENTIAL.pass3)} passes after run 3` -> "+1.33"; cli.test.ts pins at :752/:776 updated. calibrate.ts:148-149 `known` hoisted above the draw loop; it closes over only `base` and `cal.runs`, both loop-invariant, so draw order and the rand() sequence are unchanged. The report's before/after `cmp` IDENTICAL on the table is plausible by inspection (pure closure hoist); not re-run.

## New issues in the fix diff
- Critical: none.
- Important: none.
- Minor: the S10-R1 reason text "scores higher with novelty" (popcycle.ts:315) can read as if novelty were the cause when the child's novelty is actually lower and fitness carries the score; it is the controller-specified wording, so informational only. Docs not in scope: web/src/help/pages/evolve-loop.ts "+4/3" and "by at least one task" stay per controller decision; the S10-R1 sentence there remains roughly true under F3.

## Verdict
**Clean** - F1-F6 each addressed with test evidence, no new breakage in the diff.
