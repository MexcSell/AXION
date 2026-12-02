# Task 4b report: runner, the population cycle and the CLI

Status: DONE_WITH_CONCERNS. Commits: 5abe86af (the task, the 4a minors and the CLI), 22c4cfa7 (review fixes found in self-review).
Branch evolve-step7, worktree /home/luca/AXION-s6. The population cycle's steps are in a new file, `evolve/runner/popcycle.ts`.
`selfimprove.ts` keeps the shared frame and calls into it.

## Implemented

- **popcycle.ts (new)**:
  - `loadPopulation(fx, set, pre?)` reads strategy-list, population-list, bench-margin and bench-results for every listed version.
    Leftover candidates with no row are skipped. It returns `{ members, trainIds, margin, active, novelty, scores, rows, list }`.
  - Descriptors, fitness and novelty are computed there and never stored (S7-R10):
    - the archive is every version with a done or raced-out train run on the base, plus the pool and the active;
    - the active's score is its merged A/A runs, else its one A/A run, else its newest complete done train run (S7-R19);
    - other versions use their newest complete train run;
    - a raced-out run puts the version in the archive with its text only.
  - A pool row whose version is missing from strategy-list is skipped, with a log line.
  - A margin that is not set throws, and the cycle ends `error`.
  - `beforeProposal` runs these steps in order:
    1. If the active has no pool row, it joins (`joinPool`, force).
    2. An active with no train result on the base is benched on train (purpose `cycle`) instead of a child. Its score goes into the pool. The end line has outcome `benched` (new `SelfImproveOutcome`) and counts as the day's cycle.
    3. A pool over 5 is trimmed.
    4. The stored fitness and novelty of each pool member are rewritten when they changed (ruling 4). This only touches rows in the pool now; a member that left is never re-admitted.
    5. The draw: `drawParent` with the cycle id as seed, then `selection-record` (id = cycleId = seed = the cycle id).
    6. The two neighbour texts, by text distance. They go through `cleanText(capGuidance(…), secrets, scrubber(forbidden), true)`, like the parent's.
    7. The history `selection` field: `{versions, weights, seed, chosen}` only.
  - `nearDuplicateReason` uses `nearDuplicate` against the whole loaded archive. The reason names the nearest version and the distance.
  - `afterScreen`:
    - The child's train run is raced against the active's solved count. A raced-out child is refused, its bench carries its run id, and it is not admitted.
    - The paired check is `promoteCheck` with the margin. Engineer minutes are train-only on both sides (§5.6). The holdout runs only when the train part passes.
    - The active's holdout comes from the 7-day cache, else a `cycle` run, as in step 4. If the holdout totals differ, the child is refused (Task 1 carry).
    - `ownerStop` is checked right before promotion. `strategy-decide` is sent with `bench.againstVersion` = the active.
    - On `cooling_off`, the child is refused and the cycle ends `skipped`. On `active_changed`, `idea_changed` or `parent_not_active`, the child is refused.
    - A promoted child joins the pool as the active with force. The old active stays and is protected from eviction until the join is done.
    - A child that is not promoted goes through `admit`. When the pool is full, `evictee` picks who leaves. If nobody may leave, the child is not admitted ("pool full", S7-R18).
    - Pool changes also write `population` lines `joined` and `left` (versions and counts only).
  - `activeJoinsPool(fx, set)` runs at the start of a tick (ruling 3), before the cooling-off and before `oneOffStep`.
    - It runs once per process and again whenever the config's `lastRollbackAt` changes.
    - It joins a rowless active only after the one-off work is over: the margin is set and a version with two complete A/A runs has a row.
    - This keeps it from ending the one-off early, including after a rollback in the middle of the seeding.
- **selfimprove.ts**:
  - `populationTick` calls `runCycle(fx, {dryRun:false, population:true})`.
  - In `runCycle` on the population path:
    - the parent is the drawn member;
    - the candidate's `parentVersion` is the parent's version, and its `ideaGuidance` is the active's (S7-R8);
    - `preScreen` runs against the parent, with the active's idea guidance;
    - the near-duplicate refusal comes before the screen's model call.
  - `gate` moved above the screen so popcycle can use it.
  - The step 4 back half is unchanged when `population` is not set.
  - S7-R9: `since` is the v1 set's `built` when tasks-v1.json exists, on both paths.
  - `evidenceBlock` and `proposerPrompt` take `parent` (renamed from `active`) and optional `neighbours`. The block keys are now `strategyToImprove` and `variantsAlreadyTried`. With neighbours, the prompt gets the fixed instruction verbatim (`NEIGHBOURS_INSTRUCTION`) and rule 6.
  - `screenPrompt`'s names are optional. The population path sends none (see concerns).
