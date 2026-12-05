# Task 3 report: the runner accepts task set v3 (S12-R5, the S12-R1 bench line)

**Status:** DONE (the remaining notes are existing behaviour; see the end)

**Commits** on evolve-step12, all by path; nothing under `evolve/bench/*` was touched:
- 777234ff `evolve(12): S12-R5 the runner accepts task set v3 (v1 and v2 old sets forbidden; the check-names line)` (10 files)
- e55931f3 `evolve(12): S12-R5 an unusable tasks-v2.json ends the cycle with a fixed reason (no parse error text)` (selfimprove.ts, selfimprove.test.ts)

## What I implemented

### bench.ts
- `BenchTaskSet.version?: 2 | 3` and `BenchTask.checkNames?: string[]`.
- `parseTaskSet`:
  - Accepts version 1, 2 or 3; anything else is refused with "version is not 1, 2 or 3" (version 4 is refused).
  - `checkNames`, when present, must be an array of non-empty strings, or the set is refused with `task <id>: checkNames`. The error never quotes a name.
  - The key is carried by conditional spread, so v1 and v2 tasks carry no `checkNames` key. Version 2 or 3 is returned as is.
- `CHECK_NAMES_LINE = 'Use these exact names: '` and `missionText(t)` are exported:
  - With no names (absent or `[]`), it returns the request unchanged.
  - Otherwise it returns `` `${request}\n\nUse these exact names: \`a\`, \`b\`.` ``
- `runTask`: the mission's `text` is `missionText(t)`. The title (and the commit message built from it) stays built from `t.request` only.

### effects.ts and loop.ts
- `RunnerEffects.benchTasksV2(): Promise<unknown | null>`.
- The effect reads `evolve/bench/tasks-v2.json` next to the runner. The `benchTasksV2File` option overrides it for tests.
- A missing file gives `null`; any other failure throws.
- The v1 and v2 loaders share one helper, `readOldTaskSet`; the v1 behaviour is unchanged.

### selfimprove.ts
- **Forbidden list:**
  - `Forbidden` gains `names: string[]`.
  - `forbiddenOf(set)` adds the set's `checkNames` that start with `data-`, have at least 2 words or have at least 12 characters, checked after `normalize`. The list is sorted and deduped. `forbiddenUnion` unions `names`.
  - `forbiddenPatterns` puts the check names first, longest first. They match in any case, with `\s+` between words (a tree file is not normalized), inside the boundaries `(?<![A-Za-z0-9_-])`…`(?![A-Za-z0-9_-])`.
  - So `scrubber` (evidence, decisions, shown guidance, and the proposer-tree scrub in effects.ts) and `namesTask`/`preScreen` all cover them.
  - The names are not added to the step 4 screen's `<benchmark_names>` list, or to any reason or log line.
- **Skip reason:** `TASK_SET_SKIP_REASON` is now `the task set is not v2 or v3, or an older task set file is missing`.
- **Population tick (new helper `oldSetsThere`):**
  - v3 needs `tasks-v2.json` and `tasks-v1.json`; v2 needs `tasks-v1.json` (as today). Anything else fails closed with the skip reason.
  - `tasks-v2.json` is read only for a v3 set, so today's v2 + v1 path never calls `benchTasksV2`.
- **`runCycle` (also reached without the tick: the dry run and the step 4 path):**
  - For a v3 set it reads and parses `tasks-v2.json`. An unusable file ends the cycle `error` with the fixed text `V2_UNUSABLE_REASON` = "no usable v2 task set (tasks-v2.json cannot be read or parsed)". The parse error is not included: on Node v24.22.2, `JSON.parse` quotes a fragment of the input, for example `Unexpected token 'd', "{"a": data-x-y}" is not valid JSON`, and `parseTaskSet` errors name task ids.
  - A v3 set with v2 or v1 missing ends `error` ("the task set is v3 and an older task set file is missing").
  - The forbidden list is `forbiddenUnion([set, v2?, v1?])`.
  - The evidence `since` stays `(v1 ?? set).built`, i.e. v1's `built`.
  - This `runCycle` fail-closed for v3 goes a little beyond the brief's wording, which only names the tick. I added it because the dry run reaches `runCycle` without the tick. A v2 set's cycle is unchanged.

### cli.ts
No change. A grep of cli.ts finds no literal `v2` or `tasks-v1` in its output or usage text. The version line already prints `v${set.version ?? 1}`, so it shows `v3` now that the parser keeps 3. A test pins that.

