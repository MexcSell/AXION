# Go-live 2 review (step 14), range 97d372f4..03443fdb

Reviewer: independent, read-only. Counts and pass/fail only: no task id, task text, check name or per-task rate appears here.
Scratch used: `.../scratchpad/s14/review/` (re-run output, an independent checker `check.cjs`, seeded-order helper `orders.ts`,
loader probe `load.ts`). No vitest, no database.

**Verdict: approve with minors.** Critical 0, Important 0, Minor 3.

The range holds 4 commits: B14 itself (ca2daf17), v5 (595cb308), the `-s ours` merge of B14 (167111c6), and the test edit
(03443fdb). The diff from 97d372f4 touches 3 files: `tasks.json`, `tasks-v4.json` (new), and `calibrate.test.ts` (one line plus a
comment).

## Check 1: v5 follows S14-R4. PASS

- **Re-run.** `reselect.ts --next` ran with `--prev` = the parent's `tasks.json` (git show 97d372f4), the build's qualifying file,
  the committed `reserve.json`, `--old` = tasks-v1..v3 plus reserve-v1, the controller's counts, and `--base` B14. It printed the
  same line as the controller's `select.out` and `ships: true`. Its output equals the committed `tasks.json` byte for byte except
  `built`, and the controller's scratch `v5.json` is byte-identical to the committed file.
- **An independent checker** (`check.cjs`, which reuses only `seededOrder` from build-tasks.ts) confirms the following:
  - `version` 5, `benchBase` = B14, and `dropTests` = the qualifying file's, in the same order.
  - **Candidates: 49.** These are v4's 11 requalified train tasks (5 of 16 did not requalify) plus the reserve's 38 tasks. No
    dropped v4 task has a qualifying task with the same mission set under another id. Every reserve task is a qualifying task, and
    no reserve id is a v4 id.
  - **Counts, by shape.**
    - Every v4 train task has counts, including the 5 that did not requalify. All 16 have the same `of`, equal to the complete-run
      count in the controller's scratch (15). That number comes from a scratch file, `v4runs.txt`, that is not one of the brief's
      inputs. `counts.json` alone shows only that all 16 share one `of`.
    - Every reserve task has exactly 3 screening results, so the cap did not cut screening.
    - The counts file holds no other ids, and every entry is well formed.
    - I could not check the run count against the database (no DB access by rule).
  - **Ranking.**
    - The ranking was recomputed with exact rational p̃(1−p̃), varying tasks first, ties by the seeded shuffle of the sorted
      candidate ids. It agrees with float information inside each group.
    - Train = the first 16, in the same order as committed.
    - Exactly 16 candidates are observed varying, so the train set is all of them. There is no tie across the cut, so the train
      set (as opposed to its order) does not depend on tie-breaking.
  - **Content.** All 24 v5 tasks carry their qualifying content: rebuilt v4 tasks keep v4's id and split, and reserve tasks keep
    their own (0 mismatches).
  - **Holdout.**
    - v4's 3 requalified holdout tasks come first, in v4's order. 5 of v4's 8 holdout tasks did not requalify.
    - The 5 fills follow the code's rule: the seeded order of the reserve tasks not chosen for train, skipping any task that holds a
      train mission of v4, v1..v3, reserve-v1, or the v5 train.
    - No holdout task holds a train mission of v1..v5.
  - **Missions and ids.** No mission is in two tasks, and the ids are unique.
  - **`skipped`** = 59 of v4's entries (missions of no candidate and no chosen task) + 40 "left out: less informative" entries.
    This is 99 entries with unique missions; no chosen-task mission is among them, and no v4 skipped entry was lost.
  - **Further detail (no finding):**
    - The fills would be the same without the reserve-v1 exclusion: the plan's "any set in `old`" is wider than the ruling's "v1 to
      v5", but here it changes nothing.
    - One v5 train task holds a mission that was a v2 holdout mission. That task was already a train task in v3 and v4, so it
      predates this range, and no rule forbids holdout-to-train.
- **Timing.** `reselect.ts` last changed in c52a4d1d; nothing in c52a4d1d..HEAD touches it. c52a4d1d is an ancestor of the
  reserve v2 commit (85f657a1) and of the R14 merge (aef5f802). Screening runs on R14 and needs both live, so the rule was fixed in
  git before any screening result could exist.

## Check 2: ship rule (nextShips). PASS

v5's train has 16 of 16 tasks observed varying. v4's train over the same B13 counts has 13 of 16. 16 ≥ 14, so it ships by the first
clause, and also by the second (16 > 13). 7 of v4's train tasks were replaced (5 did not requalify, 2 were outranked).

## Check 3: tasks-v4.json and the reserves unchanged. PASS

- `tasks-v4.json` at HEAD has blob 4bd30835, the same as `tasks.json` at 97d372f4, and `cmp` finds them identical. Git records it as
  a create, not a rename, because `tasks.json` still exists. The content is unchanged, as the ruling requires.
- `reserve.json`, `reserve-v1.json`, `tasks-v1..v3.json` and `calibration.json` have no diff in the range.

## Check 4: B14. PASS