- **bench.ts**:
  - M1: `onStart(run)` is called once the start line is written.
  - M5: the race applies only to train runs with purpose `cycle`.
- **oneoff.ts**:
  - The score helpers are exported (`completeRuns`, `trainScoreOf`, `scoreOfAA`, …).
  - M1: a run that never started returns `skipped` and is never counted.
  - M2: a margin write answered with `margin: null` fails, with no margin line and no seeding.
  - M3: the `skipped` logs go through `quietLog`, which repeats the same text at most once an hour per key.
  - M6: the error text is gone from the notDone log.
- **effects.ts**: `strategyDecide` forwards `bench.againstVersion` only when it is given, so an older image's strict schema never sees it.
- **loop.ts**: `HistoryEntry.selection`, and a doc note on the population lines.
- **cli.ts**:
  - `axion-evolve population` (reads only) prints:
    - the base, the set version and the build time;
    - the margin and its A/A flips;
    - the pool: version, active marker, fitness x/N, novelty and joined;
    - the archive count, from bench-results;
    - the last draw, from runner-history `selection`.
  - On an image without `population: true`, it is refused with exit 1.
  - `axion-evolve self-improve --now` takes runner.lock (exit 4 when busy). Exit 1 with the reason when:
    - self-improvement is off;
    - the Settings pause is on;
    - benchCyclesPerDay is 0;
    - the day cap is reached;
    - the cooling-off is in force.
  - Otherwise it cleans leftovers as a manual bench does, runs one `selfImproveTick`, and prints the result as JSON (exit 0, or 1 on `error` or when nothing ran).
  - USAGE and the header list both commands. `--now` gets the signal handling.
- **server/test/evolve2-runner-bodies.test.ts**: the "promote, rollback, cooling-off" test now runs on the population path through the real CLI (see concern 1). The screened-out step 4 test stays on `population: undefined`.

## Tests and results

- Runner: `node --test evolve/runner/*.test.ts` gives **623 pass, 0 fail** (602 before).
- Bench builder: `node --test evolve/bench/*.test.ts` gives 16 pass.
- Server: `npx tsc --noEmit -p .` is clean. An ad-hoc tsconfig over `evolve/runner/*.ts` finds no error in any non-test file (the test-file errors predate this task).
- Server vitest, `--maxWorkers=4`, over `evolve2-runner-bodies`, `evolve3-api`, `evolve4-*` and `evolve7-*` (8 files): **131 pass, 0 fail**. That includes the formerly red `promote, rollback, …` test.

New tests:
- `selfimprove.test.ts`:
  - the draw is recorded with weights and seed, and the parent is the drawn member;
  - stored fitness and novelty are recomputed;
  - the proposer prompt holds the parent and two neighbour texts and no task id, judge path or per-task result (also the evidence hash, the S7-R9 `since` with an earlier v1 `built`, and a screen with no names);
  - neighbour texts are scrubbed (both task sets);
  - a near duplicate is screened out before any bench run;
  - a raced-out child is refused and not admitted;
  - promotion uses wins − losses ≥ margin and sends againstVersion (M 3 refuses and admits; `active_changed`);
  - a child 2 behind joins the pool, the lowest member older than 3 days leaves when the pool is full, and pool full / not admitted;
  - a pool member missing from strategy-list is skipped;
  - a rollback target without a score is benched instead of a child (and joins in the cooling-off);
  - the step 4 guards on the population path;
  - a pool over 5 is trimmed;
  - no task id in a self-improve line;
  - a promotion into a full pool never evicts the old active;
  - I2 on the population path;
  - a rollback during the seeding;
  - the 4a minors M1/M2/M3/M6.
