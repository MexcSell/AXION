# Step 7 final review: fix wave report

Worktree /home/luca/AXION-s6, branch evolve-step7, base 5e576012. One fixer, every item of final-findings.md (I1, V1, F1–F5), nothing else.
No live system touched (no /srv, no live Docker, no `axion` database): server tests on axion_test, the browser script on axion_e2e.

## Commits (5e576012..HEAD)

| commit | item | paths |
|---|---|---|
| 3b6fa5e1 | V1 | server/test/tenant/vis.test.ts |
| f76c405f | F5 | server/src/evolve-loop/store.ts, server/test/evolve7-population-store.test.ts |
| dc04e93a | F3 | web/src/features/evolution/Population.tsx, web/scripts/api-evolve-population.mjs |
| 7af9ddb9 | I1 | evolve/runner/oneoff.ts, popcycle.ts, selfimprove.ts, selfimprove.test.ts |
| 60cf3acc | F2 | evolve/runner/oneoff.ts, selfimprove.test.ts |
| b274a2b3 | F1 | evolve/runner/cli.ts, selfimprove.test.ts |
| f8df1e5f | F4 | evolve/runner/selfimprove.ts, selfimprove.test.ts |
| 93295a35 | F4 (fixture) | server/test/evolve2-runner-bodies.test.ts |

(.superpowers is not tracked by git, so this report is not committed.)

## I1 (Important): one-off cap crossed during seeding

**What changed.**
- `oneOffOver` (evolve/runner/oneoff.ts):
  - The A/A-pair clause is unchanged. A version with two complete A/A runs on the base that has a row means the one-off is over.
  - The cap clause no longer accepts "any row". It now requires the cap branch's own durable mark: the cap is over AND (a version with at least one complete A/A run on the base has a population row, OR the current active has a row).
  - The data comes from the mission CLI only, as before: population-list, bench-results, bench-usage, and strategy-active when the caller does not pass `known.active`. Both callers pass it: `oneOffStep` and `activeJoinsPool`.
  - Effect: when the last seed run pushes `oneOffSeconds` over 150, the seeded versions have rows but the A/A's active has none. That state is no longer "over". The next call runs the cap branch once: the active joins with its merged A/A result, one `ended` line is written, and the call returns `done`. From then on it is over (the A/A version has a row), so nothing joins again and there is no second `ended` line.
- 4b-I1 property kept:
  - Case: the cap ends with one A/A run, the owner rolls back to a rowless version, the runner restarts.
  - The A/A version (v2) has a row and an A/A run, so the one-off is over. The rollback target joins only through the tick's pre-join. Nobody else joins, and there is no second `ended` line.
  - The existing 4b-I1 test passes unchanged.
- Re-arm (evolve/runner/selfimprove.ts `populationTick`):
  - When `oneOffKnown` is not `done` before `oneOffStep` and is `done` after it (the one-off went over in this process), `poolChecked` is cleared and `activeJoinsPool` runs at once in the same tick.
  - The check uses the before/after `oneOffKnown` comparison, not `one === 'done'`, because the holdout path marks done and returns `ran`.
  - Idle ticks after that still ask the CLI nothing (the existing 4a test pins this and passes).
- Comments updated: the oneoff.ts header (cap branch runs once), the `oneOffOver` docblock, and the `activeJoinsPool` docblock (popcycle.ts).

**Tests** (evolve/runner/selfimprove.test.ts):
- (a) new: `step 7 (final review I1): the cap crossed by the last seed run → the next call runs the cap branch once: one ended line, the active joins, then done`.
  - Setup: the margin is set (two A/A runs of v2), v3 is seeded, and bench-usage goes from 100 to 151 minutes when v1's seed run completes.
  - Tick 1 runs v1's seed run.
  - Tick 2 runs the cap branch:
    - v2 joins exactly once, with "its two A/A runs merged (the one-off cap ended the work)";
    - one `ended` line and no `done` line;
    - no holdout run.
  - A later call, and a fresh process, return `done` with no join, no run and no second `ended` line.
- (b) existing: `step 7 (4b review I1): … one ended line` passes unchanged.
- (c) new: `step 7 (final review I1): when the one-off goes over in this process, the tick's pre-join runs again at once`.
  - Setup: a rollback to v1 during the seeding. v2's A/A pair joins from its runs, and v1's join is refused once.
  - The next tick sees the one-off go over, and v1 joins in that same tick through the re-armed pre-join.

