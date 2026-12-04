### Spec Compliance

- ✅ Spec compliant. Checked against S11-R2 (design §3) and every global constraint listed for the task:
  - `--wait 0` / absent in `approve()` returns exit 4 at once, no marker, no sleep (loop.ts approve, `if (waitMs === 0) return`; test loop.test.ts "no wait: exit 4 as before"). The CLI default 60 min is applied in `main` (`c.waitMin ?? APPROVE_WAIT_DEFAULT_MIN`); parse accepts 0..240 whole minutes, rejects 241, -1, 1.5, x, missing value, duplicate `--wait`, missing id (cli.ts parseArgs, cli.test.ts).
  - Nothing changes before `fx.missions.approved(id)`: the wait is a block ahead of the old `try`; the rest of approve is untouched. Timeout returns exit 4 "waited N min ... change stays held"; test asserts history unchanged and `writes` empty.
  - Marker never authorizes: tickBody only returns `halted`; test asserts no claim/engineer/deploy/approved/export call and no writes.
  - Stale marker: `parseApproveMarker` ignores (and `approveWaiting()` removes) unparsable, malformed mission id, dead pid (ESRCH; EPERM = alive), `since` older than 3 h or more than 5 min ahead. Ctrl-C: `finally` in approve (stopping() ends the loop) plus an immediate clear in the CLI signal handler; `clearApproveWaiting(pid)` removes only a file naming that pid.
  - Bench: `benchStopReason` returns `an approve is waiting: ...` (no mission, no task id), placed before the claimable check and ahead of the day cap, so a capped day does not hide it; the stop line stays "stopped before task i of n". `stoppedToday` skips cycle-purpose stops containing `APPROVE_WAITING`; aa/repeat/other runs keep counting (selfimprove.test.ts).
  - Tick yield sits right after the PAUSED and quota checks (loop.ts tickBody), before claim/idea/cycle. Marker is 0600 in the runner root, tmp + rename (effects.ts, tested).
  - Polling 5 s, log line at start and every 5 min with the specified wording.
  - Anti-gaming: no task id, per-task result or repeat subset in any new reason, log line, CLI output or doc text; the bench test asserts the reason has no task id and no mission id.
  - config.ts: needed and in scope. `RunnerPaths.approveWaiting` (the marker path, mode-0600 file in the runner root) and the three `TIMING` constants (poll, note, max age) have no other home; the brief's file list simply omitted it. Not scope creep.
- ⚠️ Cannot verify from diff: the CLI signal-handler clear (cli.ts, `c.cmd === 'approve'` branch) with a real marker, and the real-process Ctrl-C behaviour; the effects/loop tests cover the pieces, not the wiring end to end. Task 4's later edits to `approve` after the lock block are out of scope here.

### Strengths
- The wait is a self-contained block before the existing `try`, so the rest of approve (and Task 4's replay) is untouched; the marker is cleared in a `finally` as soon as the wait ends, which is correct because the held lock already excludes ticks.
- Fail-closed bench check (a throw is a stop) and a never-throwing marker read; `clearApproveWaiting` compares pids so two approves cannot remove each other's file; future-dated `since` rejected.
- Tests are behavioural: marker visible during the wait and gone after, exact poll count (`sleep:5000` x3), timeout minutes, stop-signal end, tick yields before any claim with a negative control (no marker -> claims), bench stop with and without the day cap, mode 0600, 2.9 h boundary, malformed variants. Test fakes in all four files were updated for the new effect methods. Reported suite 753/753.

### Issues

#### Critical (Must Fix)
none

#### Important (Should Fix)
none

#### Minor (Nice to Have)
- loop.ts approve (the lock block, before the held checks): approve of an id with no held change (a typo) still raises the marker and makes the runner yield, interrupting a running cycle, only to answer "no change is held" once it gets the lock. A cheap unlocked read of runner-history for a `held` entry before waiting would avoid that; S11-R2 accepts the cost for a real approval, so not blocking.
- cli.ts signal handler: the immediate `clearApproveWaiting` on first SIGINT/SIGTERM has no test (the CLI test fakes have a no-op effect, and the loop test only covers the `finally`). Redundant with the `finally` for correctness, but the claimed wiring is unproven; add one cli.test.ts case that fires `onSignal` during an approve and asserts `clearApproveWaiting` was called.
- Concurrent approves: the second `markApproveWaiting` overwrites the first's marker (rename), so when the second ends the first waits with no marker and the runner stops yielding. Rare (the owner runs one approve) and the first one's lock attempts still continue; a one-line comment or a refusal when a live marker names another pid would document/avoid it.
- Process: the implementer states the tests were written after the code (one sanity mutation on the tick check). The tests are meaningful, so no action beyond noting it against the brief's step 1/2 red-first order.
- Minor wording: in `approve` the "marker was not written ... waiting without it" path is untested (a failing `markApproveWaiting`).

### Assessment

**Task quality:** Approved

**Reasoning:** The implementation matches S11-R2 and every binding constraint, keeps the change local to the lock block, and is covered by behavioural tests; the remaining findings are Minor. The config.ts change is required, not extra.