- `bench.test.ts`: M5 and M1 (`onStart`).
- `effects.test.ts`: againstVersion forwarded only when given.
- `cli.test.ts`: parseArgs, `population prints the pool`, `self-improve --now refuses over the day cap` (also off and busy).

## TDD evidence

RED before the implementation:
```
$ node --test evolve/runner/selfimprove.test.ts
✖ step 7: the draw is recorded with weights and seed, and the parent is the drawn member
✖ step 7: the stored fitness and novelty of every pool member are recomputed at each cycle …
✖ step 7: the proposer prompt holds the parent and two neighbour texts and no task id, judge path or per-task result
✖ step 7: neighbour texts are scrubbed …
✖ step 7: a near duplicate is screened out before any bench run …
✖ step 7: a raced-out child is refused and not admitted …
✖ step 7: promotion uses wins − losses ≥ margin and sends againstVersion …
✖ step 7: a child 2 behind joins the pool; the lowest member older than 3 days leaves when full; none may leave → pool full
✖ step 7: a pool member missing from strategy-list is skipped …
✖ step 7: a rollback target without a score is benched instead of a child …
ℹ pass 40  ℹ fail 10
$ node --test evolve/runner/bench.test.ts            (HEAD bench.ts)
✖ step 7: racing ends raced-out and records it …     (the M5 cases)
✖ 4a review M1: runBench reports a start through onStart …
ℹ pass 18  ℹ fail 2
$ node --test evolve/runner/effects.test.ts
✖ mission CLI step 4 (Task 6): strategy-evidence, -candidate, -decide, …   (againstVersion dropped)
$ node --test --test-name-pattern="4a review" evolve/runner/selfimprove.test.ts   (HEAD oneoff.ts)
✖ 4a review M1/M2/M3/M6 …   actual: 'stopped' (expected 'skipped')
$ node --test evolve/runner/cli.test.ts
✖ step 7: parseArgs population and self-improve --now
✖ step 7: population prints the pool …
✖ step 7: self-improve --now refuses over the day cap …
ℹ pass 20  ℹ fail 3
$ server vitest test/evolve2-runner-bodies.test.ts
× promote, rollback, … : outcome 'error' (exit 2 "a promotion needs bench.againstVersion")   1 failed | 24 passed
```
Review-fix RED, against 5abe86af:
```
✖ step 7: a pool over 5 … is trimmed before the draw …   actual: 6, expected: 5
✖ step 7: no task id reaches a self-improve line …  reason "the candidate's train run failed: t203: the Guard's test run failed: …"
✖ step 7: a promotion into a full pool never evicts the old active …  [[2,false],…]
✖ step 7: a rollback during the seeding does not end the one-off early …
```
GREEN:
- runner 623/623, bench builder 16/16, server 131/131, tsc clean;
- `test/evolve2-runner-bodies.test.ts`: 25/25.

## Files changed

- New: evolve/runner/popcycle.ts.
- Modified:
  - evolve/runner/selfimprove.ts, selfimprove.test.ts;
  - cli.ts, cli.test.ts;
  - bench.ts, bench.test.ts;
  - oneoff.ts;
  - effects.ts, effects.test.ts;
  - loop.ts;
  - server/test/evolve2-runner-bodies.test.ts.
- Files beyond the brief's four: bench.ts, oneoff.ts, effects.ts, loop.ts, popcycle.ts and the server test.
- No install or protected list names runner files one by one: `evolve/**` is protected as a whole, and install copies the tree.

## Self-review

- Anti-gaming:
  - Proposer: its prompt holds the parent and neighbour texts scrubbed with the union of both task sets, the scrubbed evidence, and aggregate decisions. The fail-closed `namesTask(block)` check covers the neighbours too, because they are inside the block. Pinned by tests on the prompt string.
  - Screen: on the population path its prompt has no task id or judge path.
  - Runner-history: the `selection` field holds versions, weights, seed and chosen. Reasons and population lines hold versions and counts. A failed bench's error text, which names a task, never enters a reason.
  - `population-set` sends aggregates only.
- C6: nothing population-related runs unless `config.population === true`. `againstVersion` is sent only on the population path. The step 4 tests in selfimprove.test.ts all pass unchanged on `cfgOf` (no population).
- Never throws: `beforeProposal` failures end the cycle `error`; `activeJoinsPool` catches everything; selection-record and population-set failures are logged and the cycle goes on.
- S7-R19: the active's train result is never re-run. The tests pin that no active train run starts in a population cycle. The only active train run is the benched one, and only when the active has none.

