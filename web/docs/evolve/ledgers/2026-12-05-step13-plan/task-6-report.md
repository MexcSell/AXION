# Task 6 report: reserve transform and v4 selection

Commit: 35470785 evolve(13): S13-R1/R3 the reserve transform and the v4 selection script (fixed before screening)

## Implemented
- evolve/bench/build-tasks.ts: `seededOrder` exported (only `export` added; output pinned in a test).
- evolve/bench/reserve.ts: `reserveOf` (requires version 3, equal benchBase, dropTests equal as sets; qualifying minus current ids, file order, split train, version 3, skipped [], result benchBase = o.benchBase, parseTaskSet-checked) and CLI (`reserve: <n> tasks`).
- evolve/bench/reselect.ts: `selectV4` and CLI (`v4: <t> train (<k> observed varying; v3 had <j>), <h> holdout`). Information compared exactly with integers, (s+1)(of-s+1)/(of+2)^2, so equal information is an exact tie (9/10 vs 1/10). Ties: position in seededOrder over the sorted candidate ids. skipped = v3 entries of no candidate mission, then one fixed-reason entry per unchosen candidate mission (deduped, in rank order, never a chosen mission). Holdout objects passed through unchanged.
- Errors: all fixed strings (ReserveError/SelectError); parseTaskSet's errors (which carry ids) are caught and replaced; CLI prints only fixed text for any other failure. Usage errors exit 2, failures exit 1.
- Tests (synthetic ids t101.., 15 new tests): reserve.test.ts, reselect.test.ts.

## TDD
- RED: `node --test --experimental-strip-types reserve.test.ts reselect.test.ts` -> fail 2 (modules not found).
- First GREEN run: 14 pass, 1 fail (my test assumed a skipped-entry order; fixed the test to the rank order, which is deterministic).
- GREEN: `cd evolve/bench && node --test --experimental-strip-types *.test.ts` -> tests 58, pass 58, fail 0.

## Other change in scope
build-tasks.test.ts:395 asserted that parseTaskSet rejects `version: 4`; since Task 2 accepts 4 it was failing (existing bench suite red). Changed to `version: 5` so the bench suite is green. Nothing else touched; no files outside evolve/bench/.

## Concerns
- selectV4 throws (fixed text) if there are fewer candidates than `train`, and on counts with solved > of or non-integers; the brief did not specify these.
- It also throws when a v3 holdout id equals a candidate id (repeated id across the whole set).
- `reserveOf` output benchBase is `o.benchBase` (R), not the qualified file's benchBase (B12), as in the design.
- reselect's `main` takes an optional `train` in its io arg for tests only; the CLI itself always uses 16.
- Commit was amended once (my first commit missed the test fix by one line); not pushed.

## Fix round 1 (holdout byte for byte)
Change: `selectV4` takes an optional `rawV3Tasks` (v3's `tasks` array as read from the file); the holdout entries of the result are those raw objects (checked to match v3.tasks by length and id, fixed error otherwise). The draft is still validated with `parseTaskSet`, but `tasks` of the returned set are the draft's, not the re-parsed ones. The CLI reads v3 raw, parses it, and passes the raw tasks. Train tasks stay parsed. `parseTaskSet` untouched.
Test: a CLI-path test with v3 tasks in build-tasks key order (`…, hiddenTests, checkNames, split`); it asserts parseTaskSet's output differs from the raw one (so it can fail) and that each written holdout task's JSON.stringify equals the input's.
RED (CLI without rawV3Tasks): the new test failed (fail 1 in reselect.test.ts). GREEN: `node --test --experimental-strip-types reselect.test.ts` -> 11 pass; `*.test.ts` -> tests 59, pass 59, fail 0.
