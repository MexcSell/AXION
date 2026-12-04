# Step 11 fix wave re-review (a6eb6097..d45009f2)

Verified by reading the fix diff and the full approve() in evolve/runner/loop.ts, and by running: runner loop/bench/prompts tests
(245 pass), guard golive tests (63 pass), `cd server && npx tsc --noEmit -p .` (exit 0).

## Verdicts
- F1 ADDRESSED. loop.ts approve: `pausedNow()` (fx.paused() + quotaReason) runs before the marker and after every sleep, before each
  `fx.lock()`; a pause returns exit 1 "refused: the runner is paused (...); nothing changed, the change stays held; approve again
  after it is resumed", marker cleared in the existing finally, lock never taken. Under the lock the order is heldChange, liveSha,
  stopReason, config, streak, secrets, guardBusy, then replayOnto, then (if replayed) a second guardBusy, then `missions.approved`.
  Under PAUSED/quota/halt: no replayHeld, no `replayed`/`note` line, no ref, no missions.finish requeue (that sits inside replayOnto).
  The reorder only moved checks that read no mission state earlier; `approved` and everything after it are untouched, the replay
  ref cleanup (unusedReplayRef) still covers the new second guardBusy refusal, and the deploy still uses only the patch-id-equal
  replay (replayOnto unchanged). Tests: both required F1 tests present (lock-call count, marker removed, no write/history/replay;
  lock free + PAUSED + main moved: no replay, no history, no ref, no mission write; also halt/config/secrets).
- F2 ADDRESSED. `heldChange()` is run (readHistory, no lock) after the `waitMs===0` return and before `markApproveWaiting`; a failure
  returns the same message at once (no marker, no sleep). The same `heldChange` is called again under the lock. Tests: typo,
  deploy-closed, end-of-replay-closed, injected, moved ref, no history: no markApprove call, no sleep, no write; a held line that
  closes during the wait is refused under the lock. (An unreadable history pre-read is logged and left to the locked check.)
- F3 ADDRESSED. server/test/evolve2-runner-bodies.test.ts has inert approveWaiting/markApproveWaiting/clearApproveWaiting/replayHeld;
  server tsc exit 0 (re-run).
- F4 ADDRESSED. bench.ts guardTestWaiting now calls `benchStopReason(fx)` after the sleep, so the approve marker stops a bench in a
  busy-Guard wait; test checks the APPROVE_WAITING phrase, no task id/mission, one Guard call.
- F5 ADDRESSED. golive.sh step 7 keeps install.sh's rc and exit 6; "refused before changing anything ... run golive again" only when
  rc==2 AND this run's log segment has no `^== ` line. install.sh prints `== 0.` before any change, and its exit-2 refusals before
  that are exactly root, runner_running and guard_deploying (lines 27/28/31); later exit-2 refusals (nologin users) come after step 0
  and keep the "mixed tree / do not restart" text. So it never says "nothing changed" once install.sh may have changed something.
  Tests: early refusal (real runner-running wording) and late refusal keep the old text.
- F6 ADDRESSED. prompts.ts FLAG_LIST now says a browser test in web/scripts/ is not flagged for its own p.request.fetch( call, as for
  p.request.get(; a literal outside URL still is. This matches gates.ts (REQUEST_FETCH rewritten to .request.get( for the fetch rule
  only, in BROWSER_TEST_DIR). The pinned expectation, hash and test title/comment are updated; prompts tests pass.

## New Critical/Important in the fix diff
none.

## Deferred minor
- `pausedNow()` calls `quotaReason`, which for an EXPIRED quota pause clears it and appends a "quota pause ended" note, unlocked and
  before the marker; same effect the tick/stopReason already had, can duplicate a note with the runner's tick. Harmless.
- A tiny race remains: approve can pass `pausedNow` just before golive writes PAUSED, then hold the lock for milliseconds
  (stopReason refuses). If that overlaps install.sh:28 the result is now the clean F5 "run golive again" text, not a mixed-tree alarm.
- The pre-wait `heldChange` in the busy-lock path does one unlocked history read and ref resolve; fine.
- F4 side effect (reported by the implementer): a claimable mission now also ends a bench in a busy-Guard wait, as between tasks.
- A `replayed` line can still name a ref removed by the new second-guardBusy refusal (known audit nicety, review minor 6 on the old list).
