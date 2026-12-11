# Task 3 re-review 2 (fix round 2, "scrubber union ignores `qualifying`"), commit eed254e1

Verdict: clean. The finding is fixed. No new Critical or Important.

Scope: evolve/runner/steps/scrub.ts `leniently` and its new test. I ran `node --test --experimental-strip-types steps/scrub.test.ts`: 8/8 pass.

## Finding: fixed
- The real writer is evolve/bench/build-tasks.ts:964. It writes `{version: 3, benchBase, dropTests, qualifying: counts.qualifying}`.
- `qualifying` is `Omit<BenchTask,'split'>[]` (build-tasks.ts:559). Every field the scrubber reads (id, missions, judgeTests, hiddenTests, checkNames) is present on those tasks. `split` is not needed.
- `leniently` now concatenates every present list among `tasks`, `qualified` and `qualifying`, via `flatMap` over an `Array.isArray` check per key.
  - A top-level array is still taken as the list.
  - `dropTests` and `skipped` are still read from the object.
  - `forbiddenOf` then yields the ids, missions, check names and paths from the union.
- Where the file is found: `jsonFiles` covers `<stepsDir>/<n>/*.json` and one subdirectory level, so a `--qualified-out` scratch file placed there is read.
- The shape contract is unchanged: a non-JSON file still stops the scrubber with the fixed text.

## Lines the fix touches
- The `flatMap` filters non-arrays, so a malformed key cannot throw. `raw.filter(isRec)` and the id-type filter still apply to each element.
- The same task appearing in two lists is harmless, because the union de-duplicates.
- Reserve and `reselect` outputs are plain task sets (`tasks`), which were already handled.
- The header comment was updated and now matches the code.

## Test
The new test writes a file in the exact `--qualified-out` shape, with a synthetic 9xx id, mission and check name. It asserts the id, mission and quoted check name are all scrubbed. A second file holds `tasks`, `qualifying` and `qualified` at once, and all three ids and missions are scrubbed. Both cases fail on the old code, because the first list found won and `qualifying` was never read.

## Out of scope
None.