**RED** (`node --test --test-name-pattern="final review I1" evolve/runner/selfimprove.test.ts`, before the fix):
```
✖ step 7 (final review I1): the cap crossed by the last seed run → … (a)
  AssertionError [ERR_ASSERTION]: [[1,"one-off seeding: v1, a train run on this base"]]
    actual: 0,
    expected: 1,
✖ step 7 (final review I1): when the one-off goes over in this process, the tick's pre-join runs again at once … (c)
  AssertionError [ERR_ASSERTION]: [[2,"one-off seeding: v2, its train run on this base"],[1,"one-off: the active strategy, no train result on this base yet"]]
    actual: false,
ℹ pass 0
ℹ fail 2
```
In (a), v2 never joined. In (c), v1 was still rowless after the transition.

The oneoff.ts fix with the selfimprove.ts re-arm stashed: (a) ✔, (c) ✖ (`ℹ pass 1 ℹ fail 1`). So (c) covers the re-arm specifically.

**GREEN:** `ℹ pass 2 ℹ fail 0`; full runner suite `ℹ pass 632 ℹ fail 0` at that commit.

**Residual (named, not fixed):**
- The case: a cap end with no A/A run at all, then a rollback to a rowless version, then a restart. The one-off is not over and the cap branch would run once more.
- It is practically unreachable: seeding needs the margin, and the margin needs two A/A runs or the cap. So the cap cannot be reached with zero done A/A runs unless those runs are incomplete (another task-id set).
- A second residual (rare):
  - The sequence: a rollback after exactly one A/A run of the go-live active, then the new active's two A/A runs, then the old version joining in the seeding from its one A/A run, then the cap crossed by a later seed run.
  - The old version's row with one A/A run already counts as "over". There is no `ended` line, but the current active still joins, through the re-armed pre-join.

**Re-arm wording:**
- The re-arm fires whenever this process's `oneOffKnown` goes from not-`done` to `done`.
- That includes a restarted process's first tick when the one-off was already over: a few extra CLI reads, and harmless (the pre-join returns at once when the active is in the pool).

## V1: server suite red in test/tenant/vis.test.ts

**What changed:** the NOT_REACHED entry for `GET /evolve/population`, after `GET /evolve/strategies`, with the exact text from the findings.

**RED** (`node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/tenant/vis.test.ts`):
```
AssertionError: unchanged routes with no entry in NOT_REACHED: expected [ 'GET /evolve/population' ] to deeply equal []
      Tests  1 failed | 5 passed (6)
```
**GREEN:** `Test Files 1 passed (1)`, `Tests 6 passed (6)`.

## F1: `self-improve --now` exit code

**What changed** (evolve/runner/cli.ts `selfImproveNow`):
- The result JSON line is still printed.
- The exit code is 1 when nothing ran:
  - `budget`;
  - `skipped` without a version: the quota courtesy, or F4's fail-closed skip. The step 4 cycle's own `skipped` (the cooling-off at the decision) carries the candidate's version and ran bench runs, so it stays 0;
  - `one-off` with `oneOff: 'skipped'`.
- An error line `nothing ran: <reason>` goes with it.
- The header already says "1 refused/error/nothing ran".

**Tests:**
- New: `step 7 (final review F1): self-improve --now exits 1 when nothing ran …`. It goes through `main` on a population image and covers the courtesy, the budget, a skipped one-off (no active strategy) and the control case (a one-off run → 0). F4's skip through `--now` → 1 is in the F4 test.
- The existing `--now` test (promoted → 0) still passes.

**RED:** `actual: 0, expected: 1` (`ℹ pass 0 ℹ fail 1`). **GREEN:** `ℹ pass 2 ℹ fail 0` (with the existing `--now` test).

## F2: seeding order

**What changed** (oneoff.ts):
- Seeding targets are sorted with the versions that were ever active first: any state but `candidate` and `refused`, which is the seed v1 and the retired versions. There is no literal `seed` state; `seed` is `proposed_by`.
- The `refused` versions come next. Within each group the order is newest first. The active is excluded, and there are at most 3 targets.
- The file header and the seeding comment are updated.

**Tests:**
- New: `step 7 (final review F2): seeding takes the versions that were ever active first (v1 always) …`.
  - Setup: v6 and v5 refused (newer than v3), v4 a candidate.
  - Expected seeds: v1, v6, v5. Then v2's holdout. v3 and v4 stay out.
