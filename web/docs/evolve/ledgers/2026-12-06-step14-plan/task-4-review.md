# Task 4 review: selectNext (S14-R4), commits 9d562946 + 65d1ade1

Scope: `evolve/bench/reselect.ts`, `evolve/bench/reselect.test.ts`. Read: brief, global constraints, S14-R1/R2/R4, S13-R3,
report, ledger ruling (last "T4 implementer" line), the diff, the current file.

## Spec compliance: ✅

Checked one by one against the brief and S14-R4:

| Requirement | Where | Status |
|---|---|---|
| Signature and result fields as in the brief | reselect.ts:109-113, 185-188 | ✅ (plus exported `NextOptions`/`NextResult`) |
| Train candidates: prev train rebuilt (qualified content, prev id + split, counts by id) + reserve | :133-143 | ✅ |
| A prev train task that did not requalify is never a candidate | :143 | ✅ |
| Order: varying first by p̃(1−p̃), p̃=(s+1)/(n+2), exact rational; ties by `seededOrder` of sorted candidate ids | `rankByInformation` :40-57 | ✅ |
| 14/14 prev task replaced by 1/3 reserve task | test | ✅ |
| Holdout = prev holdout rebuilt, in prev order; shortfall filled from unchosen reserve in seeded order | :144, 165-170 | ✅ (`seededOrder` sorts internally, so the fill does not depend on file order) |
| Fill skips train missions of prev (incl. non-requalified), every set in `old`, the new train | :164 | ✅ |
| Too few fillable → fixed text | :168 | ✅ |
| No counts → fixed text, no id; duplicate id across prev and reserve → throws | :44, :146-150 | ✅ (broader than asked: every prev id, either split) |
| `skipped`: prev entries of no candidate + one `left out: less informative` per mission of each unchosen candidate; chosen and filled missions never listed | :171-180 | ✅ |
| Version `prev.version + 1`, `benchBase` = o.benchBase, `dropTests` = the qualified file's, `parseTaskSet` on the output | :181-184 | ✅ in code (the test does not pin dropTests, see m1) |
| observedVarying, prevObservedVarying, replaced, prevDropped, holdoutFilled exact on a fixture | test "results are exact" | ✅ |
| CLI `--next …` prints counts only, fixed error texts, usage exit 2 | :191-234 | ✅ |
| selectV4 unchanged | refactor :59-91 | ✅ The tie keys were `[...seen].filter(info.has).sort()` and are now `[...info.keys()].sort()`. Both are the same id set, sorted, so the order is identical. Error texts and order are the same. The 11 step 13 tests are unmodified (the diff only adds lines) and pass. |

Controller rulings in the ledger (fill order, fill placement, prev train task without counts throws, non-requalified missions
not in `skipped`, extra guards, gap 3 unguarded) are respected and not re-raised.

Tests: `reselect.test.ts` 23/23 pass. I did not rerun the whole bench suite. The build-tasks.test.ts:395 failure belongs to
another task.

### Mutation check (temporary edits to reselect.ts only; restored, sha256 identical before and after, `git status` clean)

31 mutations, 28 killed. Among the killed: fill in file order, fill with another seed, each of the three fill exclusions
removed, the old-set exclusion widened to holdout, prev train exclusion narrowed to requalified-only, version fixed at 5,
replaced/prevDropped/prevObservedVarying/holdoutFilled each narrowed, fills placed before kept holdout, prev content instead
of rebuilt (train and holdout), dropped prev tasks as candidates, mission-set check off, `skipped` variants, duplicate check
narrowed or removed, reserve-version and drop-list checks off, too-few throw off, tie order unsorted, CLI holdout ignored,
prev no-counts skipped.

Survived (3): `dropTests: o.prev.dropTests` (m1); the keep filter's `!takenMissions` removed (m4, equivalent under the
build invariant); the `need < 0` guard removed (m4).

## Findings

### Critical

None.

### Important

None.

### Minor

