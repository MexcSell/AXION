# Task 4 report: the screening step (S13-R2)

Status: DONE. Two commits on `evolve-step13`:
- `952d7b38` evolve(13): S13-R2 screening: chunks of the reserve in the idle tick, its cap, daily limit, capability flag and population line
- `c16dba7a` evolve(13): S13-R2 screening tests: the budget early return waits for screeningKnown; no reserve id in any non-bench log

## What I implemented

### evolve/runner/screen.ts (new)

- **`SCREENING`** = `{ resultsPerTask: 3, chunkMax: 8, capMin: 200 } as const`, verbatim from the brief.
- **`screeningState(fx, set)`** is shared by the step and the `population` CLI line.
  - It returns `off` in these cases, checked in this order:
    1. `config.screening !== true`;
    2. `set.version !== 3`;
    3. `loadOldSets` is not ok, or the reserve is null;
    4. the reserve's base equals `set.benchBase`.
  - It calls `benchTaskCounts({benchBase: reserve base, purpose: 'screen'})` only after all four checks pass.
  - `k` = Σ min(of, 3) over the reserve's tasks, and `n` = the reserve size. An id that is missing from the answer counts as 0, and an id outside the reserve is ignored.
  - The chunk holds up to 8 tasks with `of < 3`, fewest first, ties in file order.
  - The state is `done` when the chunk is empty or `seconds >= 200*60`, and `open` otherwise.
  - It writes nothing and logs nothing. A read failure throws, and each caller catches it.
  - It is built on an internal `readState` that also reports "off because no flag". The step needs that to write its once-a-day log. `screeningState` stays log-free because `fx.log` goes to stderr in the CLI.
- **`screeningKnown(fx, base)`** is a memo keyed by the set's base, with the window `REJUDGE_QUIET_MS`. It is recorded on every `none` and cleared on `ran`, `stopped` and `error`.
- **`screeningStep(fx, set)`** never throws. In order:
  1. If the day is held (see below), it returns `none`.
  2. It reads the state. With no flag it logs `onceADay`.
  3. On `off` or `done` it returns `none`.
  4. If `stoppedToday(h, 'screen', now) >= 2`, it logs the wait text once a day and returns `none`.
  5. With no active strategy, it logs a fixed text once a day and returns `none`.
  6. Otherwise it calls `runBench(fx, {strategy: {version, engineerGuidance} of strategyActive(), split: 'train', purpose: 'screen', source: 'reserve', tasks: chunk, onStart})`, the same way the one-off passes the active.
  7. The result maps `done` (and `raced-out`, which cannot happen) to `ran`, `stopped` to `stopped` and `error` to `error`.
  8. Any throw logs `SCREENING_TEXTS.unread` once a day and returns `none`.
- **Pre-start failure hold (my addition, following the advisor):** a `runBench` error before the start line leaves no history line, so S7-R12 never counts it. This covers unreadable secrets or settings and an unusable reserve. Such an error holds screening for the UTC day in memory: the step returns `error` once, then `none`, with one fixed log line. Without this, an idle tick would return `screening: error` every 30 s and starve the re-judge and the cycles.
- **`SCREENING_TEXTS`** holds the log texts:
  - `noFlag` (verbatim): `screening: the live image has no screening (config screening: true is missing)`
  - `wait(n)` (verbatim when n = 2; n is the count): `screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)`
  - `unread` (new): `screening: not started: the settings, the reserve or its counts cannot be read; tried again within the hour`
  - `noActive` (new): `screening: not started: the database holds no active strategy`
  - `notStarted` (new): `screening: a screening run could not start; screening waits for tomorrow`

### evolve/runner/selfimprove.ts

- `SelfImproveOutcome` gains `'screening'`, and `SelfImproveResult` gains `screening?: ScreeningResult`.
- In `populationTick`, both early returns ("cycles used" and "budget known") now also require `screeningKnown(fx, set.benchBase) === 'none'`.
- The step runs after `oneOffStep` is done and before `rejudgeStep`, so the cooling-off and stop reasons still gate it. A result other than `none` returns `{kind: 'self-improve', outcome: 'screening', screening}`.
- I updated the doc comments.

### evolve/runner/oneoff.ts

`CYCLE_PURPOSES` is now `['cycle', 'repeat', 'screen']`. `stoppedToday` is its only consumer. I updated the doc comment. `rejudge` and `aa` still count claimable stops, and a test asserts it.

### evolve/runner/cli.ts

- **`population`:** after the re-judge line, it prints `screening: ${k} of ${n*3} task results on ${base12} (${round(seconds/60)} of 200 engineer-minutes)`, only while the state is `open`. A read failure prints no line and the command still exits 0.
- **`self-improve --now`:** exits 1 when `outcome === 'screening' && screening === 'error'`, and 0 for `ran` and `stopped`. I updated the doc comment.

## TDD evidence

RED. These are the commands, run before any implementation:

- `cd evolve/runner && node --test --experimental-strip-types screen.test.ts` failed with `ERR_MODULE_NOT_FOUND ... screen.ts`.
- `node --test --experimental-strip-types selfimprove.test.ts` failed with the same error (the import of `./screen.ts`).
- `node --test --experimental-strip-types cli.test.ts` gave 36 pass and 1 fail. The new population test failed because no `screening: 5 of 102 …` line was in the output.

GREEN, after implementing:

- `screen.test.ts`: 11 pass, 0 fail.
- `selfimprove.test.ts`: 139 pass, 0 fail (after the second commit).
- `cli.test.ts`: 37 pass, 0 fail.
- Full suite, `node --test --experimental-strip-types *.test.ts`: **835 tests, 835 pass, 0 fail** after the second commit (834 of 834 at the first).

Two test-side fixes came up during GREEN, and both were test bugs:

- `runBench` runs a chunk's tasks in reserve file order, so the prepared order is file order. The chunk's own order (fewest first) is asserted separately.
- The selfimprove fake's `benchUsage` counted `screen` runs in `weekSeconds`. The server leaves `screen` out (S13-R2), so I made the fake match.

Mutation checks, each restored afterwards:
- I removed the `screeningKnown` condition from the :765 early return. The test "the day's cycles used and the re-judge known none: screening open still runs" then failed.
- I removed it from the budget early return. The test "the budget early return waits for screeningKnown too" then failed.

Typecheck: an ad-hoc `tsc --strict` run (server's tsc and @types/node) reported no error in screen.ts, screen.test.ts, selfimprove.ts or oneoff.ts. The errors it did report come from the ad-hoc flags (import.meta under CommonJS and similar), in files I did not change.

## Tests added

- **screen.test.ts** uses a synthetic t501..t534 reserve on `5630c7c9dd89…`. It covers:
  - the constants and texts;
  - the first 8 in file order, run on the reserve base with the active;
  - all but 2 at 3 → a chunk of those 2;
  - fewest-first ordering and ties;
  - `of` above 3 capped at 3;
  - 12 000 s → done with no run, and 11 999 s → a run;
  - every task at 3 → done;
  - no flag → off, no count read, one log a day, the memo's window, and `screeningState` logs nothing;
  - v4, v2, equal base, no reserve, an unusable reserve, a v2 reserve → off;
  - 2 errored runs → none three times with no start and one log, and tomorrow it runs;
  - claimable-stop runs do not count, while `rejudge`/`aa` still count them;
  - `stopped` and `error` pass through;
  - the pre-start error hold;
  - read failures and no active → none with fixed texts.

  Every test that runs the step asserts that no reserve id or judge path reaches any log line or history line except the bench's own (`bench run …` and `bench: …` logs, and `bench` events).
- **selfimprove.test.ts** extends the fake with `screening` (a boolean or a function), `benchTaskCounts` from the run store, Guard lookup of reserve tasks, and `screen` left out of `weekSeconds`. The new tests cover:
  - order: the one-off first, then screening before the re-judge and the cycle, two chunks in two ticks, and with screening done the re-judge decides;
  - with no flag, the tick behaves as today and the log is written;
  - cycles used and the re-judge known `none` (via a direct `rejudgeStep` call) → screening still runs, and within the quiet window there is no CLI read;
  - the budget early return: with no day cap, over budget and the flag off, the tick returns `budget`, and the next tick returns null with no CLI read. Then the flag goes on and a direct `screeningStep` returns `ran`. The next tick, still within the 15-minute hold, returns `screening: 'ran'`;
  - over the weekly budget → screening runs and no budget line is written;
  - the cooling-off → null; a claimable mission → null with no count read;
  - `--now` exits 0 on `ran`, 1 on `error` and 0 on `stopped`.
- **cli.test.ts:**
  - `population` prints exactly `screening: 5 of 102 task results on 5630c7c9dd89 (17 of 200 engineer-minutes)` right after the re-judge line. The fixture is t501 with of 4 and t502 with of 2, at 1049 s.
  - There is no line when screening is done, off or unreadable, and no id is printed.

## Pinned texts changed

No existing pinned text changed. The new texts are listed above. The no-flag log now appears in `logs` for population-tick fakes without `screening`, and no existing test pins those logs exactly (the full suite is green).

## Deviations

- The brief puts the `self-improve --now` exit test in cli.test.ts. I put it in selfimprove.test.ts, next to the re-judge `--now` test, because it needs a full tick world (`nowOf`). cli.test.ts holds the `population` line test.

## Self-review and concerns

0. **The pre-start hold goes beyond the brief.** One transient failure before the start line parks screening until the next UTC day or a restart. The re-judge and the cycles go on in the meantime.
1. **No deadline on the screening run.** I pass none, per the brief's exact options. A chunk of 8 tasks is bounded by the per-task engineer caps but not by `SELF_IMPROVE_WALL_MS`, which the cycle and the re-judge use. The cap never cuts a running chunk (S13-R2), so this is consistent, but the controller may want a deadline.
2. **The memo is also recorded on read failures and a missing active**, so a broken CLI is retried at most hourly when the day's cycles are used. When cycles are available, the step reads every tick, as the re-judge does.
3. **The pre-start hold is in memory only.** A restart tries again, which is the same as the re-judge's pause.
4. **The wait text uses the actual count `n`.** It is verbatim for n = 2, and n could exceed 2 only through another writer.
5. **`screeningState` reads `loadOldSets`.** On a v3 set it needs tasks-v1.json and tasks-v2.json too. The tick already fails closed without them. For the CLI, missing old sets mean no screening line.
6. **The step writes no history line.** The design's "screening: 8 tasks on R (12 hex)" exists only as the bench's own start line (`8 tasks on <base12>`).
7. **Anti-gaming.** Chunk ids go only into `runBench`'s `tasks`. No log, result or reason carries a run's error text or an id. The bench's own lines (`N tasks on <base12>` and its per-task lines) are unchanged and belong to bench.ts.

## Fix round 1

Commit `31d4faaf`: evolve(13): T4 fix round 1: screening's daily limit counts started runs with no end line; a done or off screening asks the CLI nothing

### Important 1: a started run with no end line made screening loop

- The step now passes `onStart: (run) => …` to `runBench`, which records the started run's id.
- After a `stopped` or `error` result from a run that started, the step reads runner-history. It looks for that run's end line: event `bench`, the same `run`, no `task`, outcome stopped, error or done.
- If there is no end line, the run counts in a per-process count for this UTC day (`endless`). An unreadable history also counts, failing closed.
- The daily limit is now `stoppedToday(h, 'screen', now) + endlessToday >= 2`, and the wait text is unchanged.
- The pre-start hold is unchanged.

**Deviation from the ruling ("max of stoppedToday and an in-memory count of every started stopped/error run"):** I count only the started runs that have no end line, and I add the two counts instead of taking the max.
- The two sets cannot overlap: a run with an end line is counted only by `stoppedToday`, and a run without one only by `endless`. So the sum never counts a run twice.
- Counting every started `stopped` in memory would break S10-R7/S11-R2. `runBench` returns `{kind: 'stopped'}` without its reason, so two stops for a claimable mission would make screening wait for the day.
- A test pins this: three claimable stops in a row still run.
- The fix still meets the ruling's goal: after two runs whose bench-end throws, the third step starts nothing.

### Important 2: a done or off screening still asked the CLI

- At the top of `screeningStep`:
  - A set that is not version 3 returns `none` and refreshes the memo, with no CLI call and no file read. It is off for good, so a refresh is free.
  - Otherwise, `screeningKnown(fx, set.benchBase) === 'none'` returns `none` with no CLI call and no file read. This hit does not extend the memo, so a wait or a missing flag is read again once the window is over. If a hit extended the memo, a tick every 30 s would keep it alive forever.
- In `readState`, `set.version !== 3` is checked before any `config()` call.
- One side effect: the existing step-8 test "an idle tick after a 'none' reads no CLI for an hour" broke on the first attempt. That broke because the screening memo was set before the re-judge's (the re-judge's runs take time) and is no longer extended. Refreshing the version-off memo at every call fixes this for v2 and v4 sets.
- On a v3 set, the two memos can drift apart by one tick's length. That costs at most one extra screening read per hour.