- Assertions updated on purpose because the order flipped, from v3 then v1 to v1 then v3:
  - `step 7: one-off: A/A twice, then the margin, then seeding …`: the seed order, the popSets order and the population-line order.
  - `step 7: one-off continues after a restart …`:
    - the fresh process now seeds v1 first;
    - the "joins from an earlier run" case now uses an old cycle run of v3 instead of v1, so it still checks the same path: a join without a new run, then the holdout.

**RED:** `actual: [ 'v6:seed', 'v5:seed', 'v3:seed' ]`, `expected: [ 'v1:seed', 'v6:seed', 'v5:seed' ]`. **GREEN:** runner suite `ℹ pass 633 ℹ fail 0`.

## F3: lineage tooltip

**What changed** (web/src/features/evolution/Population.tsx):
- The text for a version with no population row:
  - "not in the pool" when its state is anything but `candidate` (it has a decision, and may have bench results), or when it has live counts;
  - "not scored on this bench base" only when nothing is known of it (a rowless candidate).
- The lineage DTO carries only the state, so the contract is not widened.

**Tests** (web/scripts/api-evolve-population.mjs, wide mocked case, after "Show all"):
- New check: refused v8 (no row) has a `<title>` with "not in the pool" and without "not scored".
- New check: candidate v11 (no row) keeps "not scored on this bench base".
- The script did not pin the old text before.

**RED** (`cd web && E2E_API_PORT=5292 E2E_WEB_PORT=5293 ./scripts/api-e2e.sh api-evolve-population.mjs`):
```
FAIL Wide: the tooltip of a refused version with no pool row (v8) says "not in the pool", never "not scored" — v8 · Refused · not scored on this bench base · from v1
PASS Wide: the tooltip of a candidate with no pool row (v11) says "not scored on this bench base" — v11 · Candidate · not scored on this bench base · from v6
FAILED: 1
```
**GREEN:** `PASS … v8 · Refused · not in the pool · from v1`, all checks passed (68 PASS), rc 0. Web `tsc` is clean.

## F4: population tick fails closed without the v2 set and tasks-v1.json

**What changed** (selfimprove.ts `populationTick`):
- Right after the task set is parsed, and before the pre-join, the one-off and the cycle, the tick checks two things: whether tasks.json is not `version: 2`, and whether `benchTasksV1()` returns null.
- If either is true, `taskSetSkip` writes one `self-improve` line per UTC day: `outcome: 'skipped'`, the fixed reason `the task set is not v2 or tasks-v1.json is missing` (exported as `TASK_SET_SKIP_REASON`), a cycle id and `by: gm`. It finds an existing line by scanning today's history, as `courtesySkip` does. A `onceADay` log goes with it.
- The tick returns `{ outcome: 'skipped', reason }`, so `--now` exits 1 (F1).
- An unreadable tasks-v1.json (a throw) is already fail-closed through the existing catch: "not started".
- The step 4 path is unchanged.
- Side effect: like the budget line, this `self-improve` line counts in `cyclesToday`, so it uses the day's cycle. Nothing could run anyway.

**Fixtures:**
- `fake()` got a `popImage` flag. It is set by `popTick`, by `popFake` (`popImage: true`) and by the `--now` helper.
- With the flag, tasks.json carries `version: 2`, and a missing `v1` defaults to the same task set (same `built`, same tasks). The forbidden union and the evidence `since` therefore stay what the population tests pin.
- An explicit `v1` (or `v1: null`) still wins.
- Step 4 tests (`tick`) see the old defaults: no version, no v1.

**Tests:**
- New: `step 7 (final review F4): on a population image a task set that is not v2, or no tasks-v1.json, fails closed …`.
- For both cases:
  - the result is skipped with the reason;
  - no bench, population, strategy-active or propose call;
  - one line, then no second line the same day, then one more the next day;
  - `--now` → exit 1 with the reason.
- The step 4 path with no version and no v1 still promotes.

**RED:** `actual: { kind: 'self-improve', outcome: 'one-off', oneOff: 'ran' }`, `expected: { …, outcome: 'skipped', reason: 'the task set is not v2 or tasks-v1.json is missing' }`. **GREEN:** `ℹ pass 1 ℹ fail 0`; runner suite `ℹ pass 635 ℹ fail 0`.

