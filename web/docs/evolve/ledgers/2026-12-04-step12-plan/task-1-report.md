# Task 1 report: the builder's pure rules (S12-R1, S12-R3, S12-R4)

Status: DONE_WITH_CONCERNS

## Implemented (evolve/bench/build-tasks.ts)
- `checkNamesOf`, `nearConstantMissionSets`, `selectV3`, all exported and pure.
- Refactor with no behaviour change: the seeded Fisher-Yates ordering in `selectTasks` moved to a module helper `seededOrder` (same algorithm as before; `selectTasks` and `selectV3` both use it).
- `checkNamesOf`: kinds (a) to (d) as the brief; `inTree` gets the exact listed string, except a `data-x="v"` item decided by `inTree('data-x')`; (c)/(d) compared with case-sensitive `request.includes(name)`. `${` in a template argument or `data-${` sets `dynamic`. `unsafe` text names the marker or the length, never the name. String literals decode `\n \t \r`, `\xNN`, `\uXXXX`, `\u{…}` and `\'` style escapes (one judge script in web/scripts uses such escapes).
- `nearConstantMissionSets`: runs from `bench` history lines grouped by `run`; start line must be `split: 'train'`, purpose in the five, base = 12 hex after ` on `, and a `done` end line; results counted per v2 train task id only. Mission sets sorted (numeric-aware), list sorted.

## Tests (evolve/bench/build-tasks.test.ts, synthetic fixtures only)
Run: `cd evolve/bench && node --test --experimental-strip-types build-tasks.test.ts`
- RED (seen): before implementing, the file failed at import (`checkNamesOf` etc. not exported): a file-level failure, not per-test failures.
- GREEN: `tests 28, pass 28, fail 0` (27 previous + new ones; output pristine apart from the existing build logs).
- Covered: all brief cases for (a)-(d), dynamic, order, unsafe (121 chars and each marker), near-constant (10/10, 9/10, 5/10, 9/9, other base, stopped/error run, holdout split, odd purpose, task not in v2), selectV3 (30 tasks: 16/8/6; 12 tasks: 8/4/0; 20 and 13 tasks; late train-only task goes to left; determinism for a seed; seed changes the order; stack hard/train-only).
- Anti-gaming: the brief's sample strings were grepped against evolve/bench/tasks.json and tasks-v1.json: `[a real UI phrase]` hit tasks.json (3), so the test text was swapped to `Feed not synced`; the others (`Your forecasts may be out of date`, `data-foo-stale`, `data-forecast`, `save-btn`) have no hit and stay.

## Commits
- f0583a8c evolve(12): S12-R1/R3/R4 the builder's rules (check names, near-constant tasks, the v3 selection)
- 5967e58b evolve(12): decode \u and \x escapes in check-name literals; fixtures off the real task texts; version 4 is the unknown one

## Concerns
1. selectV3 follows the plain order (as the brief and review focus 3 say). The flat outcomes "12 tasks (4 train-only) -> train 8, holdout 4, left 0" and "30 tasks, 10 train-only -> holdout 8" hold only when the train-only tasks fall in the train part of the order (for 12 tasks all 4 within the first 8; for 30 tasks at least 4 of the 10 within the first 16). My tests choose their train-only sets that way (taken from the computed order); a train-only task that falls after the train part ends in `left`, never holdout (tested). Another fixture can give a smaller holdout.
2. Spec-literal behaviours: a regex starting with `^` (`/^Two words/.test(`) has an empty prefix and yields no name; for selector calls only the first argument if it is a literal is read (`locator('#a' + x)` reads `#a`; a non-literal first argument reads nothing); `getByRole` reads `name:` string literals only (a regex `name:` is ignored); in (d) `\.`-style escapes other than `\/` end the prefix.
3. After my first commit the other implementer's uncommitted `evolve/runner/bench.ts` now accepts `version: 3`, which broke an old assertion in build-tasks.test.ts (`parseTaskSet({...v1raw, version: 3})` must throw). I changed that assertion to `version: 4` (second commit); with the committed bench.ts both versions of the test pass.
4. `nearConstantMissionSets` does not require `event: 'bench'` on the lines (it requires a string `run`); lines with `event` set to something else are skipped.
