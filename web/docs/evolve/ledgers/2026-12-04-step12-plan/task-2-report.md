# Task 2 report: the v3 build flow and CLI (S12-R1, S12-R2, S12-R5)

Status: DONE_WITH_CONCERNS (the concerns are small and listed at the end)
Commits (branch evolve-step12, by path):
- 587e4796 `evolve(12): S12-R1/R2 the v3 build (stable checks, check names on the shaped tree, 16 + 8)` (evolve/bench/build-tasks.ts, evolve/bench/build-tasks.test.ts)
- b82f20e8 `evolve(12): S12-R4 test: a non-hard stack with one train-only mission past the train part is left, never holdout` (evolve/bench/build-tasks.test.ts)

## What I implemented (evolve/bench/build-tasks.ts)

- `BuildOptions.version?: 2 | 3`, plus `oldSets`, `history`, `train`, `holdout` for version 3. `v3Inputs` checks them before any git or Guard work. It requires exactly two old sets (one with no version, one with version 2), a history string and positive integer sizes. `max` with version 3 throws.
- The version 3 flow inside `buildTasks` (the version 2 path stays call-for-call the same: one base run, one reverted run, no retry, no `checkNames` key, the same log and skip texts):
  1. The candidates and stacking are unchanged.
  2. The base runs **3 times** on the same shaped base ref with every judge test. A judge test is kept only when it is `=== true` in all three; otherwise it is hidden. A task with no kept test is skipped with today's reason. A base Guard error still throws, as today: no retry was specified for the base.
  3. `checkNames` = `checkNamesOf(judgeFiles(kept), request, inTree)`. `inTree` searches **in memory** the texts of the shaped reverted commit's blobs (the `sha` from `shapedCommit(p.tree, base, dropAll, judgeFiles)`). It keeps only files with `fileKind(path) === 'product'` that are outside `benchRemovedPath(path, dropAll)` (BENCH_DROP_PATHS and dropAll; the shaping already removed them, and the filter is explicit). The match is `String.includes`, so names that start with `-`, contain regex metacharacters or contain a newline are matched exactly. Blobs are cached by object id across tasks. An `unsafe` name skips the task with checkNamesOf's reason, which never contains the name, before any reverted run. A `dynamic` task is counted, and only the count is logged.
  4. The reverted tree runs **twice** on one ref. A `kind: 'error'` answer is retried once on the same ref and commit, separately for each run. A second error skips the task with today's text: `the Guard test of the reverted tree failed: <Guard text>`. A kept test with no result skips as today. Kept tests that fail in run 1 are intersected with those failing in run 2. If run 1 fails nothing, the skip reason is today's "pass on the reverted tree" and run 2 is not made. If the intersection is empty, the reason is `the task does not fail reliably when reverted (no kept judge test fails in both runs)`. The ref is deleted after all the runs (in a finally block).
  5. Near-constant: a task whose sorted mission set equals one from `nearConstantMissionSets(history, v2)` is skipped with exactly `left out`. Both sides are sorted with the same `byMission` comparator (`missionSetKey`).
  6. `trainOnly` = the missions of v1's and v2's train tasks. `selectV3(qualifying, { trainOnly, hard, train, holdout })` runs in its plain order. Every `left` task is skipped with `left out: more than ${train} train and ${holdout} holdout tasks qualify (the hard missions first, then the seeded shuffle)`, which is verbatim at 16/8. The log gives the counts: `the v3 selection: N train and M holdout (of Q qualifying; X left out as near-constant, Y left over)` and `check names built at run time (not listed): D of the K tasks`.
  7. The output has `version: 3`, and every task has `checkNames` (possibly `[]`). Tasks are sorted by id and take the split from selectV3.