## Concerns

1. **Ruling 2 can't be met literally.**
   - The red test ran the step 4 path (`population: undefined`) against the step 7 CLI. That CLI requires `bench.againstVersion` to promote.
   - The older live image's `BenchIn` is `.strict()` without that key (checked with `git show`). So the step 4 path must never send it, or a rollback to the older image could never promote (C6, binding).
   - I left the step 4 back half unchanged (it still matches `parent_not_active`) and moved the "promote, rollback, cooling-off" test onto the population path, the one this image takes. The screened-out test stays on `step4()`.
   - Cost if wrong: one server test to move back. The step 4 path would then need `againstVersion` gated some other way.
2. **The population screen no longer lists benchmark names** (ruling 6 and the global anti-gaming rule: no task id in a screen prompt). The deterministic pre-check still refuses a candidate that names any of them. The step 4 screen is unchanged.
3. **The step 4 prompt changed slightly on both paths.** The block keys are now `strategyToImprove` (was `activeStrategy`), and `since` is the v1 set's `built` when tasks-v1.json exists (S7-R9). The dry run (`strategy propose --dry-run`) still improves the active, with no draw, on a population image.
4. **The pool can hold 6.**
   - When it happens: a promoted child or a rollback target joins a full pool where nobody may leave (every member under 3 days old).
   - What happens then: the next cycle trims it once a member may leave. Until then the draw is over 6, and `selection-record` (at most 5 weights) is refused. The refusal is logged, and the draw is still on the history line.
   - Also: the tick-start pre-join never evicts; the cycle trims.
