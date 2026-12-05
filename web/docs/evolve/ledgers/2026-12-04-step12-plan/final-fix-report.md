# Step 12 final fix wave: report

Branch `evolve-step12` in /home/luca/AXION-s12. Base 34ef8770. Commits (by path):

- `db562a3c` evolve(12): final fix wave: builder check-name kinds (.class, aria-label, getByTestId, a new value of a known data attribute), the counts line, the short-build top-up and its reason, --qualified-out
- `27bae113` evolve(12): final fix wave: a valued data name forbids its bare attribute; population prints only the fixed text on an unusable task set; re-judge tests (resume with a run against a changed active, run-2 promotion in the anti-gaming sweep); the fallback test asserts the picked set; no holdout-count pin
- `682fdbfb` evolve(12): final fix wave: a synthetic phrase in the bench test and the plan; the help's run-1 bar sentence reads naturally
- `d05cce43` evolve(12): final fix wave: the new re-judge test comments name tasks by the fixture's index, not by id

All new fixtures are synthetic. The `zq-…` and `data-zq-mode` names have 0 hits in web/src, web/scripts and server/src. The new ids (`t9933`, `t411`, missions M-955x) have 0 hits in evolve/bench/*.json; I checked with a count-only grep.

## What was done, item by item

**I1** (`evolve/runner/selfimprove.ts`, `forbiddenPatterns`). For each check name matching `^(data-[a-z0-9-]+)=` (normalized, any case), the bare attribute is now forbidden as well. It is added to the check-name patterns, longest first, so a whole `data-x="v"` is still scrubbed as one unit before the bare `data-x` pattern runs. `Forbidden.names` itself is unchanged; the bare form is derived inside `forbiddenPatterns`, which both `namesTask` and `scrubber` use.
Test `S12-R5 (final fix wave I1)` in selfimprove.test.ts:
- Each of these is refused by both `namesTask` and `preScreen`: "a data-x attribute", `data-x='v'`, `data-x="v"`, and the bare name in upper case.
- Longer names such as `data-x…r` and `data-x-…` are not refused.
- Scrubbed tree lines: `data-x={…}` becomes `[task]={…}`; `data-x="v"` becomes `[task]`; `data-x='v'` becomes `[task]='v'`.

**I2** (`evolve/bench/build-tasks.ts`, `checkNamesOf`). Each entry in `found` now carries its own `known()` rule, so the listed name and the string searched for can differ. New kinds:
- `.class` in selector strings of `locator(`, `querySelector(`, `querySelectorAll(`, `waitForSelector(`, `$(` and `$$(`. The pattern is `(?<!\w)\.([A-Za-z_][\w-]*)`, so `1.5` and `file.mjs` do not match. It is listed as `.class`. The tree and the request are searched for the bare class name. I also strip quoted values and `text=` parts from the selector before this search, so `[href="/x/.y"]` and `text=See .y` are not read as classes.
- `[aria-label="…"]` and `[aria-label='…']` in selector strings: listed as the label text and searched as that text.
- `getByTestId('x')`: listed as `data-testid="x"`; the tree and the request are searched for `x`. A template literal sets `dynamic`.
- `[data-x="v"]` where `data-x` already exists: the item is "known" only when `inTree(attr)` holds AND the tree holds one of `data-x="v"`, `data-x='v'`, `"v"` or `'v'`. Otherwise it is listed. `inTree(attr)` is asked first, so a new attribute never triggers the value searches. The request check still uses the full `data-x="v"`.
- Counts line (log): `check names: N tasks; A with listed names; B with a name built at run time (counted, not listed)`. The same counts go to the CLI's one-line JSON summary on stdout as `withNames` and `withDynamicNames` (v3 only), through the new optional `BuildOptions.v3Summary` sink. It is called once, after the selection, with `{ qualifying, withNames, withDynamicNames }`, and the counts cover the kept tasks.
- The `checkNamesOf` docstring is updated.
- I changed one existing assertion on purpose. In `checkNamesOf (a)`, "attribute in the tree, values not" used to give `[]` and now lists both values. A new assertion covers "attribute and both values in the tree → []".
- New tests: `checkNamesOf (I2)` ×4, covering the new value of a known attribute, `.class`, aria-label and getByTestId. Each checks: listed when new; not listed when in the tree or the request. The `.class` test also checks that a decimal, a file name, a quoted value, a `text=` part and a string outside a selector call are not classes. The shaped-tree build test now checks the exact counts line and the summary.

**M1** (`evolve/runner/cli.ts`, `populationText`). `fx.benchTasks()` and `parseTaskSet` are now inside one try. On a failure it prints `axion-evolve population: ${TASK_SET_UNUSABLE}` to err and exits 1, the same code as the CLI's other read failures (older image, unreadable secrets).
Test `final fix wave M1` in cli.test.ts:
- It first asserts that `parseTaskSet` on the fixture throws a message holding the planted id `t9933`, so the test is not vacuous.
- It then covers an unusable set and an unreadable one (the read throws a JSON-style error with the id). In both cases: exit 1, out `[]`, err exactly the fixed line, and `populationList` is never called.

**M2.** The real UI phrase is replaced with the synthetic "Feed not synced": 6 occurrences in evolve/runner/bench.test.ts and 2 in web/docs/evolve/2026-12-04-step12-plan.md. A grep of evolve/runner, evolve/bench/*.ts and web/docs/evolve now finds 0 occurrences of the old phrase.

**M3** (`selectV3`, `buildTasks`, `parseArgs`, `main`).
- In a short build (fewer than train + holdout qualify), after the holdout pick the leftovers top train up, in order, to at most `train`. A full build is unchanged.
- The skip reason in a short build is `left out: no room in train or holdout`. A full build keeps the old reason.
- New CLI option `--qualified-out <file>`, accepted only with `--version 3`; an empty value is a usage error. It writes `{ version: 3, benchBase, dropTests, qualifying: [full task objects, before the selection, no split] }`. USAGE and the header comment say it is a scratch file that must never be committed.
- Tests:
  - The existing `late` assertion is now train 9 (order[0..7] plus order[11]), holdout 3, left [].
  - New `selectV3 (M3)`: four train-only leftovers all top train up to 12; with train 9 one fits and three are left, in order; a full build has no top-up.
  - New `v3 (M3)` build test: 5 tasks with train 3 / holdout 3 skips the two train-only tasks with the new reason; train 5 / holdout 3 tops train up to 5.
  - parseArgs covers `--qualified-out`.
  - `main --version 3` now checks the stdout summary (counts, and no id like `t97xx` or `M-97xx`) and the qualified file (ids t9701 and t9702, full judgeFiles, no split). The stdout spy takes only the builder's `{"out":…` line and passes every other write through, because node's test runner reports over stdout.

**M4.** Dropped `assert.equal(CALIBRATION_HOLDOUT_TASKS, 8)` from the constants test in calibrate.test.ts. The tasks.json pin (~131) stays.

**T5-1.** In the `active_changed` test I kept the existing "no run" resume and added the "resume with a run" path, using a shared fixture `RJ_RUNS_SEED5`/`RJ_SEEDED5` (v1's seed solves 5 tasks):
1. Tick 1: run 2 solves three of the four subset tasks, giving 4.5 over 2, d 2.5, a pass. The holdout run follows. The write is refused with active_changed, so nothing is written.
2. Switch to v3 (3.0 over 1). The test asserts `SEQUENTIAL.continue2 === 4.5 - 3`, so a later bar change cannot silently drop this path.
3. Tick 2: exactly one train run starts (no second holdout run). The run-3 subset is read from the fake: the same four tasks, 0 solved. The result is 1 + 3×2/3 + 1/3 = 3.3 over 3, d 0.3, refused, against v3. The reason is `re-judged: refused: mean 3.3 over 3 runs vs the active's 3.0 over 1 (${P3} needed to pass)`, and one rejudge line is written (runs 3).

**T5-2.** Appended `rjFake({1: [T(2,3,4)]}, {runs: RJ_RUNS_SEED5(), seeded: RJ_SEEDED5})` as `rj[8]` (appended, so the existing indices are unchanged). The expected outcomes list now ends with `'active'`. A new assertion checks that `rj[8]` decided at runs 2, mean 4.5, with one rejudge line. Every leak check in the sweep loop covers it.

**T5-4.** The fallback test now re-derives the expected index from the same `calibrationTable` tables at 4000 draws:
- No set meets every bound.
- If any sets have "-0.15 per task" ≤ 2% (the higher of the two shapes), pick the one with the highest "+0.30 per task" (the lower of the two shapes).
- If none do, pick the lowest "-0.15 per task".
- First wins on ties.

It asserts `index`, `set` and `failed` against that derivation, for two synthetic calibrations: the existing loose one (picks 0) and a new "steep" one (6 tasks solved 80%, 2 runs, which picks 2, because sets 0 and 1 exceed 2%). `[0, 2]` is pinned as well, so a rule that always returns 0 would fail.

**T6** (`web/src/help/pages/evolve-loop.ts`). The sentence now reads "its first train run must lead the active's mean by at least ${BAR.go}, or it is refused." The value is built from the constant, not typed. No web script asserts on the old sentence (grep).

## Verification (commands and outputs)

```
$ cd evolve/runner && node --test --experimental-strip-types --test-reporter=tap *.test.ts 2>/dev/null | grep -E '^not ok|^# (tests|pass|fail)'
# tests 798
# pass 798
# fail 0
$ cd evolve/bench && node --test --experimental-strip-types --test-reporter=tap build-tasks.test.ts 2>/dev/null | grep -E '^not ok|^# (tests|pass|fail)'
# tests 43
# pass 43
# fail 0
$ /home/luca/AXION/server/node_modules/.bin/tsc --noEmit --strict --module esnext --moduleResolution bundler --allowImportingTsExtensions --skipLibCheck --types node \
    --typeRoots /home/luca/AXION/server/node_modules/@types --target es2022 evolve/runner/selfimprove.ts evolve/runner/selfimprove.test.ts evolve/runner/cli.ts \
    evolve/runner/cli.test.ts evolve/runner/calibrate.test.ts evolve/runner/bench.test.ts evolve/bench/build-tasks.ts evolve/bench/build-tasks.test.ts
exit 0   (I checked that this command does report a planted type error)
$ ln -s /home/luca/AXION/web/node_modules web/node_modules; ln -s /home/luca/AXION/server/node_modules server/node_modules
$ cd web && npx tsc --noEmit -p .      → web exit 0
$ cd server && npx tsc --noEmit -p .   → server exit 0
$ unlink web/node_modules; unlink server/node_modules   (both gone; git status clean after the commits)
```
The runner suite went from 796 to 798 tests (I1 and M1 added; T5-1, T5-2 and T5-4 extend existing tests). The bench suite went from 37 to 43. Server vitest was not run.

TDD evidence (RED: the new tests run against the old source, then the source restored):
- Old build-tasks.ts with the new tests: 11 failures. They are checkNamesOf (a), the four I2 tests, the selectV3 short-build pair, the shaped-tree counts test, the v3 (M3) build test, parseArgs and main --version 3. After the change: 43/43.
- Old selfimprove.ts: the I1 test fails. After the change it passes.
- Old cli.ts: the M1 test fails, and the error it raises quotes the planted id. After the change it passes.

## Self-review notes
- `--qualified-out` is written before tasks.json, and only on a v3 build. The stdout summary stays a single line.
- The summary sink is only called on a v3 build. The v2 path is untouched (its tests pass).
- The I1 test does not pin anything about `data-testid` (see concern 1).

## Concerns (for the controller)
1. **I1 × I2 interaction.** `getByTestId('x')` is listed as `data-testid="x"`, and the new-value kind lists `data-x="v"` for attributes that already exist. Through I1, any v3 task with such a name forbids the generic bare `data-testid` (or a long-standing `data-x`) in guidance and scrubs it from the proposer's tree. Guidance like "add data-testid attributes" would then be refused. The runner cannot tell these cases apart from the name alone, so I left it as specified.
2. **`.class` rule as specified** ("not after a word character") misses `tag.class` (for example a list item or button with a class) and the second class of `.a.b`. A rough grep of selector-call strings in web/scripts/*.mjs: about 45 strings contain a `word.class` form, against about 199 with `.class` after a non-word character. A new class written as `tag.class` in a judge would not be listed. A possible refinement is to accept `.` after a known HTML tag name or after a `.class`/`#id` token.
3. **M3 top-up takes any leftover, in order, not only train-only ones.** With the default sizes, every leftover in a short build is train-only, so the result is the same. A non-train-only leftover exists only when holdout is already full. In that case taking it into train is what makes the "no room in train or holdout" reason true; otherwise it would be left while train has room.
4. **getByTestId searches the request for the bare `x`**, as the tree does (I read "searched as the plain string x" as covering both, like the class rule). A short test id that appears as a plain word in the request suppresses the name.
5. **Other live UI strings in tests and docs** (not changed; out of this wave's list). The 2-word phrase in the S12-R5 fixture in selfimprove.test.ts (also in gates.test.ts and the plan doc), and the regex-prefix phrase and the `data-…` attribute example in build-tasks.test.ts and the plan doc, are live product strings from post-v2 missions. None is in evolve/bench/*.json today. If the v3 build picks those missions, these become real check names sitting in tests and docs. It would be worth swapping them for synthetic ones before or with the build commit.
6. **The step 8 re-judge fixture's task ids collide with real v2 ids.** Its `T(n)` ids (pre-existing, not added here) have the same shape as v2 task ids, and three of them occur in evolve/bench/tasks.json (count-only grep). My new tests use the helper as the file already does, and commit d05cce43 rewrites my new comments to cite the fixture's index instead of the id. Renaming the fixture is out of this wave's scope.
7. **I1's gap now also applies to the new I2 kinds** (the reverse of concern 1). A `.class` name is forbidden only in its dotted form, and only at 12+ characters, while product code and guidance write the bare class name. The id inside `data-testid="x"` is caught only as the whole double-quoted string. So the tree scrub and the guidance pre-check miss these, just as I1 described for valued data names.
8. **The design's S12-R1 kind list and the plan (lines 42 and 47) still describe the old kinds** and the old "attribute in the tree → not listed" rule.
