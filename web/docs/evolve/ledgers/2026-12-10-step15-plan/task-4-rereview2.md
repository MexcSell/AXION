# Task 4 re-review 2: fix round 2 (b84e9e74)

**Scope.** N1 (Critical), N2, N3 and N5 of task-4-rereview.md, read against these sources:
- the rulings "Ruling (T4 N1)" and "Ruling (T4 N4)" and the instruction "Task 4 fix round 2:" in progress.md;
- the "Fix round 2" section of task-4-report.md.

**Read.**
- review-task4-fix2.diff. Its +/- lines are identical to `git diff 43d54405 b84e9e74`. The worktree is clean at b84e9e74, which is what the tests
  ran on.
- effects.ts `readHistory`. It never throws (an unreadable file gives `[]`, a torn line is skipped) and keeps `stepRun` as raw JSON, so N3's
  validation sees whatever is on disk.
- Every `runBench(` caller outside the tests, in rejudge, selfimprove, oneoff, cli, popcycle and screen. Only screen.ts:385 passes `step`.
- The removed lines of the test diff. Only fakes were widened (Guard `busy`, `sigtermAt`, `commitThrows`, `benchEndRefuses`, `settings`, a mutable
  `stopping`). No round 1 assertion was removed or weakened.
- In the worktree /home/luca/AXION-s15-t4: bench.ts (`stepRunBudget`, `closeLeftoverBenchRuns`, `runBench`, `benchRun`, `runTask`,
  `guardTestWaiting`, `benchCapMs`); screen.ts (`stepReadState`, `endOrphans`, `screeningStep`); cli.ts (the signal handler); config.ts `CAPS`;
  the server's bench-end zod (`engineerSeconds` is any int from 0 to 2^31-1, so a ceiling charge is never refused).
- The new tests.

**Ran.** `node --test --experimental-strip-types bench.test.ts screen.test.ts cli.test.ts`: 116 of 116 pass. No vitest, no DB, no edits.

## Findings

| Finding | Verdict | Evidence |
|---|---|---|
| N1 (Critical): the in-flight task is uncharged on a stop, error or throw | ✅ as ruled | Every exit of benchRun is enumerated below. Each one that ends a stamped run with a task in flight calls `chargeInflight()` before `end()`, exactly once. `chargeInflight` sets `inflight.m = null`, so a later fall-through into the outer `catch` charges nothing again. On the success path, `inflight.m = null` is set *before* `totals.seconds += r.engineerSeconds`, so a throw from the later `hist` cannot double-count. Without `step`, totals are untouched (see the step 14 section). |
| N2: `per` is read twice | ✅ | `stepReadState` sizes the chunk with `per = STEP_TASK_CEILING_SECONDS` (1800) and no longer reads `config` (the `effectiveLimits` and `benchCapMs` imports are gone). `benchCapMs` returns at most `CAPS.engineerMs`, so a settings change between the read and runBench cannot make a task's cap larger than the size the chunk was planned with. The test pins a 10-minute setting: 7 tasks for room 239, and no `config` call. |
| N3: the missing-start-line fallback and an unvalidated `stepRun` | ✅ | `stepRunBudget(unknown)` accepts only a non-null, non-array object with integer `tasks` in 1..8 and integer `capSeconds` in 1..1800. Anything else is charged 8 x 1800 = 14400. That is finite, never NaN, and never below a real chunk's worst case. Every legitimate line passes: `tasks` = the chunk length (1..8, since only screen.ts passes `step` and slices to `chunkMax`); `capSeconds` = round(benchCapMs/1000), which is in 60..1800. screen.ts and closeLeftoverBenchRuns both test `stepRun !== undefined` and call the same function, and `undefined` (no start line) gives the ceiling budget. A malformed line cannot block forever: an orphan from an earlier process (`at < firstRead`) is ended at the next busy read; otherwise it is ended once older than 2 x 14400 s, which is finite. bench-end then gets a finite int and succeeds. The six malformed shapes (`'five'`, NaN, 0, 99999, 9, null) are tested by both screening and the sweep. |
| N5: endOrphans appends a duplicate end line | ✅ | After bench-end, `endOrphans` re-reads history and appends `stopped` only when the run has no end line yet (`task === undefined`, outcome not `start` or `progress`). An unreadable history gives `[]`, so the line is appended: that only adds an extra line, so it fails toward over-counting. A throw is caught as before. If the line is lost, the startup sweep later closes the run. closeLeftoverBenchRuns already excludes runs that have an end line, so it is unaffected. Test: 3 busy reads with bench-end refused, 3 bench-end tries, 1 end line. |

