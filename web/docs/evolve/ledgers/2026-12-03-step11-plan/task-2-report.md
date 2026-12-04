# Task 2 report: approve waits, the runner yields (S11-R2)

Commit f1daab4c "evolve(11): S11-R2 approve waits for the runner (marker, tick and bench yield; not a counted stop)".

## Implemented
- config.ts: `RunnerPaths.approveWaiting` (`<root>/APPROVE-WAITING`), `TIMING.approvePollMs` 5 s, `approveNoteMs` 5 min, `approveMarkerMaxMs` 3 h.
- effects.ts: `parseApproveMarker` (validates mission id, pid, `since`; pid liveness via `process.kill(pid, 0)`, EPERM = alive; older than 3 h or more than 5 min in the future = no); `approveWaiting()` (null and removes the file when it does not count), `markApproveWaiting` (tmp + rename, mode 0600), `clearApproveWaiting(pid)` (only a file naming that pid).
- loop.ts: three new `RunnerEffects` methods; `tickBody` yields right after the PAUSED and quota checks: `{ kind: 'halted', reason: 'an approve of M-x is waiting' }` before any claim/idea/cycle; `approve(fx, id, o?: { waitMs?: number })` waits for the lock (poll 5 s via `fx.sleep`, one log line at start and every 5 min, stop signal ends it), writes the marker before waiting and removes it in a `finally` as soon as the wait ends. `waitMs` absent/0 = old behavior (exit 4, no marker). Timeout: exit 4 "the runner lock is still held; waited N min; nothing changed, the change stays held". Rest of approve untouched.
- bench.ts: `APPROVE_WAITING = 'an approve is waiting'`; `benchStopReason` returns `an approve is waiting: the runner yields the lock to it` (no mission, no task id; applies also when the day cap is reached). Stop line stays "stopped before task i of n: ...".
- oneoff.ts: `stoppedToday` skips cycle-purpose stops containing `APPROVE_WAITING`, mirroring S10-R7.
- cli.ts: `approve <mission> [--wait <minutes>]` (whole minutes 0..240, either side of the id, default 60 applied in `main`); parse result adds `waitMin` only when given. On the first SIGINT/SIGTERM of an approve the marker is cleared at once.

## Tests (RED/GREEN)
- Written after the implementation (not strictly red-first); sanity mutation: disabling the tick check made the new tick test fail (restored).
- New tests: loop.test.ts (3: no-wait exit 4; lock freed after polls with marker visible and gone; never freed -> "waited 12 min", marker removed, history unchanged, no mission writes, stop signal; tick yield before any claim, no deploy/approval), bench.test.ts (stop between tasks, "task i of n", no task id/mission, not started at the start, not hidden by the day cap), selfimprove.test.ts (`stoppedToday`: approve-stop + other stop = 1; aa keeps counting), effects.test.ts (mode 0600, live pid, dead pid / 4 h / unparsable / malformed removed, 2.9 h counts, clear only own pid), cli.test.ts (parse `--wait 0`, `240`, `241` etc.).
- Command: `cd evolve/runner && node --test --experimental-strip-types *.test.ts` -> 753 tests, 753 pass, 0 fail.

## Files changed
evolve/runner/{bench,cli,config,effects,loop,oneoff}.ts; evolve/runner/{bench,cli,effects,loop,selfimprove}.test.ts. Test fakes in loop/cli/bench/selfimprove tests got the three new effect methods.

## Concerns
- The existing `axion-evolve approve` CLI now waits up to 60 min by default (as ruled); in the CLI stop-signal test the fake effects have no marker file, fine.
- Pid reuse could keep a dead approve's marker "live" for up to 3 h (accepted by S11-R2's definition).
- Task 4 adds the replay after the held checks in `approve`; the lock wait is a block before `try` and does not touch the rest.
