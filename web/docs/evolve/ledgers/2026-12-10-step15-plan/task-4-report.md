# Task 4 report: screening under a step's frozen rules, selection helpers (S15-R4, R10)

Status: DONE (with the interpretation notes below)
Branch: s15-t4 (worktree /home/luca/AXION-s15-t4), one commit fbbdd995 on 02b8b22b.

## What changed

- `evolve/runner/steps/select.ts` (new; in PINNED): `batchAState`, `pickA` (inclusive bounds), `v6Candidate` (rank by |rate - 0.5|; ties within 1e-9
  go to `prev` first, then `seedOrder`'s order; an id in both lists counts once as prev's; takes `trainSize`). Pure, no logging.
- `evolve/runner/screen.ts`:
  - New types `StepScreening` (as in the brief), `ScreeningOptions = { steps?: boolean; root?: string }`, and a new `ScreeningState` variant
    `{ kind: 'step'; number; rulesSha256; base; screening; seconds | null; secondsToday | null }`.
  - `readState(fx, set, o)`: when `o.steps === true`, it asks `stepState()`. A step that is `frozen` and has rules with a `pool` object governs. Its rules
    are re-parsed with the host `parseStepRules`, and a failure throws, which gives the fixed `unread` line. Otherwise the step 14 path runs, byte for byte.
  - The governing path (`stepReadState`) works in this order:
    1. `checkPins(codePins, root)`. Any difference (empty pins included) gives `refused`/`pins`.
    2. `checkPool(rules, root)`. A difference gives `refused`/`pool`. As a guard, `fx.benchReserve()` (the file runBench will use) must also have
       the rules' reserve version and base and hold every pool id in its train split. Otherwise it is `refused`/`pool`.
    3. Batch A counts come from `benchTaskCounts({.., step: {number, batch: 'A', includeUnstamped: countEarlierScreen}})`.
    4. If no batch A task is open, `pickA` runs, then the batch B counts (`includeUnstamped: false`). Each picked task with fewer than `batchBResults`
       results is open.
    5. The chunk takes the fewest results first, ties in pool (sorted) order, at most 8.
    6. Result: no open chunk gives `done`. Otherwise `seconds >= capMin*60` gives `capped`, `secondsToday >= dailyCapMin*60` gives `daily-cap`, and
       anything else gives `open`.
  - `step()`:
    - A `refused` state writes one F2 event per UTC day per kind (in memory) with `{summary: {refused: 'pins'|'pool'}, textMd: null}`, plus one fixed
      log line a day, and runs nothing.
    - A failed event write is retried at the next read; its text is never logged.
    - `capped`, `daily-cap` and `done` each get one fixed line a day.
    - `open` runs the chunk through the unchanged S7-R12, holdDay and active-strategy path. `runBench` gets `purpose: 'screen'`,
      `source: 'reserve'`, `tasks: chunk` and `step: {number, rulesSha256, batch}`.
  - The root defaults to the installed tree (`new URL('../..', import.meta.url)`); tests pass a temp tree.