- **m1: the output's `dropTests` source is not tested** (reselect.ts:183; reselect.test.ts fixtures).
  - Every fixture uses the same `DROP` for prev, reserve and qualified. Changing the code to `dropTests: o.prev.dropTests`
    passes all 23 tests.
  - The brief and S14-R4 both say "dropTests = the build's".
  - Failure scenario: a later edit takes v4's list. If T14's build dropped a different test, v5 ships with v4's drop list and
    every v5 run's bench is wrong, with no test failing.
  - Fix: one fixture where `prev.dropTests` differs from the qualified/reserve list, asserting `set.dropTests` equals the
    qualified one.
- **m2: a fixture id coincides with a real task id** (reselect.test.ts, Task 4 block).
  - Ids follow `t<mission numbers>` (build-tasks.ts:663), so 3-digit fixture numbers inside the real mission range can equal
    real ids.
  - A count-only check over `evolve/bench/{tasks,reserve}*.json` (contents not printed): 1 of the fixture numbers Task 4
    introduced equals a real task id. 1 more comes from step 13's existing fixtures.
  - The content is synthetic, so no task text, rate or check name leaks. It still breaks the letter of the binding rule
    "Tests use synthetic fixtures, never the real task files' ids".
  - Fix: renumber the fixtures out of the real mission range (for example 5+ digit numbers). This can include step 13's too.
- **m3: mission uniqueness is enforced only for fills, not for the whole output** (reselect.ts:164-170).
  - Kept holdout tasks are never checked against the new train's missions, and chosen train tasks are never checked against
    each other. `parseTaskSet` does not check uniqueness across tasks (bench.ts:141-176).
  - This is correct only under the same-build invariant (one build puts a mission in at most one task, and reserve v2 comes
    from the same qualified file). The only pairing check between reserve and qualified is the drop list (:125).
  - Failure scenario: someone passes a reserve from another build with the same drop list. A rebuilt v4 holdout task and a
    chosen reserve train task share a mission, so a train mission sits in holdout and S14-R4's "never in holdout" is broken
    silently.
  - Fix: a cheap fixed-text throw if any mission occurs in two output tasks.
- **m4: `--old` coverage is not validated, and two guards are untested** (reselect.ts:204, 221, 166, 174).
  - If the controller omits one file from `--old` (for example `tasks-v2.json` or `reserve-v1.json`), the fill exclusion
    silently weakens.
  - A check that `old` holds set versions 1..prev−1 plus at least one reserve would make this fail closed, as
    `requiredOldVersions` does elsewhere. Distinguishing reserve-v1 (version 3) from tasks-v3 needs care.
  - Untested: `need < 0` ("more holdout tasks than the holdout size").
  - The `&& !takenMissions.has(...)` in the keep filter is redundant under the invariant.
- **m5 (nit): two error texts are misleading.**
  - :148: "a task id is repeated among the candidates and the holdout" also fires for a reserve id equal to a prev train task
    that did not requalify, which is neither.
  - :137: in the library path, an invalid `o.benchBase` surfaces as "the qualified file has a task that is not valid". The CLI
    validates `--base` first, so only direct callers see this.

## ⚠️ Cannot verify from diff

- **Real inputs:**
  - whether T14's qualified drop list equals v4's or differs (this decides how much m1 matters);
  - whether the counts file the controller writes holds an entry (possibly `0 of 0`) for every reserve task. A reserve task
    cut off by the 200-minute cap with no entry makes the selection throw "a candidate has no counts". A `0 of 0` entry ranks
    as not varying with p̃ = 1/2, the top of the non-varying group, which is step 13's rule as written.
- **Matching rebuilt tasks by id vs by mission set** (S14-R1 B2). This relies on the id being a function of the mission set
  in history order (build-tasks.ts:654-663, `inHistory`). selectNext checks the mission set after matching by id (:138), so a
  mismatch fails closed. A same-set task with a different id would be read as "did not requalify", and the reserve transform
  (Task 3) would exclude it as having no new mission. That depends on Task 3 and the builder, not this diff.
- **Owned elsewhere:**
  - S14-R1's "count of rebuilt tasks whose judge paths changed" is not produced by selectNext. The brief doesn't ask for it,
    so it presumably belongs to the controller or another task.
  - The `git mv` of tasks.json → tasks-v4.json is the controller's step.
