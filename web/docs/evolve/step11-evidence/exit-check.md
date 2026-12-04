# Step 11 exit-check evidence

Collected by the controller by hand on 2026-12-04 (commands named per section; counts and reasons only, no task id).

## Check 1: tests per ruling

Suites on the go-live commit `394a5f73` (its code = `d45009f2` plus web-only agent merges): runner 768/768, Guard 319/319
(golive 63), bench and outcomes 57/57, `server` and `web` type checks exit 0. The tests named in design §4:

- S11-R1: M-252's real diff → no flag; a bare `fetch(` and an outside URL on the same line → flagged; app code unchanged
  (`gates.test.ts`).
- S11-R2: approve waits for the lock; the tick and the bench yield to a live marker; a stale marker (dead pid, older than 3 h)
  is ignored and removed; the yield stop is not counted by `stoppedToday`; under PAUSED or a quota pause approve stops waiting
  without taking the lock; a typo, an already-handled mission or an injected held line refuse before any marker
  (`loop.test.ts`, `bench.test.ts`, `selfimprove.test.ts`, `effects.test.ts`, `cli.test.ts`).
- S11-R3: equal patch ids → deployed with the replayed sha and `--approve <replayed> --approve-base <live>`; a conflict or a
  different id → nothing deployed, `approved` never called; a paused/halted approve never replays; real-git tests of
  `replayHeld` (clean pick, conflict, no leftover worktree).
- S11-R4/R5: a second golive exits 2 before any pause; golive's own earlier pause taken over (anchored format, no quota pause),
  every other pause left alone; exit 7 still ends paused; the lock is not held by the install child or the log tail; every
  `golive:` line in the log (`golive.test.ts`).
- S11-R6: `testCapMs(68, 0)` = 78 min, `(4, 0)` = 30, `(200, 10)` = 120; deploy checks keep 30 (`effects.test.ts` in guard).

## Check 2: go-live (`/srv/axion-evolve/golive-394a5f73040f.log`)

Before the line: the runner in a cycle, evolve/main `81aa8895` merged (live an ancestor of `394a5f73`), the last live change
(M-257) kept 23:42:30Z. golive: paused 00:13:01Z; idle after 34 s; live unchanged; stopped; installed `394a5f73`; deployed
(image `394a5f73040f-20261204T001339Z`); started; resumed its own pause 00:24:56Z; "done … (exit 0)". Every line above is in the
log file (S11-R5).

## Check 3: M-252 (open)

Held 2026-12-03 17:11:15Z (`incoming/evolve-M-252-a1` = `f851f76b` on `498cf878`, patch id recorded); its only later line is
the ref-less `needs_owner` end, so the new approve accepts it. Dry run in a local copy: `git merge-tree` onto `394a5f73` is
clean, no later commit touches its two files. The owner's two approve pastes after go-live left no trace on the host. Open.

## Check 4: the loop kept shipping

M-258 (an idea) filed 00:25:46Z, claimed 00:25:48Z, proof passed 00:31:44Z, attack survived 00:34:33Z, deploying 00:34:34Z.
Before go-live, while step 11 was built: M-251, M-253..M-257 live and kept; cycles with turnovers and repeat runs continued
(step 10's rules).