### Minor 4

`SCREENING_TEXTS.wait` is now the fixed string `screening: waits for tomorrow: 2 screening runs stopped or failed today (S7-R12)`. A test asserts `POPULATION.stoppedPerPurposePerDay === 2`.

### Tests

- **screen.test.ts:**
  - bench-end throws on two runs → two `error` results with no end lines (`stoppedToday` sees 0), then the third and later steps start nothing. The wait text is logged once, and the next UTC day it runs.
  - One errored run in history plus one here → the third step waits, and no run is counted twice.
  - Claimable stops with end lines are still not counted.
  - A memo hit makes no config call, no count read and no reserve, old-set or history read, and is not extended.
  - A v4 set makes no call at all, `screeningState` included, and is remembered.
- **selfimprove.test.ts:**
  - The budget early-return test is rebuilt without calling `screeningStep` directly, which the memo hit now blocks. It times the windows so that screening's has expired while the re-judge's and the budget's have not.
  - A new tick test: with 2 cycle runs stopped today, the tick passes both early returns. With screening known none, the second tick makes no `bench-task-counts` call and one config read less than the first.

### Mutation checks

Each was restored afterwards:
- Removing the memo-hit return fails the two memo tests.
- Removing `endlessToday` from the limit fails the bench-end test.

### Commands and output

- `cd evolve/runner && node --test --experimental-strip-types screen.test.ts selfimprove.test.ts`: tests 153, pass 153, fail 0.
- `node --test --experimental-strip-types *.test.ts`: tests 838, pass 838, fail 0.

### Pinned text changed

`SCREENING_TEXTS.wait` is now a constant string instead of a function. Its text is the same as before for n = 2.