- `selfimprove.ts` (small change): `populationTick` takes `steps` (`config.steps === true` from `selfImproveTick`'s config) and calls
  `screeningStep(fx, set, { steps })`.
- Counting by batch (the DB):
  - `server/src/evolve-loop/store.ts` `benchTaskCounts(db, tenant, q, now = Date.now())` takes an optional
    `q.step = {number, batch, includeUnstamped}`.
  - Counts: train runs that are done or stopped, on the base, with `(purpose = q.purpose and step_number = n and step_batch = batch)`, plus, when
    includeUnstamped, `(purpose = 'screen' and step_number is null)`.
  - `seconds` = sum of engineer_seconds of every run stamped with the step (any base, batch or state). `secondsToday` = the same for runs started in
    the UTC day of `now`.
  - Without `step` the code path and answer are step 13's (the old branch is unchanged text).
  - `server/src/cli/evolve-missions.ts`: `TaskCountsIn` gains the optional strict `step`; `now` comes from `io.now`; the header doc is updated.
- Runner wrapper:
  - `loop.ts` `MissionCli.benchTaskCounts` gains the optional `step` and an optional `secondsToday` in the answer.
  - `effects.ts` sends `step` only when given and then requires `secondsToday` to be a natural number. Without `step` the body and answer are step 13's.

## Tests

- Runner, full suite `node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 887 of 887 pass. That covers screen.test.ts (23: the 15
  existing ones unchanged plus 8 new), steps/select.test.ts (3), selfimprove.test.ts, and a new effects.test.ts case for the wrapper.
- `cd server && npx tsc --noEmit -p .`: clean.
- New server test `server/test/evolve15-screen-counts.test.ts` (5 cases: batch A with and without unstamped runs, batch B stamped only, the UTC-day
  bounds, other steps and bases, step-13 identity without the filter, strict input). Written, NOT run, as instructed.
- The screen step tests cover these cases:
  - 26-task pool; batch A opens with the stamp in benchStart.
  - 6 of 6 the same stops; 5 of 6 goes on to 9; fewest first; at most 8.
  - countEarlierScreen true and false.
  - Batch B waits for A, takes only the picked tasks, counts only B runs, and then reaches done.
  - capMin (A and B both count; unstamped runs never count) and dailyCapMin, at and just under each cap.
  - Pins mismatch: no count read, one event a day and another the next day; empty pins; a pool hash mismatch; a reserve of another version;
    an event write that throws.
  - Without a governing step (no step, a draft, frozen with no rules, or steps not reported), a v5 set with a version-4 reserve is off.
  - Rules that do not parse, and a counts read that throws, both give the fixed unread line.
- All fixtures are synthetic t9xx ids in a temp tree. No test reads evolve/bench/*.json.

## Decisions and concerns for the controller

1. The step 14 tests stay unchanged and still assert "no CLI call at all" for a v5 set with a v4 reserve. That forced the steps flag to come from the
   caller's config (the tick already holds it) instead of a `config()` call inside screen.ts. `screeningStep`/`screeningState` without
   `{steps: true}` never ask step-state.
2. `cli.ts` (`axion-evolve population`) still calls `screeningState(fx, set)` without options, so it shows step 14's state, which is off for v5/v4.
   It prints no step line; a population line for the step was out of scope.
3. The refusal event's "once a UTC day" is in memory, so a runner restart can write a second event that day. Events carry no text (`textMd: null`).
4. The "all the same" early stop is judged from counts: `n >= earlyStopSame && (s === 0 || s === n)`; `full` (n >= maxResults) wins over it.
5. Both caps sum `engineer_seconds` from the run rows. A running run counts what bench-end has written (normally 0 until it ends), so a cap never cuts a
   running chunk, as in step 13.
6. The pool order for the chunk tie-break is the sorted pool ids (resolvePool's order), not the reserve file order.
7. Pre-existing and not mine: an ad-hoc strict tsc over effects.test.ts reports one TS2345 at line ~1950 (the step-train-runs test from Task 2).

## Fix round 1 (commit 43d54405)

- **C1, the server (step branch only; the answer without `step` is still step 13's):**
  - Each run stamped with the step counts as `greatest(run engineer_seconds, sum of its evolve_bench_results engineer_seconds)`, in both `seconds`
    and `secondsToday`.
  - The answer adds `running: [{id, startedAt, seconds, solved, total}]`: the step's stamped runs still `running`. No task id.
  - The runner wrapper requires `running` with `step` and checks every field (RUN_ID_RE, ISO start, natural numbers, solved <= total).
- **C1, the runner:**
  - **Start line.** A stamped run's start line in runner-history now has
    `stepRun: {number, batch, tasks, capSeconds}` (bench.ts). Its budget is tasks x capSeconds.
  - **Running runs.** `stepReadState` counts each running run as `max(its seconds, budget)` toward both caps. The budget comes from its start
    line, or 8 tasks at today's cap when there is none. The state becomes `busy`, and no new chunk starts.
  - **Orphans.** An orphan is a run that started before this process first read the step, or is older than 2 x its budget. `screeningStep`
    ends it `stopped` at its budget through the existing `bench-end`, and appends the end line, which S7-R12 counts. `population` never ends a run.
  - **No new CLI command.** The startup sweep (`closeLeftoverBenchRuns`, the existing M14 path) now also ends a stamped run at its budget,
    taken from the start line's `stepRun`. Unstamped runs keep their recorded seconds.
- **I1:**
  - room = min(capMin*60 - used, dailyCapMin*60 - usedToday). per = benchCapMs(effectiveLimits(config.settings)), which means one `config` call in
    the step path.
  - The chunk is the first floor(room / per) of the fewest-first list, capped at 8. When nothing fits, the state is `capped` if the total room is
    below one task's cap, else `daily-cap`.
  - A run counts to the UTC day it started. The header and the store doc both say so.
- **M1:**
  - The CLI refuses `{batch: 'B', includeUnstamped: true}` (exit 2), and the SQL also ties the unstamped branch to batch A.
  - The test title is corrected, and the test now covers `true` too.
- **M2:**
  - The F2 refusal marker is `<stepsDir>/<n>/screening-refused-<pins|pool|rules>`: mode 600, in a 700 directory, holding the UTC date.
  - The in-memory marker is kept as well.
  - The marker is written only after the event write succeeds.
  - The default `stepsDir` is `<runner root>/steps`, as in command.ts.
- **M3:**
  - The "never disagree" comment is corrected.
  - `axion-evolve population` passes `cfg.steps` and prints one line for a step:
    `screening: step <n> on <base12>: <batch X open, next chunk k tasks | done | busy | capped | daily-cap | refused (r)> (u of 600 engineer-minutes, d of 240 today)`.
    It has counts only, and no minutes on a refusal.
- **M4:**
  - Before anything is read, the runner recomputes `rulesSha256(parsed rules)` with the host canonicalJson and compares it with the frozen sha256
    it stamps.
  - A mismatch gives `refused`/`rules`, with its own F2 event (`{refused: 'rules'}`) and a fixed line.
- **M5, new tests:**
  - pickA: 5/6 and 2/9 in, 1/6 and 8/9 out.
  - Room 239 gives 7 tasks; room 29 gives daily-cap; exactly 30 gives 1 task; 600*60 - 1 gives capped; 90 minutes left gives 3 tasks.
  - The results' sum beats the row.
  - A run that started at 23:50 the day before counts to that day.
  - A restart-left run is counted at its budget, blocks, and is ended. A run of this process blocks but is not ended until it is older than
    2 x its budget.
  - The startup sweep ends a stamped run at its budget.
  - Restart loop: 40 processes, every chunk cut off by a restart, alternately with and without the startup sweep. Charged total = 600 min exactly,
    and every UTC day <= 240. Real spend <= charged, and every cut-off run is ended.
  - The refusal marker survives a restart (no second event that day).
  - The rules-hash refusal.
  - The population step line (cli.test.ts).
  - Server: a running stamped run whose results count toward the seconds, listed in `running`; then ended at its budget; B with
    includeUnstamped true is exit 2.
- **Verification:**
  - Runner suite: 893 of 893 pass.
  - `server npx tsc --noEmit -p .`: clean.
  - DB tests for the controller to run: `server/test/evolve15-screen-counts.test.ts`. It was changed in this round, and it is the only DB test file
    touched. Also run `evolve13-screen.test.ts` as a regression check of the step 13 answer.
- **Notes:**
  - A cut-off run is charged its whole budget (tasks x cap), not what it really spent. That fails closed: on a restart, some cap minutes go unused.
  - A step run whose bench-end threw in this process blocks screening until it is older than 2 x its budget. Then the step ends it.

## Fix round 2

- **N1 (bench.ts `benchRun`; step-stamped runs only):**
  - **The charge.** A run with `o.step` keeps its task in flight. Every exit that ends the run without that task's result charges the task to
    `totals.seconds` first. Those exits:
    - a stop: SIGTERM, quota, a claimable mission or a waiting approve while the Guard is busy;
    - an error: Guard error or stayed busy, infra failure, container not confirmed gone, commit or diff failure, typecheck not run;
    - a refused bench-result;
    - a throw.
  - **The amount.** If the engineer call returned normally, the charge is its measured seconds. `runTask` sets a meter right after its
    quota, container, stopping and infra checks. Otherwise (a call cut off by SIGTERM, a quota, a container not confirmed gone, an infra
    failure, a stop before the engineer), the charge is the host ceiling: `STEP_TASK_CEILING_SECONDS` = `CAPS.engineerMs / 1000` = 1800.
  - **Where it lands.** `totals.seconds` feeds both the bench-end `engineerSeconds` and the end line's `seconds` in runner-history.
  - **Non-step runs.** They charge nothing extra, so they are unchanged from step 14. A test pins the same Guard error and the same SIGTERM at 0.
- **N2.** `stepReadState` sizes `fit` with `STEP_TASK_CEILING_SECONDS`. It no longer reads `config` at all.
- **N3.** `stepRunBudget(unknown)` validates `tasks` (an integer, 1..8, `STEP_CHUNK_TASKS_MAX`) and `capSeconds` (an integer, 1..ceiling). A missing,
  unreadable or malformed start line is charged at 8 x ceiling, and then ended. This holds in both screen.ts and `closeLeftoverBenchRuns`.
  `STEP_CHUNK_TASKS_MAX` is tested equal to `SCREENING.chunkMax`.
- **N5.** `endOrphans` appends the `stopped` line only when runner-history has no end line for that run yet.
- **N4.** Accepted; documented in the screen.ts header.
- **Tests:**
  - A Guard error after a full call charges the measured seconds. A step 14 run in the same case charges 0.
  - A claimable-mission stop while the Guard is busy charges the measured seconds, and the next read sees them.
  - SIGTERM during the engineer call charges the ceiling; a step 14 run charges 0.
  - A commit that throws on task 2 counts task 1 once plus task 2's measured seconds.
  - N2: a 10-minute setting still sizes the chunk at the ceiling (7 tasks for room 239), and the step state makes no `config` call.
  - N3: six malformed `stepRun` shapes are each charged 8 x ceiling and ended, by screening and by the sweep.
  - N5: three busy reads with bench-end refused write one end line.
  - A loop of 90 processes. In it, a Guard error, a SIGTERM and a restart hang each occur, with and without the sweep. Every mode is asserted to have
    run. Charged = 600 min exactly, every UTC day <= 240, spent <= charged, and every run is ended.
- **Verification:**
  - Runner suite: 901 of 901 pass.
  - `server npx tsc --noEmit -p .`: clean.
  - No server files were touched in this round. The DB tests from round 1 still stand: `server/test/evolve15-screen-counts.test.ts` and
    `evolve13-screen.test.ts`.
