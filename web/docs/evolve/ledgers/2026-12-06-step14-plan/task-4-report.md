# Task 4 report: the v5 selection (selectNext, S14-R4)

**Status:** DONE_WITH_CONCERNS
**Commits:** both touch only `evolve/bench/reselect.ts` and `evolve/bench/reselect.test.ts`, committed by path.
- 9d562946 `evolve(14): the v5 selection (selectNext): rebuilt v4 and reserve v2 by the step 13 rule, holdout kept and filled (S14-R4)`
- 65d1ade1 `evolve(14): selectNext: every prev id, requalified or not, is checked against the reserve's ids (S14-R4)`. This is a follow-up: the duplicate-id guard now covers prev tasks that did not requalify.
**Tests:** `cd evolve/bench && node --test --experimental-strip-types *.test.ts` gives 76 tests, 75 pass, 1 fails. `reselect.test.ts` passes 23/23: the 11 step 13 tests unchanged, plus 12 new. The one failure is `build-tasks.test.ts:395` and predates this task (see concern 1).

## What changed

- **`rankByInformation(cands, counts, seed)` and `infoOf(counts, id)`** (private) hold step 13's rule, taken out of `selectV4`: p~ = (s+1)/(n+2), exact rational information, varying tasks first, ties by `seededOrder` of the sorted candidate ids.
  - `selectV4` calls them, with the same error texts in the same order.
  - Its 11 tests pass unchanged. The tie order is now built from the sorted keys of `info`. That is the same id set as before (`[...seen]` filtered by `info`), so the results do not change.
- **`selectNext(o)`** has the brief's signature, plus the exported types `NextOptions` and `NextResult`.
  - **Input checks:**
    - the qualified file must be version 3, with a `qualifying` array and a string `dropTests`;
    - `reserve.version` must equal `prev.version`;
    - the reserve's `dropTests` must be the same set as the qualified file's;
    - qualified ids must not repeat.
  - **Rebuilt prev tasks** take the qualified content with prev's id and prev's split. Each one is checked with `parseTaskSet`, and its missions must be the same set as prev's.
  - **Train candidates** are prev's rebuilt train tasks plus the reserve's tasks. Ids must not repeat across all of prev's tasks (either split, requalified or not) and the reserve. A reserve task therefore never takes the counts of a prev task that did not requalify. Train is the first `train` (default 16).
  - **Holdout** is prev's rebuilt holdout tasks in prev's order, then the fill.
    - The fill comes from the reserve tasks not chosen for train, in `seededOrder` of those tasks.
    - It skips any task holding a train mission of prev (every prev train task, including ones that did not requalify), of any set in `old` (old reserves' tasks are all train tasks, so they count), or of the new train.
    - Too few to reach `holdout` (default 8) throws `too few reserve tasks can fill the holdout`.
  - **`skipped`** keeps prev's entries whose mission belongs to no candidate and to no output task. It then adds `left out: less informative` once per mission of each candidate that is in neither train nor holdout. Missions of every output task are excluded, filled holdout tasks included.
  - **The output** is `version: prev.version + 1`, `benchBase: o.benchBase`, `dropTests` = the qualified file's. It is checked with `parseTaskSet`, and its version is checked after parsing.
  - **Results:**
    - `observedVarying`: the chosen train;
    - `prevObservedVarying`: all of prev's train tasks, read from `counts` directly;
    - `replaced`: prev train ids not in the new train;
    - `prevDropped`: prev tasks of both splits whose id is not in the qualified file;
    - `holdoutFilled`.
- **CLI:** `--next --prev --qualified --reserve --old <comma list> --counts --base --out`.
  - `main` sends any argv containing `--next` to `mainNext`, as `reserve.ts` does. The step 13 form, its `USAGE`, `parseArgs` and its output line are unchanged.
  - It prints one count line, for example: `v5: 16 train (k observed varying; v4 had m; r replaced), 8 holdout (f filled); d of v4 did not requalify`.
  - Errors are fixed texts, and a usage error exits 2.
  - `Io` gains `holdout` (for tests only).
- **Error texts** are all fixed and name no id. A test checks that each is distinct and matches neither `t\d{3}` nor `M-\d{3}`.

## Decisions taken (flag if wrong)

1. **"Seeded order" for the fill** means `seededOrder(unchosen reserve tasks, seed)`, the plain reading. The other reading, the unchosen tasks' positions in the candidates' tie order, gives a different order. The Review Focus 5 test computes the expected order the same way, so a change of reading means changing that test.
2. **Fill placement:** filled tasks come after the kept holdout tasks, not in the missing task's position.
3. **A prev train task with no counts throws** `a train task of the previous set has no counts`. This applies to a task that did not requalify too. Counting it as not varying would understate v4 and loosen S14-R4's "more than v4" fallback. Every v4 train task runs in every complete B13 train run, so the counts file should cover all 16.
4. **Missions of prev tasks that did not requalify are not added to `skipped`** (the brief does not ask for it). Their missions simply leave the set.
5. **Extra guards, beyond the brief, each with a fixed text:**
   - the reserve's version equals prev's;
   - the reserve's and the qualified file's drop lists are the same set;
   - a rebuilt task has the same missions as prev's task;
   - prev has more holdout tasks than the holdout size (throws);
   - prev has no version (throws).
6. **Rebuilt tasks** are written in `parseTaskSet`'s key order (…, hiddenTests, split, checkNames). There is no byte-for-byte rule for v5, unlike v4's raw holdout.

## Tests added (synthetic ids t1xx/t2xx/t3xx/t8xx/t9xx, missions M-…)

- **Candidates:** a rebuilt prev train task takes the qualified content with prev's id; a prev train task that did not requalify is never a candidate.
- **Order:** a prev task at 14 of 14 is replaced by a reserve task at 1 of 3. Ties follow `seededOrder` of the candidate ids only (a dropped prev task is excluded), and give the same result when the inputs arrive in reverse order.
- **Holdout:** kept in prev's order with rebuilt content.
- **Review Focus 5:** the test computes the seeded order and puts three different blocking missions on the first three unchosen reserve tasks: a mission of a dropped prev train task, a train mission of an older set, and a mission of the new train. The fourth task fills the slot. Two more cases:
  - an older set's *holdout* mission does not block a task;
  - an older *reserve*'s mission does block one.
- **Fixed texts:**
  - too few fillable tasks throws its fixed text;
  - a missing count, a repeated id (including a reserve id equal to a prev train task that did not requalify, or to a prev holdout task) and a prev train task without counts each throw their exact fixed texts;
  - nine more error paths have distinct texts with no id.
- **`skipped`:** keeps prev's entries of no candidate, adds the fixed reason once per mission, and never lists a chosen mission (including a filled holdout task's).
- **Results:** exact on one fixture: `observedVarying` 3, `prevObservedVarying` 2, `replaced` 3, `prevDropped` 2, `holdoutFilled` 1.
- **v4 → v5 with the default sizes (16 + 8):** the output parses with `parseTaskSet` as version 5. This passes now that Task 2's 789b419a is in.
- **`--next` CLI:** exact output line, the file written the way build-tasks writes it, three usage errors (exit 2), and a fixed failure text (exit 1, nothing on stdout).