## Exit paths of benchRun

**Before the start line (lines 421 to 462).** These are the secrets, the purpose and source checks, the task set or reserve, the subset, the manual
count, `config`, `benchStopReason` and the deadline. They return before any start line or run row exists, and no engineer has run, so nothing is
charged and none is needed. A throw here goes to `runBench`'s catch, still with no row.

**From the start line to bench-start (492 to 510).**
- A throw from `hist(start)` or `onStart` goes to `runBench`'s catch with no row.
- If bench-start is refused or throws, an `error` end line is written and the function returns. No engineer has run and `inflight.m` is null.

**Inside the task loop (512 to 556).**

| Line | Exit | In flight? | Charge |
|---|---|---|---|
| 514 | deadline `end('stopped')` | none (`inflight.m` is null at the loop top: initially, after each result at 529, and at the race return) | 0 (correct) |
| 516 | `benchStopReason` gives `end('stopped')`; a throw from it goes to `catch` | none | 0 (correct) |
| 518 to 520 | runTask throws (`benchPrepare`, `engineer`, `writeQuotaPause`, `importObjects`, `typecheck`, `benchJudgeCommit`, `setRef`, `guardTest`), or the `finally`'s catch handler throws | yes | the outer `catch` charges it: measured seconds if the meter was set, else 1800 |
| 524 | `a.kind === 'stop'` (quota, SIGTERM via `fx.stopping()`, the busy-Guard stop at 654, a claimable mission or a waiting approve) | yes | `chargeInflight()`, then `end` (which never throws), then return |
| 525 | `a.kind === 'error'` (`containerAlive`, infra, commit or diff, typecheck not run, Guard error or stayed busy) | yes | the same as line 524 |
| 527 | `benchResult` throws | yes | the outer `catch` charges the measured seconds. The meter is always set on a `result` answer: every `result` return is at or after line 591. If the server did record the result, it counts the greater of row and results, never their sum, so there is no double count. |
| 528 | bench-result refused | yes | `chargeInflight()`, then `end` |
| 529 to 535 | the result is recorded: `inflight.m = null`, *then* `totals += secs`. A later `hist` throw goes to `catch`. | no | `chargeInflight` does nothing; the task is counted once |
| 541 and 542 | raced-out `end`, and a failed `end` (an `error` return; the row stays `running` and is charged at its budget) | no | 0 extra (correct) |
| 547 | `end('done')`, and a failed `end` (`error`; the row stays running) | no | 0 extra (correct) |
| 549 to 553 | outer `catch` | maybe | `chargeInflight()` (idempotent), then `end('error')` |
| 554 | `finally` `benchRemove(run)` with `.catch` | n/a | n/a |

**Signals.** On the first SIGTERM or SIGINT, cli.ts sets `stopping`, calls `ac.abort()` and calls `killWorkers()`, which removes the Workshop
container. The engineer call returns, and runTask exits at `containerAlive` (error) or `fx.stopping()` (stop). Both checks come before line 591, so
the meter is still null and the task is charged the ceiling. A second signal calls `process.exit(130)` without `end`. So does the service's SIGKILL
after 90 s. In both cases the row stays `running` and the round 1 budget path covers it (the start line's `stepRun`, with the sweep or the screening
orphan rule).

**The meter cannot be set before the call's seconds are known.** There is exactly one write, `c.meter.seconds = secs` at line 591. `secs` is computed
at 584 from the returned call. The write comes after the quota, `containerAlive`, `stopping` and infra checks and before the first `result` return,
which is at 592. `benchRun` creates a fresh `{seconds: null}` per task (518) and passes the same object, so a stale value from an earlier task cannot
carry over.