- CLI `parseArgs`: new `--version` (2 or 3; it belongs to --from-went-live), `--old-sets <v1>,<v2>` (exactly two files), `--train` and `--holdout` (integers 1..200, defaults 16 and 8 from `V3_TRAIN`/`V3_HOLDOUT`). `--version 3` without `--old-sets` is a usage error, and so is `--version 3` with `--max`. `--old-sets`, `--train` or `--holdout` without `--version 3` is a usage error too. The return shape for v2 is unchanged (`max` still defaults to 20). The USAGE text has a step 12 line.
- `main`: reads the old sets with `parseTaskSet`. It exits 2 if a file is missing or unparsable, or if the files are not one v1 and one v2. It reads the history text once (for `historyFacts` and the near-constant rule) and passes version 3 with `hard`. The v3 stdout summary prints counts only (`hard` is a count, not task ids). The v2 summary is unchanged.
- The two Task 1 fixes:
  - (1) kind (d): `regexPrefix(...).trimEnd()` before the 2-word test and before listing. Test: `/Foo bar (baz)/.test(` lists `Foo bar`.
  - (2) The selectV3 30-task test now picks its 10 train-only tasks from the computed order: every 3rd from index 1, so 5 fall inside the first 16 and 5 after them. It also asserts that the 5 train-only tasks the train part does not reach end up in `left`. In b82f20e8 the same test also covers the stack clause of review focus 3: a non-hard 2-mission stack with one train-only mission, positioned past the train part by the computed order, lands in `left`, never holdout. The older stack assertion did not show this, because that stack is also hard and so always lands in train.
- File header: a step 12 paragraph.

## Tests (evolve/bench/build-tasks.test.ts), synthetic fixtures only (missions M-9101..M-9702, no ids or texts from evolve/bench/*.json)

New tests:
- v3 stable checks: test q is true, true, false over the 3 base runs → hidden; a mission whose only test fails in base run 2 → skipped; the base runs exactly 3 times on one sha with every judge test; `version: 3`; `checkNames: []` survives parseTaskSet.
- v3 reverted runs:
  - A fails in run 1 and B in run 2 → skipped "does not fail reliably when reverted".
  - Fails in run 1 and passes in run 2 → skipped the same way.
  - Fails in both → kept.
  - Error then ok → kept (3 calls, same ref and sha).
  - Error twice → skipped with the Guard's text.
  - Call counts per ref are [2, 2, 3, 2, 2], and no build ref is left behind.
- v3 checkNames, all on one task:
  - A data name whose only other copies are in `evolve/bench/tasks.json` of the base → listed.
  - Names only in a helper `web/scripts/_h.mjs`, only in `web/docs/`, or only in a `server/test/` fixture → listed.
  - A name in a product file → not listed, including `-x (y)*`, which starts with `-` and holds metacharacters.
  - `-q [z]+` (not in the tree) → listed.
  - A name in the request → not listed.
  - A template name is counted as dynamic in the log, and no check name appears in any log line.
- v3 unsafe: a name of 121 characters skips the task with `a check name is longer than 120 characters` before any reverted run.
- v3 near-constant: a same-line stack M-9411+M-9412 matches a v2 train task listed as `['M-9412','M-9411']`, and a single one matches too → both skipped with exactly `left out`. A non-near-constant v2 train mission is kept and is train.
- v3 selection at the build level, with train 3 and holdout 2 on 6 tasks and the train-only tasks placed from the computed order: the v1 train mission and the v2 train mission (inside a 2-mission v2 task) are never holdout and are skipped with the verbatim reason; a v2 holdout mission may be holdout; the log contains `3 train and 1 holdout`; every task has `checkNames`.
- v3 option checks: oldSets of only v1, or v2 twice → rejected; `max` with version 3 → rejected.
- parseArgs v3:
  - Good path, and the defaults 16/8.
  - Usage errors: no `--old-sets`; `--max 20`; one old set; `--version 4`; `--old-sets` or `--train` without `--version 3`; `--train 0`; `--version` without `--from-went-live`.
- main `--version 3` end to end with the fake Guard CLI: writes version 3 with `checkNames`, and a v1 train mission stays train. Exit 2 for: no `--old-sets`, `--max`, v2 twice, a missing old-set file.

### TDD evidence

RED (after writing the tests, before implementing):
```
$ cd evolve/bench && node --test --experimental-strip-types --test-reporter=tap build-tasks.test.ts | grep -E '^(not ok|ok) |^# (pass|fail|tests)'
...
not ok 21 - checkNamesOf (d): the literal prefix of a regex used with .test(, kept at 2 words or more
not ok 29 - v3: a judge test must pass in all three base runs (else hidden); every task has checkNames; version 3
not ok 30 - v3: the reverted tree runs twice; kept only when one and the same kept test fails in both; a Guard error is retried once
not ok 31 - v3: checkNames on the shaped reverted tree: product files only (no helper, no dropped path), not in the request
not ok 32 - v3: a name over 120 characters skips the task with the reason (never the name)
not ok 33 - v3: a task whose mission set formed a near-constant v2 train task is left out (by mission set, any order)
not ok 34 - v3: a v1 or v2 train mission is never in holdout; the left ones are skipped with why; train and holdout counts are logged
not ok 35 - v3: the old sets must be one v1 and one v2; max is not used with version 3
  error: 'Missing expected rejection.'
not ok 36 - parseArgs: --version 3 needs --from-went-live, --old-sets (v1,v2); --max is not allowed with it; --train 16 --holdout 8
  error: 'unknown or repeated option "--version"'
not ok 37 - main --version 3: the old sets are read, version 3 written with checkNames; usage errors exit 2
# tests 37
# pass 27
# fail 10
```
Expected: no trimEnd yet; no version 3 flow or options; no CLI options. The rewritten 30-task selectV3 test (27) passed at once, as it should: that change makes the test independent of the seed and does not change behaviour.