- B14 = ca2daf17. Its tree (789c9909) equals T14's tree. Its only parent is d429e464 = T14, which matches the build's recorded T14.
- R14 = fe690691 has the same tree and parent but is a different commit.
- The merge 167111c6 has parents 595cb308 and B14. Its tree equals its first parent's, and the diff is empty.
- B14 and R14 are both ancestors of HEAD.

## Check 5: the runner loads v5, and the calibration pin. PASS

- **Loading.** `loadOldSets` on the committed files, using a minimal file-reading fx, returns ok. The old sets are versions
  [1,2,3,4], the reserve is version 4 (n−1), and the old reserves are [3] (reserve-v1). `requiredOldVersions(5)` = 1..4 and
  `requiredOldReserves(4)` = [1].
- **Screening.** It is now off: `readState` requires `reserve.version === set.version`, which is 4 vs 5. So it is over once v5 is
  live, as S14-R3 requires.
- **Calibration pin.** `chosenBarsOnDisk(calibration.json)`: calibration's base = B13 = `tasks-v4.json`'s base, and the result is
  `previous`, index 0 (set (a)). That equals the install set's index (0, SEQUENTIAL). The B13 → (a) entry is present in
  `chosenBars`, and any other previous base still throws.
- **Unchanged bars.** No bar change in the range, which is consistent with the provisional chooser's (a).

## Check 6: the test edit. PASS

- **Why the edit is needed.** `calibrate.test.ts` line 130 asserts that the committed `calibration.json` deep-equals `GOOD`. With v5
  current, `tasks.json`'s base is B14 while the file is still B13's. Reading `GOOD.benchBase` from `tasks-v4.json` is therefore
  right until the binding rewrite, which the comment states.
- **Nothing else pins v4 as current.** Every other test that reads the committed bench files derives the version from `tasks.json`:
  the committed-files `loadOldSets` test, the previous-set calibration test, and the `chosenBars` "committed file today" assertion.
  The fixed `version 4` assertions are about the reserve (`reserve.json`, still version 4, unchanged) or are synthetic fixtures.
  No other test names `tasks-v3.json` or `tasks-v4.json`. The remaining grep hits are not pins:
  - `server/test/evolve2-runner-bodies.test.ts` uses a synthetic v2 set with a constant base and never reads the committed files;
  - `evolve/guard/classify.test.ts` matches only `.vscode/tasks.json`.
- **`node --test` runs:**
  - calibrate, reselect and reserve test files: 71 of 71 pass;
  - the committed-file and S14-R5 tests in selfimprove.test.ts and bench.test.ts: 7 of 7 pass.

## Check 7: anti-gaming. PASS

- **Rates.** No committed file in the range carries a rate. v5's keys are the task-set schema only: no rate, solved, of, counts
  or varying field. Every `skipped` reason is either "left out: less informative" or an unchanged v4 reason. The 4 v4 reasons that
  match a digit pattern are Guard build-log excerpts ("Step 8/13"), not rates.
- **The test edit** adds no data. The existing sorted `rates` line of `GOOD` (no ids) is unchanged context.
- **A residual channel (not a finding).** The committed train order is the information ranking: check 1 found "same order". So
  where the 15-run tasks sit relative to the 3-result tasks bounds their solve counts. `selectV4` wrote v4 the same way, and
  `evolve/bench` is in `BENCH_DROP_PATHS`, so strategies never see the file.
- **Commit messages** state counts only (16, 13, 5, B14's 12-hex). The comment in the test edit names no task, check or result.

## Findings

### Critical
None.

### Important
None.

### Minor
1. **The holdout fill's "seeded order" can be read two ways, and the readings choose different tasks.**
   - The code (and plan Task 4) uses `seededOrder` of the unchosen reserve tasks: a shuffle of the subset.
   - The other plausible reading of S14-R4 ("filled from new reserve tasks not chosen for train, in seeded order") is the
     reserve's seeded order with the chosen tasks removed. Under that reading, the 5 fills would differ.
   - The committed reading was fixed in git before R14 or the reserve was merged (c52a4d1d is their ancestor), so no screening
     result could have shaped it. The
     step report should still name the reading, so that the ruling and the data agree on record.
2. **Missions of dropped v4 tasks that land in no v5 candidate are recorded nowhere in v5.**
   - Of the 14 missions held by the 10 v4 tasks that did not requalify, 1 is in a v5 task and 8 are in `skipped` (via unchosen
     reserve tasks). 5 appear in neither v5's tasks nor its `skipped`.
   - This follows step 13's `skipped` rule as written, and S14-R1 asks only for a count. The missions stay forbidden through
     `tasks-v4.json`. Still, a reader of v5 alone cannot see why they left.
   - A one-line note in the step report would close the gap: 10 dropped tasks, 14 missions, 5 unrecorded in v5. No data change is
     suggested; changing `skipped` now would break the byte-for-byte reproduction.
3. **The comment directly above `GOOD` in `calibrate.test.ts` is now stale.**
   - The unchanged comment says the committed file is B13's, "the current set's base, read from tasks.json, never typed".
   - The edited line now reads `tasks-v4.json` and calls B13 the previous set's base, so the two contradict each other inside the
     only code diff.
   - Fix: reword the comment to "the previous set's base (tasks-v4.json) until the binding rewrite", or fold it into the new
     comment. This is text only; the test's behaviour is right.