The logic tests run prev v3 → v4, so they don't depend on version 5. Only the one v5 test does.

## Concerns

1. **The full bench suite has one failure, caused by Task 2, not this task.** `build-tasks.test.ts:395` asserts `parseTaskSet({ ...v1raw, version: 5 })` throws. Task 2 (789b419a) made version 5 valid, so it now fails.
   - Confirmed by stashing my two files: HEAD alone gives 63 pass, 1 fail.
   - The fix is to change the pinned rejected version to 6 in that test. I did not edit it, because it is Task 2's fallout and outside my files. The controller or Task 2's fix round should make that one-line change.
2. **A note for the controller, not a bug.** S14-R4 bars train missions from the holdout, but nothing bars a former v4 holdout mission from v5's train.
   - In one build a mission is in at most one task (`build-tasks.ts`, the `used` set around lines 622 to 659).
   - So a reserve stack that holds a v4 holdout mission means that v4 holdout task did not requalify (Review Focus 4 puts such stacks in the reserve).
   - That stack can be chosen for v5 **train**. A mission that v4 held out would then be trained on in v5.
   - The v5 holdout itself stays clean: kept holdout tasks share no mission with any reserve task, and the fill skips new-train missions. S14-R4's sentence is therefore met.
   - The spec doesn't rule on this case, and it is left unguarded. A controller ruling is optional.
3. `evolve/` is in no tsconfig. An ad-hoc strict `tsc --ignoreConfig` on the two files reported only the existing `import.meta`/CommonJS module-format note, nothing new.

## Fix round 1

Commit: `evolve(14): selectNext tests: drop list from the qualified file, synthetic ids in the 9xx range; build-tasks pins version 6 as unknown`. It touches `evolve/bench/reselect.ts`, `reselect.test.ts` and `build-tasks.test.ts`, committed by path. The sha is in the hand-back.

- **m1:** a new test gives the qualified file and the reserve the same drop list, different from prev's, and asserts that `set.dropTests` is the qualified file's list. The `dropTests: o.prev.dropTests` mutation would now fail this test.
- **m2:** every id and mission number in the Task 4 test block is now in the 9xx range:
  - prev train: t901–t916;
  - reserve: t921–t926;
  - unchosen reserve tasks: t931–t935;
  - older sets: t941–t943;
  - prev holdout: t951–t958;
  - extra missions: M-960 and M-999.

  Step 13's fixtures are unchanged (parked). A count-only check (no contents printed) found 0 fixture numbers outside 9xx and 0 equal to a real task id.
- **Build-tasks pin:** `build-tasks.test.ts` now asserts that `parseTaskSet` rejects version 6 instead of 5.
- **m5, both done in one line each:**
  - The duplicate-id throw in `selectNext` now reads `a task id is repeated among the previous set and the reserve`. `selectV4`'s text is unchanged.
  - A new up-front guard throws `the bench base is not a 40-hex commit id`. A bad `o.benchBase` no longer surfaces as "the qualified file has a task that is not valid". It is tested.
- **m3 and m4:** left alone (parked).
- **Tests:** `cd evolve/bench && node --test --experimental-strip-types *.test.ts` passes 77 of 77, with no failures.