### Fakes
`benchTasksV2` was added to:
- the fakes in bench.test.ts and loop.test.ts (both answer `null`);
- the fake in selfimprove.test.ts (`plan.v2`, default `null`, with a read counter `v2Reads`; `plan.v3` makes tasks.json version 3);
- server/test/evolve2-runner-bodies.test.ts (only the fake, answering `null`).

The `Forbidden` literals in effects.test.ts and selfimprove.test.ts (`NONE`, and the empty-union expectation) gained `names: []`.

## Tests (all fixtures synthetic: t401..t403, t300, t77, `data-x-y`, "Proposals not refreshed", `abcdefghijkl`, and `data-a` / "[a real UI phrase]" as in the brief)

**bench.test.ts:**
- Parse: v3 + `checkNames` kept; v2 and v1 have no `checkNames` key; `[""]`, a string, `[1]`, `['data-a','']` and `{}` are refused, and the error does not echo a name; version 4 is refused.
- `missionText`: no names, an empty list, two names (the exact string from the brief), one name.
- The bench engineer's mission: text carries the line, title = request, the names in no history line.
- `benchTasksV2`: missing → null, a file is read, a torn file throws (temp files only).

**selfimprove.test.ts:**
- Forbidden:
  - union over v3/v2/v1 (names, ids, missions, paths);
  - `Retry` and the 11-character `abcdefghijk` are not forbidden; `data-x-y`, "Proposals not refreshed" and `abcdefghijkl` are;
  - the scrub gives `[task]` in any case and across white space and newlines, and leaves `data-x-yz` / `data-x-y-z` alone;
  - `cleanEvidence` scrubs title and feedback;
  - `namesTask` and `preScreen` refuse a guidance naming `data-x-y` and accept a "Retry" guidance.
- Population tick:
  - v3 + v2 + v1 → the one-off runs;
  - v3 with v2 missing, and v3 with v1 missing → the skip reason, no bench, population or proposer call, one skipped line;
  - today's v2 + v1 → runs, and `tasks-v2.json` is never read.
- Cycle:
  - v3 forbids the union of the 3 sets, and the evidence `since` is v1's `built`;
  - v2 missing, v1 missing or v2 unusable → `error`, no proposer tree;
  - an unusable v2 file whose parse error would name `t300` → exactly the fixed reason, and `t300` appears in no history line. Checked RED against the first commit's code: actual `'no usable v2 task set: evolve/bench/tasks.json: task t300: request'`;
  - a v2 set reads no `tasks-v2.json` and keeps the step 7 union.
- The existing F4 test's pinned reason was updated to the new text.

**cli.test.ts:** `population` prints `task set v3` for a v3 set and `v2` for a v2 set.

## TDD evidence

RED (before the implementation; the output is in the scratchpad):
- `cd evolve/runner && node --test --experimental-strip-types bench.test.ts`: `SyntaxError: The requested module './bench.ts' does not provide an export named 'CHECK_NAMES_LINE'` (pass 0, fail 1). Expected: the export did not exist.
- `node --test --experimental-strip-types selfimprove.test.ts`: `ℹ pass 111 ℹ fail 5`. The 5 failures:
  - forbiddenUnion merges (`names: []` missing from the actual);
  - the F4 test (old reason text);
  - the 3 new S12-R5 tests: no `names`; the v3 tick skipped as "not v2"; the v3 cycle not forbidding v2.
- `node --test --experimental-strip-types --test-name-pattern=S12-R5 cli.test.ts`: fail 1, `Error: evolve/bench/tasks.json: version is neither 1 nor 2`.

GREEN:
- `node --test --experimental-strip-types bench.test.ts`: `ℹ pass 33 ℹ fail 0`
- `node --test --experimental-strip-types selfimprove.test.ts`: `ℹ pass 116 ℹ fail 0`
- Whole runner suite, `cd evolve/runner && node --test --experimental-strip-types *.test.ts`: `ℹ tests 776 ℹ pass 776 ℹ fail 0 ℹ skipped 0`. The output is clean. I ran it before each of the two commits.
- The bench builder's tests, run only (no edits), because they use `parseTaskSet`: `cd evolve/bench && node --test --experimental-strip-types *.test.ts`: `ℹ tests 28 ℹ pass 28 ℹ fail 0`.
- Server type check, `cd server && tsc --noEmit -p .`: exit 0, no output, after both commits.
  - The AXION-s12 tree has no node_modules, so I linked `server/node_modules` and `web/node_modules` to /home/luca/AXION's copies for the run and removed both links afterwards (both paths are gitignored).
  - Without the web link, tsc reports only `lucide-react` not found in web/src. That is the environment, not this change.
- Server vitest was not run, as instructed.

