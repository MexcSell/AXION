# Task 4 re-review: fix round 1 (43d54405)

Scope: the findings of task-4-review.md (C1, I1, M1 to M5), read against the controller rulings (T4 C1, T4 I1) and the implementer's fix notes.
Read: review-task4-fix1.diff, and in worktree /home/luca/AXION-s15-t4: screen.ts, bench.ts (closeLeftoverBenchRuns, benchRun, runTask,
guardTestWaiting, benchCapMs), oneoff.ts stoppedToday, effects.ts (benchTaskCounts wrapper, readHistory/trimHistory, lock, sweep), loop.ts
(startup, tick lock), cli.ts (population, self-improve --now, bench), store.ts benchTaskCounts, evolve-missions.ts TaskCountsIn, server steps.ts
(rulesSha256), the shared and host canonicalJson, guard/effects.ts acquireLock, and axion-evolve.service.
Ran: `node --test --experimental-strip-types screen.test.ts bench.test.ts cli.test.ts steps/select.test.ts`: 111/111 pass. No vitest, no DB, no edits.

## Findings

| Finding | Verdict | Evidence |
|---|---|---|
| C1 restart leaves a stamped run uncounted | ✅ as ruled | Server: each stamped run counts as greatest(row, sum of its result seconds) in both sums, and `running` lists the step's stamped running runs. Runner: a running run counts at max(its seconds, tasks x capSeconds) toward both caps and gives `busy`, so no chunk starts. An orphan is ended `stopped` at that budget through bench-end, with an end line. The startup sweep does the same from the start line's `stepRun`. If bench-end fails, the run stays `running`, so screening stays busy (fail closed). The restart-loop test charges exactly 600, keeps every day at or below 240, and charges at least what was spent. See N1 for a path the ruling does not cover. |
| I1 a chunk can overshoot either cap | ✅ as ruled | fit = floor(min(total room, day room) / per), and the chunk is sliced to fit. When nothing fits, the answer is `capped` (total room below one task's cap) or `daily-cap`. Day attribution is by start day, documented in the screen.ts header and the store.ts doc. The tests cover 239, 29, exactly 30, 600*60-1 and 90 minutes. See N2 and N3 for the leftover margins. |
| M1 batch B may count unstamped runs | ✅ | The zod `.refine` gives exit 2 for B with includeUnstamped=true. The SQL also has `$5 = 'A' and ...`. The fake asserts that the runner never asks for it. The server test covers `true` (the controller's DB run passed). |
| M2 the refusal event is deduped in memory only | ✅ | Marker `<stepsDir>/<n>/screening-refused-<pins\|pool\|rules>`. It is written only after the event write succeeds, with mkdir 0o700 plus chmod and file 0o600 plus chmod, so the modes hold even when the file or directory already existed. The default stepsDir is `<runner root>/steps`, the same as steps/command.ts and the `step` CLI. The scrubber reads only `*.json` in step directories, so the marker never enters the forbidden set. The test checks the content, both modes, no second event after a restart, and one event the next day. |
| M3 population is silent while a step screens | ✅ | cli.ts passes `cfg.steps`. The step line is counts only, with no minutes on a refusal. The "never disagree" comment is replaced by an accurate one: population can show `busy` for a live chunk and never ends a run. `population` sets `firstRead` in its own process, but no step path writes anything. The test covers only the refused line (Minor gap). |
| M4 rules hash not checked | ✅ | `rulesSha256(parseStepRules(raw)) === s.rules.sha256`, using the host canonicalJson (steps/rules.ts imports it from stepcli.ts). It is identical, line for line, to the shared one the server's freeze uses. The server hashes the parsed object at freeze. Hashing the re-parsed object instead of the raw one is equivalent: every level is exact-keyed (`exact`), and values pass through with no coercion. A mismatch gives `refused`/`rules`, its own F2 event and a fixed line, with no count read before it. |
| M5 test gaps | ✅ | pickA now tests 5/6 and 2/9 in, 1/6 and 8/9 out. New tests cover room sizes, the results sum beating the row, the 23:50 start, an orphan at budget, the same-process 2x rule, a missing start line, the startup sweep, the restart loop, the marker across a restart, the rules hash, and the population line. |

## The bound, re-derived

The invariant: every chunk is sized so that tasks x per <= the room at sizing time, and its later charge is at least tasks x cap whenever it does
not end normally. Under that invariant, the sum per start day stays at or below 240 and the total at or below 600. Checked against what you asked:

- **Hard restart or crash mid-chunk, with or without the startup sweep.** Covered. The start line comes before bench-start (runBench awaits
  `hist(start)` first), so a server row never exists without its start line. The sweep ends the run at its budget. Without the sweep, screening
  sees it as `running`, charges it at its budget, answers `busy`, and ends it as an orphan.
- **A failed bench-end (in the run, the sweep or endOrphans).** The row stays `running`, so it is charged at its budget and screening is busy.
  The cost is a stuck step until bench-end works again, which fails closed.
- **A UTC midnight.** By start day on both sides: the server's secondsToday and the runner's addition for a running run both use the start day.
  A run started yesterday adds nothing to today. A chunk started at 23:50 was sized within yesterday's room.
- **A concurrent process.** `self-improve --now` and `bench` take the runner lock, and the daemon's tick, including runBench, runs under it.
  acquireLock never takes over a lock held by a live pid of the same boot. So a run that started before this process's first read is never alive,
  and the "started before first read" heuristic cannot end a live run. The 2x-budget rule applies only to this process's own runs, which run inside
  its own awaited tick, so a run seen still `running` is one whose bench-end threw. `population` takes no lock but never ends a run and writes
  nothing. Even if a live run were ended, bench-result and bench-end on a non-running row are refused (`run_not_running`), so the row keeps its
  budget charge.
- **The container of a killed runner.** `KillMode=process` leaves it running, but startup's `fx.sweep()` removes `axion-workshop-*` containers
  before `closeLeftoverBenchRuns`.
- **Is the start line trustworthy?** Its `stepRun` is written by runBench from the same `lim` it passes to runTask (`capMs: benchCapMs(lim)`), so
  tasks x capSeconds is the run's real worst case. On a missing or unreadable start line, see N3.

**Answer: not strictly at most.** N1 below lets real spend pass both caps with no fixed bound. N2 and N3 are small margins.

## New findings

### Critical

**N1. A stamped chunk that ends `stopped` or `error` after its current task's engineer ran charges that task nothing, and some of these stops are
exempt from S7-R12, so the hidden spend has no fixed bound.** This is adjacent code that the fix did not touch, but it is the graceful-restart and
failure half of C1 ("counted correctly across a runner restart"), and the fix's header now claims "at most".
- In `benchRun` (bench.ts), the `a.kind === 'stop'` and `a.kind === 'error'` branches and the outer `catch` call `end()` with `totals.seconds`
  before the current task's seconds are added. `runTask` returns no seconds on any of those exits:
  - `fx.stopping()` (SIGTERM; the service allows 90 s);
  - quota;
  - `containerAlive`;
  - infra failures;
  - commit or diff failures;
  - a typecheck that did not run;
  - Guard `error` or "stayed busy";
  - `guardTestWaiting`'s `stop`.

  Every one of these comes after a full engineer call of up to `per` seconds.
- bench-end succeeds, the row is `stopped` or `error`, and it is no longer `running`. So neither max(row, results) nor the budget rule sees the
  lost task.
- How far it reaches:
  - Ordinary stops and errors count toward S7-R12 (2 a UTC day), so they hide up to about 2 x 30 min a day.
  - `guardTestWaiting` returns `stop` with `benchStopReason`'s text when a mission becomes claimable or an approve waits while the Guard is busy at
    the judge step. stoppedToday exempts exactly those phrases for `screen` (CYCLE_PURPOSES includes it), so each occurrence hides up to one task
    cap with no daily limit.
  - Under a persistent failure after the engineer (for example, a Guard that errors), each day hides about 60 minutes while the recorded total
    stays near 0, so the 600 total is never reached.
- The tests miss it because the fake engineer always succeeds, the fake Guard always passes, and the restart loop models only a hard hang.
- Fix (step-stamped runs only, so step 14 does not change):
  - In benchRun, when `o.step` is set and a task exits by `stop`, `error` or a throw after its prepare, add that task's cap to `totals.seconds`
    before `end()`: `Math.round(benchCapMs(lim) / 1000)`, or the measured engineer seconds if runTask returns them, whichever is larger. This is
    fail closed: a stop before the engineer is charged too.
  - Tests: a stamped chunk whose Guard errors after the engineer, and one stopped by a claimable mission while the Guard is busy, both charge the
    task at its cap.

### Minor

**N2. `per` is read twice.** stepReadState sizes the chunk with `per` from its own `config` read, and runBench re-reads `config` for `lim`. If the
engineer-minutes or wall setting is raised between the two reads (a window of seconds), a chunk sized at the lower cap runs at the higher one.
- The worst case is 8 tasks at 30 min against a room sized at the lower cap.
- With the default setting (0, so the host 30 min), per is already the ceiling and nothing can happen.
- Fix: size `fit` with the host ceiling `CAPS.engineerMs`. benchCapMs never exceeds it, and it costs nothing at the default. Alternatively, pass
  the per used into runBench and have it refuse a larger `lim`.

**N3. The fallback for a missing start line is not strictly fail closed, and `stepRun` is used without validation.**
- `readHistory` returns `[]` when the file cannot be read, and `trimHistory` can drop old lines. A running run with no start line is charged
  8 x today's `per`. If the setting was lowered after the run started, it can be under-charged by up to 8 x (old cap - new cap).
- A malformed `stepRun` (a non-number `tasks` or `capSeconds`) gives a NaN budget. bench-end with NaN fails, so the run stays busy for good. That
  is closed, but stuck.
- Fix: fall back to `SCREENING.chunkMax x CAPS.engineerMs/1000`, and treat a `stepRun` that is not two natural numbers as missing, in both
  screen.ts and closeLeftoverBenchRuns.

**N4. Recorded task seconds can exceed `per` a little.** runTask's `secs` is the wall time of `fx.engineer`. That includes the leading `docker rm -f`
(up to 60 s), the kill at the cap, and up to 30 s of waiting. A full-room chunk can therefore record up to about 8 x (kill overhead) past a cap.
The next read then refuses, so nothing compounds. Document it, or subtract a fixed margin from the room.

**N5. endOrphans can append a second end line.** When bench-end answers `!ok` (refused) but the row is still listed `running`, each busy read
appends another `stopped` line for the same run. stoppedToday counts each one (fail closed), but this adds history noise. Not reachable unless the
server refuses on a `running` row.

## Step 14 and non-step behaviour

Unchanged:
- `closeLeftoverBenchRuns` changes only for start lines with `stepRun`; for all others the seconds, reason text and history line are as before.
- `bench-task-counts` without `step`: the query and the answer are untouched, and the wrapper returns `{tasks, seconds}` only.
- The screening path without a governing step is unchanged (readState falls through).

This agrees with the controller's evolve13-screen run, which passed.

## Out of scope

None beyond N1, which is reported above because it decides the cap question that was asked.

## Verdict

C1, I1 and M1 to M5 are fixed as ruled, and the fix adds no defect in the lines it touches. One new Critical remains: N1, in the untouched
stop/error paths of benchRun. Through them, real engineer spend can pass both caps without a fixed bound. Needs one more fix round, for N1 and
ideally N2 and N3, which are one-line changes. N4 and N5 are optional.
