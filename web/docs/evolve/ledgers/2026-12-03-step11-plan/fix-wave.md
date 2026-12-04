# Step 11 final fix wave (one implementer)

Source: final-review.md (whole-branch review, verdict "With fixes") + controller suites. Fix all of F1–F6; each with a test
(except where noted). Commit by path; one or more commits.

- **F1 (Important 1).** A waiting `approve` can take runner.lock inside golive's window (after golive paused and saw idle,
  before `install.sh:28`), so install.sh refuses and golive exits 6. Fix in `evolve/runner/loop.ts` `approve`:
  (a) the wait loop stops waiting as soon as PAUSED or a quota pause appears (use the same readers the tick uses: `fx.paused()`,
  `quotaReason(fx)`): marker removed, lock never taken, exit 1 "refused: the runner is paused (<reason>); nothing changed, the
  change stays held; approve again after it is resumed". (b) Move `stopReason` (and the other refusal checks that read no
  mission state: limits, streak, secrets, guardBusy) ahead of `replayOnto`/`replayHeld`, so a paused/halted approve never
  replays, writes no history line and no ref. Tests (from the review): PAUSED appears during the wait → the lock never
  taken, the marker removed; lock free + PAUSED + main moved → refused, `replayHeld` never called, no history line, no
  mission write.
- **F2 (Task 2 minor 1, must fix).** `approve` raises the marker before it checks that a held change exists. Before writing the
  marker and waiting, read runner-history (no lock needed) and run the same held checks approve runs under the lock (a held
  line exists, not injected, not already handled/closed, the ref at the held commit); on failure return the same message at
  once (no marker, no wait). Keep the checks under the lock too (history may change while waiting). Tests: a typo id, an
  already-handled mission and an injected held line → immediate refusal, no marker file ever written, a running bench not
  stopped.
- **F3 (server type check).** `server/test/evolve2-runner-bodies.test.ts:287` builds a full `RunnerEffects` fake now missing
  `approveWaiting`, `markApproveWaiting`, `clearApproveWaiting`, `replayHeld`. Add inert members (null / no-op / `{ ok: false,
  reason: 'not used' }`) the way the fake does for other effects. Verify: `cd server && npx tsc --noEmit -p .` → exit 0. Do NOT
  run server vitest (no DB env for you).
- **F4 (review minor 4).** `evolve/runner/bench.ts:546-557`: the bench's busy-Guard wait checks only `stopReason`, not the
  approve marker; use `benchStopReason` there (or add the marker check) so a bench waiting for a busy Guard yields to an
  approve. Test.
- **F5 (review minor 6).** `evolve/golive.sh` step 7: when `install.sh` refused before changing anything (its runner-running
  check: exit 2), golive's exit-6 text must not say "the tree may be mixed … do not restart anything"; say "install.sh refused
  before changing anything (<its reason line>); the runner stays stopped and paused; run golive again" and keep exit 6. Detect
  it from install.sh's exit code (check how install.sh/install-lib.sh exit on that refusal; if 2 is not unique to it, match its
  refusal line in the log). Test in `evolve/guard/golive.test.ts`.
- **F6 (Task 1 minors).** `evolve/runner/prompts.test.ts`: the re-pinned hash's comment and the test title are stale — make them
  describe the current text. `evolve/runner/prompts.ts` `FLAG_LIST`: "to the test server" says more than the scanner checks;
  word it as: a browser test's own `p.request.fetch(` is not flagged (like `p.request.get(`); a literal outside URL still is.
  Re-pin the hash if the text changes.

Not in this wave (parked by the controller): review minor 5 (`{ fetch }` shorthand), Task 4 minors 2–7, Task 3 minors.

Verify before reporting: `cd evolve/runner && node --test --experimental-strip-types *.test.ts`;
`cd evolve/guard && node --test --experimental-strip-types *.test.ts`; `cd server && npx tsc --noEmit -p .`;
`cd web && npx tsc --noEmit -p .`.