## Files changed
- evolve/runner/bench.ts
- evolve/runner/bench.test.ts
- evolve/runner/selfimprove.ts
- evolve/runner/selfimprove.test.ts
- evolve/runner/effects.ts
- evolve/runner/effects.test.ts
- evolve/runner/loop.ts
- evolve/runner/loop.test.ts
- evolve/runner/cli.test.ts
- server/test/evolve2-runner-bodies.test.ts

## Self-review and concerns
1. **Existing behaviour I left alone: parse errors in reasons.** My new v2 line uses a fixed text. The older lines still put `msg(e)` into a reason or log: the cycle's `no usable task set: …` and `no usable v1 task set: …`, and the tick's `self-improve: not started (…)` log. With a corrupt installed file, they can carry a task id or a fragment of the file. That is in tension with the anti-gaming constraint, but it is step 7 code outside this task. A follow-up could make them fixed texts too.
2. **Fail-closed in `runCycle`** for a v3 set with a missing old file goes slightly beyond the brief's wording. See above.
3. **`checkNames` is accepted on any version** (not only v3). It is validated the same way everywhere. Nothing in the brief asked to refuse it on v1 or v2.
4. **Check-name boundaries.** They exclude letters, digits, `_` and `-` on both sides, so `data-x-y` does not match inside `data-x-y-z` (a different name). A name is scrubbed whole before the path, mission and task-id patterns run.

---

## Fix round 1 (review: Important 1, Minor 1, Minor 4)

**Commit:** 7ca295fa `evolve(12): S12-R5 fix round 1: the tick parses the old sets (torn, unusable or of another version fails closed); fixed task set reasons` (selfimprove.ts, selfimprove.test.ts; by path; all four test-file hunks are mine).

### What changed (selfimprove.ts)
- **Important 1:**
  - `oldSetsThere` became `oldSetsUsable`. It now parses what it reads with `parseTaskSet` and answers false on any throw, so the population tick takes the fixed `TASK_SET_SKIP_REASON` path. A throw can be the loader's JSON.parse error for a torn file, or a `parseTaskSet` refusal.
  - For v1 too: a v2 set with a torn or unusable `tasks-v1.json` now fails closed in the tick, instead of running the pre-join and one-off before the cycle errs.
  - No parse error text reaches the tick's `not started` log any more for an old file.
- **Minor 1:**
  - On a v3 set, the tick requires `tasks-v2.json` to parse as version 2, and `tasks-v1.json` to carry no version (version 1; `parseTaskSet` drops a written 1). Otherwise it uses the fixed skip reason.
  - The cycle does the same with the new fixed `V3_OLD_SETS_REASON` = "the task set is v3 and an older task set file is missing or not of its version". It also covers v2 or v1 missing.
  - A v2 set's v1 file is not version-checked (unchanged from step 7, as ruled).
- **Minor 4:** the cycle's reasons are fixed texts and no longer contain `msg(e)`:
  - `TASK_SET_UNUSABLE_REASON` = "no usable task set (tasks.json cannot be read or parsed)"
  - `V1_UNUSABLE_REASON` = "no usable v1 task set (tasks-v1.json cannot be read or parsed)"
  - `V2_UNUSABLE_REASON` is unchanged.

### Tests (selfimprove.test.ts)
- **Fake:** `plan.v2Throws` makes `benchTasksV2` throw, as the loader does on a torn file.
- **S7-R9 test:** the unusable v1 now pins the exact fixed reason (was `/v1 task set/`).
- **S12-R5 tick test:** these cases, on a v3 set, each give the skip reason:
  - v2 missing, v1 missing;
  - v2 torn, with a JSON.parse-style message quoting `data-x-y t300`;
  - v2 not a usable set, v1 not a usable set;
  - v2 holding a v3 set, v2 holding a v1 set, v1 holding a v2 set.

  In each case nothing else runs (no bench, population or proposer call), there is one skipped line, and no `t300`, `data-x-y`, `not valid JSON` or `checkNames` text appears in any log or history line. Also: a v2 set with an unusable `tasks-v1.json` → the skip reason, no bench start.
- **S12-R5 cycle test:** each case gives its exact fixed reason, no proposer tree, and no `t300` or `not valid JSON` in logs or lines:
  - v2 missing, v1 missing, v2 holding a v3 set, v1 holding a v2 set → `V3_OLD_SETS_REASON`;
  - v2 unusable, v2 torn → `V2_UNUSABLE_REASON`;
  - v1 unusable → `V1_UNUSABLE_REASON`;
  - an unusable `tasks.json` → `TASK_SET_UNUSABLE_REASON`.