## Step 14 and non-step behaviour

Byte for byte unchanged:
- `chargeInflight` is gated on `o.step`, so without it `totals` and the bench-end payload are exactly as before. The meter object is allocated and
  written, but nothing reads it.
- The start line still adds `stepRun` only with `o.step`.
- closeLeftoverBenchRuns changes `e.stepRun` (truthy) to `e.stepRun !== undefined`. Lines without `step` never carry the key, so they get the same
  budget-less path as before.
- screen.ts's non-step `readState` branch is untouched (it still reads `config`).
- Tests pin a Guard error and a SIGTERM on the unstamped path at `engineerSeconds` 0, as in step 14.

## The bound, re-derived

**Sizing.** `fit = floor(min(totalRoom, dayRoom) / 1800)` with `per` fixed at the ceiling, and each task runs at `benchCapMs(lim)`, which is at
most 1800.

**Charging, for a run that ends normally.**
- Each finished task: its measured wall seconds.
- The task in flight: its measured seconds, or 1800 when the call did not return normally. A call that did not return normally is one that was cut
  off, so its real spend is at most its cap, which is at most 1800.
- A task that never started: 0. It also spent 0.

**Charging, for a run that never ends.** It is charged `max(row, budget)` until something ends it at that budget. That covers a hard kill, a second
signal, and a bench-end that fails.

**So, per run:** charged >= real engineer spend, up to the N4 kill overhead. The server counts the greater of the row and the results sum; the row
includes the in-flight charge, so the row is the greater.

**Per day and in total.** Every chunk starts only when room >= 1800 x its task count, measured against the charged sums. Each sum includes every
earlier run in full, by start day on both sides. So:
- total real spend <= 600 min, plus at most the kill overhead (N4, accepted by ruling) of the last chunk's tasks;
- the same holds for each UTC start day against 240 min.

Once over, the next read answers `capped` or `daily-cap`, so the overshoot does not compound.

**Answer.** Nothing in this round, or in the paths it touches, lets real spend pass 600 total or 240 per UTC day, beyond the N4 margin the ruling
accepted. The stop-exemptions of S7-R12 no longer hide spend, because every stop now charges its task.

**Residual assumptions, all pre-existing and not new.**
- The measured seconds rely on `fx.now()` not stepping backward during a call. A clock step gives `max(0, ...)`, exactly as for every task result
  since step 4.
- A container that survives the kill is not shown to be bounded. Its spend is outside any ledger, and that is not new.
  - **What happens.** The runner-side timer in workshop.ts `cliRun` stops waiting at `capMs`, kills the container, then runs `docker rm -f` and
    `ensureGone`. When both fail, the outcome is `containerAlive`, and the task is charged the ceiling.
  - **What I could not verify.** Nothing I read limits the CLI inside a container that survived the kill. Only a later `killWorkers`, the startup
    `sweep()`, or the next `rm -f` of the same name removes it.
  - **Scope.** This needs a docker failure. It applies to every bench and to real changes, unchanged since step 4. It is outside this fix and noted
    only.

## New findings

**Critical: none. Important: none.**

**Minor.**
- **m1 (test gap).** Two stamped-run exits have no test: a refused bench-result (line 528), and a throw from `benchPrepare` before the engineer
  (charged 1800, as the ruling's over-charge). Both are correct by inspection: they use the same `chargeInflight` as the tested paths. Optional.
- **m2 (accepted cost, by ruling).** A failure before the engineer, such as `benchPrepare` throwing, charges a full 1800 for zero spend. This is the
  ruled fail-closed cost of at most one task cap per interrupted chunk. Noted only.

## Verdict

N1, N2, N3 and N5 are fixed correctly and as ruled:
- every exit charges a stamped run's in-flight task exactly once;
- non-step runs are unchanged;
- the meter is set only after the call's seconds are known;
- a malformed start line is bounded and cannot block forever.

The fix adds no defect in the lines it touches. The step caps hold as "at most", up to the accepted N4 margin.

Task 4 can be closed.
