# Step 11 fix wave report

Status: DONE. One commit (see git log, "evolve(11/fix): ...") on evolve-step11.

## F1 (evolve/runner/loop.ts approve)
- (a) The wait uses the tick's readers (`fx.paused()`, `quotaReason(fx)`). It is checked once before the marker is written and after every sleep, before each `fx.lock()`. A pause ends the wait: exit 1 "refused: the runner is paused (PAUSED: ... | quota reason); nothing changed, the change stays held; approve again after it is resumed". The marker goes in the existing `finally`; the lock is never taken.
- (b) The locked block now runs: held checks, liveSha, stopReason, limits (config), streak, secrets, guardBusy, and only then `replayOnto`. A second guardBusy runs right before `approved` when a replay was made (the Guard can turn busy during the replay; the replay ref is removed as before).
- Tests (loop.test.ts): "F1: PAUSED (or a quota pause) appears during the approve wait" (lock never taken: 2 lock calls only, marker removed, no write/history/replay; quota pause variant; paused at start: no marker, no sleep); "F1: the lock is free, PAUSED, main moved" (replayHeld never called, no history line, no ref, no mission write, no requeue; also halt, config unreadable, no secrets). Adjusted the S11-R3 tests for the new order (config before replay; busy-Guard test: first check passes, second busy; a Guard busy from the start never replays; guardBusy throw on the second call).
- RED check: with the old loop.ts the new F1/F2 tests and the 3 adjusted S11-R3 tests fail.

## F2
- New `heldChange(fx, id, h)`: the held-line, injected, already-handled/closed and ref-at-commit checks (no lock needed). Used before the wait (readHistory without the lock; a throwing read is logged and the locked check decides) and again under the lock.
- Tests: "F2: nothing to approve ..." (typo, handled by a deploy line, handled by an end of a replay ref, injected, ref moved, no history: exit 1, no markApprove/clearApprove call, no sleep, no write; plus a held line closing while the approve waits: the locked check refuses and the marker is gone). The existing stop-signal test got a ref so it still reaches the wait.

## F3
- server/test/evolve2-runner-bodies.test.ts: inert `approveWaiting` (null), `markApproveWaiting`, `clearApproveWaiting` (no-ops), `replayHeld` ({ ok: false, reason: 'not used' }). `cd server && npx tsc --noEmit -p .` exit 0. Server vitest not run.

## F4 (evolve/runner/bench.ts guardTestWaiting)
- Uses `benchStopReason(fx)` (no purpose) instead of `stopReason`: the approve marker, Settings pause, claimable and day logic are the same as between tasks. Test (bench.test.ts): "F4: a bench waiting for a busy Guard yields to an approve" (stopped in task 1 of n, "(while waiting for the busy Guard)" with the APPROVE_WAITING phrase, no task id or mission, one Guard call).
- Side effect to note: a mission becoming claimable also stops a bench in a busy-Guard wait now (same as between tasks).

## F5 (evolve/golive.sh step 7)
- Exit code of install.sh is kept. Exit 2 is not unique (nologin refusals come after step 0), so: rc 2 AND this run's log segment has no "== <step>" line (install.sh prints those from step 0 on; its runner-running, guard-deploying and root checks come before) -> "install.sh refused before changing anything (<its install: line>); the runner stays stopped and paused; run golive again", installed = "unchanged (...)", still exit 6. Otherwise the old text.
- Tests (guard/golive.test.ts): "F5: install.sh refuses before changing anything" (real runner-running line; no mixed/do-not-restart text; no deploy/start); "F5: an install.sh exit 2 after its first step keeps the mixed-tree text".

## F6
- prompts.ts FLAG_LIST: "a browser test in web/scripts/ is not flagged for its own p.request.fetch( call, as for p.request.get(; a literal outside URL still is". The literal expectation in prompts.test.ts updated, hash re-pinned (0a875109...), comment and test title of the reviewer pin rewritten.

## Verification
- runner: `cd evolve/runner && node --test --experimental-strip-types *.test.ts` -> tests 768, pass 768, fail 0
- guard: `cd evolve/guard && node --test --experimental-strip-types *.test.ts` -> tests 319, pass 319, fail 0
- `cd server && npx tsc --noEmit -p .` -> exit 0
- `cd web && npx tsc --noEmit -p .` -> exit 0
- `bash -n evolve/golive.sh` ok.

## Concerns
- None blocking. The F4 side effect above; the early guardBusy is a deliberate extra call (two per approve when a replay is needed).