### RED
I ran the new tests against the pre-fix selfimprove.ts (HEAD e55931f3) with this command:

`node --test --experimental-strip-types --test-name-pattern="S7-R9|S12-R5" selfimprove.test.ts`

Result: `ℹ pass 1 ℹ fail 3`, for example:
- actual `'no usable v1 task set: evolve/bench/tasks.json: benchBase is not a 40-hex commit'`;
- for the tick, actual `null` (no skip: the torn or unusable v2 passed the tick or threw into the log).

### GREEN
The shared tree has the Task 5 implementer's uncommitted `evolve/runner/calibrate.ts` (bar values). With it, 20 step 8 and 10 bar-text tests in selfimprove.test.ts fail, for example "+1 needed to continue" against the expected "+0.5". That is their work in progress, not this change: none of my tests failed there.

To test my change alone, I made a temporary detached worktree at HEAD (in the scratchpad) with only my two files copied in, and removed it afterwards:
- `node --test --experimental-strip-types selfimprove.test.ts`: `ℹ pass 116 ℹ fail 0`
- `node --test --experimental-strip-types bench.test.ts`: `ℹ pass 33 ℹ fail 0`
- Runner suite, `node --test --experimental-strip-types *.test.ts`: `ℹ tests 776 ℹ pass 776 ℹ fail 0 ℹ skipped 0`
- Server `tsc --noEmit -p .` (node_modules linked temporarily): exit 0

### Still left (outside this round's list)
- The population tick's own catch still logs `self-improve: not started (${msg(e)})` when `tasks.json` itself (the current set) is torn or unusable.
- `bench.ts` runBench still has `no usable task set: ${red(msg(e))}` in a bench run's error text.

Both are existing behaviour for the current set, not the old files. Each would take a one-line fixed text if the controller wants it.

---

## Fix round 1b (the two leftovers, at the controller's request)

**Commit:** a69c9a30 `evolve(12): S12-R5 fix round 1b: a torn or unusable tasks.json gives a fixed text in the tick's log and the bench's error`. Committed by path: bench.ts, bench.test.ts, selfimprove.ts, selfimprove.test.ts. The test-file hunks are mine only.

### What changed
- **bench.ts:**
  - Exports `TASK_SET_UNUSABLE` = "no usable task set (tasks.json cannot be read or parsed)".
  - runBench's error for a torn or unusable tasks.json is now that fixed text; it no longer includes the parse error.
- **selfimprove.ts:**
  - In the population tick, tasks.json is parsed in its own try. On a throw, the tick logs `self-improve: not started (no usable task set (tasks.json cannot be read or parsed))` once a day and returns null. The parse error is no longer in the log.
  - The cycle uses the same constant.
  - `TASK_SET_UNUSABLE_REASON` is now a live re-export of bench's constant: `export { … as … } from './bench.ts'`. A top-level `const X = TASK_SET_UNUSABLE` hit a TDZ ReferenceError through the bench → loop → selfimprove import cycle.

### Tests
- **bench.test.ts**, new test: runBench with tasks.json torn (a JSON.parse-style error quoting `data-x-y t300`) or unusable (a task `t300` without its fields) →
  - the result is exactly `{ kind: 'error', text: TASK_SET_UNUSABLE }`;
  - no bench-start;
  - no `t300`, `data-x-y` or `not valid JSON` in the result, the logs or the history.
- **selfimprove.test.ts**, S12-R5 tick test: the same two tasks.json cases on a population image →
  - the tick returns null;
  - no bench start;
  - the fixed "not started" log line;
  - no planted text in any log or history line.

### RED
I ran the new tests against HEAD 7ca295fa in a temporary worktree:
- bench.test.ts: `SyntaxError: … does not provide an export named 'TASK_SET_UNUSABLE'`.
- selfimprove.test.ts, the tick test: fail. The AssertionError shows the log `self-improve: not started (Unexpected token 'd', "{"tasks": data-x-y t300}" is not valid JSON)`, which is the leak.

### GREEN
In a temporary worktree at HEAD with my four files only, because the shared tree has Task 5's uncommitted calibrate.ts, calibrate.test.ts and contracts changes:
- `node --test --experimental-strip-types selfimprove.test.ts`: `ℹ pass 116 ℹ fail 0`
- `node --test --experimental-strip-types bench.test.ts`: `ℹ pass 34 ℹ fail 0`
- Runner suite, `node --test --experimental-strip-types *.test.ts`: `ℹ tests 777 ℹ pass 777 ℹ fail 0 ℹ skipped 0`
- Server `tsc --noEmit -p .` (node_modules linked temporarily): exit 0.

The worktree is removed.