GREEN (also re-run after b82f20e8: 37/37 pass):
```
$ cd evolve/bench && node --test --experimental-strip-types --test-reporter=tap build-tasks.test.ts | grep -E '^(not ok) |^# (pass|fail|tests)'
# tests 37
# pass 37
# fail 0
$ cd evolve/runner && node --test --experimental-strip-types --test-reporter=tap *.test.ts | grep -E '^(not ok) |^# (pass|fail|tests)'
# tests 786
# pass 786
# fail 0
```
Type check, using the server's TypeScript with ESM settings and only the two files: `tsc --noEmit --strict --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck --types node evolve/bench/build-tasks.ts evolve/bench/build-tasks.test.ts` → exit 0, no output.

Output: the bench suite's stderr carries `build-tasks:` log lines from the existing `main` tests (the CLI logs to stderr). These lines were there before this task. My new tests pass `log: () => {}` or capture the log, except the main v3 test, which logs through the CLI like the existing main tests.

## The real Guard on a repeated ref and sha (read-only check of evolve/guard)

Version 3 is the first flow that runs `axion-guard test` more than once on the same ref and commit: 3 base runs, 2 reverted runs and the retries. The fakes cannot show a problem with this, so I read the Guard code:
- `runTest` (evolve/guard/test-run.ts) resolves the ref and records a fresh `test` start and end event on every call. It has no dedupe or cache by sha.
- `build` (effects-docker.ts) archives the sha and tags the image with `now()`, so every call builds again.
- `sweepLeftovers` removes only this prefix's docker containers, networks and volumes and the work dir. It never touches git refs, and the `test` command deletes no ref.
- `guardJudge` takes the history offset before each call, so it reads that call's own end event.

So repeated runs on one ref and sha are safe, and no change was needed.

## Files changed
- evolve/bench/build-tasks.ts
- evolve/bench/build-tasks.test.ts
(No change to evolve/runner/bench.ts: Task 3 already added `checkNames?` and the version 3 parsing.)

## Decisions and concerns
1. **Helper-only names are listed. The sources conflict.** Review focus 1 reads "… or only in a helper (`web/scripts/_*.mjs`) → not listed". S12-R1 ("helpers and tests never count"), the brief (`fileKind` product) and the dispatch ruling ("A name only in a helper … is therefore NOT in the tree (listed)") all say helper-only → listed. I followed those three, and a test pins it (`data-helper-only` is listed). To flip it, change the one `fileKind(path) !== 'product'` filter in `productTexts` and that test's expectation.
2. **The `left` reason is inexact in one case.** The verbatim reason ("more than 16 train and 8 holdout tasks qualify …") is used for every `left` task, as the brief says. When fewer than 24 qualify, a train-only task past the train part also goes to `left`, and for that task the reason is not literally true.
3. **Retry scope.** A Guard error is retried once in each reverted run, so a task can get up to 4 calls. Base runs keep today's throw on error (no retry), because none was specified for the base.
4. **Step order is the brief's.** Near-constant filtering comes after the reverted runs, so near-constant tasks still cost two reverted Guard runs each. I kept the brief's order because the order decides which skip reason a mission gets.
5. **Run 2 is skipped when run 1 fails nothing.** If the first reverted run fails no kept test, the task cannot be kept, so it is skipped with today's "pass on the reverted tree" reason. The outcome is the same as with two runs.
6. **Anti-gaming.** No check name appears in any log line or skip reason (a test asserts this for the log). Near-constant tasks carry only `left out`, with no rate. The v3 stdout summary prints only counts. The existing v2 log lines, which carry task ids and judge paths, are unchanged.