5. **Coverage gap:** the run path of `--now` (lock, then cleanup, then tick) is tested only up to its refusals. The tick itself is covered by the population tests. The step 4 path's `notDone` still puts the bench's error text, which can name a task, in a self-improve reason. That is pre-existing and left as it was.
6. **`loadPopulation` makes one bench-results call per listed version** (candidates without a row excepted), once per cycle, so up to one CLI call per strategy version a day.
7. **A child that is not admitted gets no population row.** It stays in the archive by its bench run (S7-R10's definition). A row with `inPool:false` would read as "left" on the page.

## Fix round (controller rulings on concerns 4 and 5)

Commit: adde0784. Files: evolve/runner/popcycle.ts, evolve/runner/selfimprove.test.ts.

- **(a) S7-R21, the pool never exceeds 5.**
  - New `leaver(pool, now, cap)`: it uses evictee() first. With `cap` and nobody eligible, the lowest f + λn of the non-active members leaves, whatever its age. The leave reason says "pool cap of 5, S7-R21". The active never leaves.
  - Applied everywhere the active joins or the pool can overflow:
    - `joinPool` with force (a promoted child, an active rejoined in the cycle);
    - the trim before the draw;
    - the tick-start pre-join `activeJoinsPool` (a rollback target). It uses the stored f + λn of the rows and evicts before the join.
  - Concern 4's "pool of 6" and the refused `selection-record` can no longer happen.
  - Edge: a pool row whose strategy row is gone still counts in the DB but cannot be set (no_such_strategy).
- **(b)** A test of `self-improve --now` under the day cap: it runs the population cycle through `main` (lock, cleanup, tick), prints `{outcome: promoted}` and releases the lock. A second `--now` the same day is refused with the reason.
- Tests:
  - new: `a promotion into a full pool of young members evicts the lowest non-active (pool stays 5)`;
  - new: `a rollback target joining a full pool keeps the pool at 5 (the tick's pre-join, even in the cooling-off)`;
  - new: `self-improve --now under the day cap runs one tick's self-improvement …`.
  - RED before the fix: the two S7-R21 tests failed (pool of 6; no leave before the pre-join). The `--now` test passed at once: it is a coverage test of existing code.
- GREEN:
  - runner `node --test evolve/runner/*.test.ts`: 626/626;
  - server evolve2-runner-bodies, evolve4-* and evolve7-* (`--maxWorkers=4`): 118/118;
  - server `tsc`: clean.

## Fix round 1 (task review IMPORTANT #1, rulings R-a, R-b, R-c)

Commit 4b63afcc. Paths:
- evolve/runner/oneoff.ts, popcycle.ts, selfimprove.ts;
- tests: selfimprove.test.ts, cli.test.ts and bench.test.ts. The last two only for type errors.

- **IMPORTANT #1: one durable definition of "the one-off is over".**
  - It is `oneOffOver(fx, set, known?)` in oneoff.ts, read from the CLI only: the margin is set AND (a version with two complete A/A runs on the base has a population row, OR bench-usage's one-off total is over its 150-minute cap and the pool has a row).
  - `oneOffStep`'s terminal check uses it. Once the one-off is over it returns `done` and never joins anyone again: no cap-branch joins and no second `ended` line.
  - `activeJoinsPool` (the tick's pre-join) uses the same function.
  - A cap-ended one-off (one A/A run, or none) therefore counts as over. A rowless rollback target joins at tick start, in the same process or after a restart, under S7-R21. This fixes (a) and (b).
  - 4a fixtures that stood for a done one-off (margin plus a member, but no A/A runs) now carry the go-live active's two A/A runs (`AA2()`). This is the durable record the definition reads.
  - The 4a terminal test now asserts "no bench-usage call (the A/A pair is found first)". Before, it asserted "no bench-results call", because the old marker used none.
- **R-a:** `proposeDryRun` reads `config.population`. When it is true, or the config can't be read (fail closed), the screen prompt gets no task ids or judge paths. The dry run still improves the active, with no draw.
- **R-b:** a reason's minutes are now train against train ("engineer X vs Y min on train", with the child's train minutes). The history `scores` are train + holdout on both sides once both holdouts exist (the active's cached holdout seconds are added).
- **R-c:** the 1.5× train-minutes rule is checked right after the paired check and before the holdout. A child that fails it is refused with "…on train (at most 1.5×); no holdout run" and gets no holdout run. Admission still applies.
- **Tests (new):**
  - `4b review I1: the one-off ends at the cap with one A/A run → a rollback to a rowless version → a runner restart: the target joins at tick start, nobody else joins, the pool stays ≤ 5, one ended line`. On the previous HEAD it fails: `actual: []`, nobody joined at tick start.
  - `4b review R-c: a child over 1.5× the active's train minutes is refused before any holdout run`;
  - `4b review R-b: a reason compares train minutes with train minutes; the history scores train + holdout on both sides`;
  - `4b review R-a: strategy propose --dry-run on a population image sends no task id or judge path to the screen` (an older image still lists them).
  - All three R- tests fail on the previous HEAD (`ℹ pass 0 ℹ fail 3`).
- **Runs:**
  - `node --test evolve/runner/*.test.ts`: `ℹ pass 630 ℹ fail 0`;
  - `node --test evolve/bench/*.test.ts`: 16/16;
  - `cd server && npx tsc --noEmit -p .`: exit 0, no output;
  - `node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve2-runner-bodies.test.ts test/evolve3-*.test.ts test/evolve4-*.test.ts test/evolve7-*.test.ts`: `Test Files 11 passed (11), Tests 182 passed (182)`.
- **Runner test-file type errors.** No tsconfig covers evolve/runner/*.test.ts, so I checked them with an ad-hoc tsconfig extending server/tsconfig.json. I compared against a `git archive` of 546aa413, the base before Task 4b.
  - Fixed, in files I touched:
    - bench.test.ts: 1 TS2322 (the settings' `pauseReason` type);
    - cli.test.ts: 4 TS2352 (`as unknown as { lockFree }`);
    - selfimprove.test.ts: 1 TS2339 (`never` after a `deepEqual` narrowing) and 1 TS7053 that I had introduced (a typed `texts`).
  - Remaining errors, all pre-existing at 546aa413, in files this task does not touch:
    - loop.test.ts: 1 TS2339, `capMs` on the judge input.
    - loop.test.ts: 1 TS2740, its fake MissionCli lacks the Task 4a PopulationCli methods.
    - population.test.ts: 2 TS2322, event `'quota'`.
    - prompts.test.ts: 7 TS2741, Mission without `origin`.
    - workshop.test.ts: 43 TS2741 and 1 TS2769, Mission without `origin`.
  - Non-test runner files: no errors.