**Server fixture (93295a35):**
- The first full server run after F4 was red: 2 failures in test/evolve2-runner-bodies.test.ts. They were the population-path tests through the real CLI: "promote, rollback, and a cooling-off at the decision …" and "step 7 (Task 4a): the one-off go-live work through the real CLI …".
- The cause was the fixture: its fake served a version-less task set and no tasks-v1.json, so the population path now (correctly) skipped. Assertion: `expected [] to deeply equal [ 'ran', 'ran', 'ran' ]`.
- The fake `fakeRunner` now serves `version: 2` and a tasks-v1.json with the same tasks and `built`. The step 4 path ignores both.
- Result: that file has 25/25 passing, and the full suite is green (below).

**Note for go-live:**
- On this branch, evolve/bench/tasks.json has no `version` and is byte-identical to tasks-v1.json. With F4 the population path skips (fail closed) until the v2 set is built (S7-R14).
- This is the intended effect: no one-off on the v1 base. The go-live must include the v2 rebuild.

## F5: rollback busy guard

**What changed** (server/src/evolve-loop/store.ts `activateStrategy`):
- A run counts as busy when it is `running`, younger than 12 h, and its purpose is in ('cycle', 'aa', 'seed'). Before, only 'cycle' counted.
- The comments are updated. The 409 route text is unchanged.

**Tests** (server/test/evolve7-population-store.test.ts):
- New: `rollback busy guard (final review F5) › a running aa or seed run blocks a rollback like a cycle run; a manual one or one older than 12 h does not`.
- evolve4-strategy-routes.test.ts (the manual and 13 h cases) re-run green.

**RED:** `AssertionError: aa: expected 'ok' to be 'busy'` (`Tests 1 failed | 17 skipped`). **GREEN:** evolve7-population-store + evolve4-strategy-routes: `Test Files 2 passed (2)`, `Tests 25 passed (25)`.

## Final runs

- `node --test evolve/runner/*.test.ts evolve/bench/*.test.ts evolve/guard/*.test.ts evolve/outcomes/*.test.ts` (at HEAD 93295a35):
  `ℹ tests 947`, `ℹ pass 947`, `ℹ fail 0`.
- Full server suite: `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4`.
  - First run, at f8df1e5f: `Test Files 1 failed | 242 passed | 1 skipped (244)`, `Tests 2 failed | 5109 passed | 37 skipped (5148)`. Both failures were in evolve2-runner-bodies.test.ts (the F4 fixture, fixed in 93295a35).
  - Final run, at 93295a35: `Test Files 243 passed | 1 skipped (244)`, `Tests 5111 passed | 37 skipped (5148)`, 0 failed, rc 0, 247.8 s.
- `npx tsc --noEmit -p .` in server/: exit 0, no output. In web/: exit 0, no output.
- Runner files (no tsconfig covers them): an ad-hoc tsconfig extending server/tsconfig.json over selfimprove.test.ts, oneoff.ts, cli.ts and popcycle.ts (selfimprove.ts transitively) gives exit 0.
- `cd web && E2E_API_PORT=5292 E2E_WEB_PORT=5293 ./scripts/api-e2e.sh api-evolve-population.mjs`: ran on other ports because the default 5192/5193 may be used by other lanes; the script sets DATA_MODE=api itself. Result: 68 PASS, "all checks passed", rc 0.

## Concerns

1. **go-live:** tasks.json on the branch is still the v1 set with no version (byte-identical to tasks-v1.json). With F4 the population tick skips until the v2 set is built.
   - Verified: evolve/bench/build-tasks.ts writes `version: 2` (lines 309-310, 462, 602).
   - Verified: the design schedules the rebuild on B7 as a protected, owner-visible act (§5.1 lines 28, 70, 87, 93; S7-R14).
   - So the go-live must run that rebuild before the population path does anything. Until then it records "the task set is not v2 or tasks-v1.json is missing" once a day.
2. **I1 residual:** a zero-A/A cap end, then a rollback to a rowless version, then a restart would run the cap branch once more. It is practically unreachable (see I1).
3. **F4:** the skipped line counts as the day's cycle in `cyclesToday`, as the budget line does.
4. **F1 check:**
   - Every population-path `skipped` that ran benches has a version: popcycle.ts:500, the cooling-off at the decision, comes after `version = c.version` (selfimprove.ts:857). So it exits 0.
   - Only a version-less `skipped` (the courtesy, F4) exits 1.
5. **F4 (not changed):** the check is `=== null`, as the effects return null for a missing file. `runCycle` treats `undefined` as missing too, so `== null` would be stricter. I left it, to keep the change as specified.
6. **F2:** the design doc's §5.2 wording ("newest first") was not edited (out of scope). The code and the oneoff.ts header now state the F2 order.
