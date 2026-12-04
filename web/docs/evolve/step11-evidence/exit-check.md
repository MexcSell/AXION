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

## Check 3: M-252 approved after main moved: replayed, proved and live (pass)

Held 2026-12-03 17:11:15Z (`incoming/evolve-M-252-a1` = `f851f76b` on `498cf878`, patch id recorded); its only later line is
the ref-less `needs_owner` end, so the new approve accepts it. The owner's first two approve pastes after go-live left no trace on
the host (their terminal sat on golive's finished window); the third ran (`/srv/axion-evolve/approve-M-252.log`, runner history):

- ~01:58Z approve started; the runner held its lock for M-259 (claimed 01:55:04Z). APPROVE-WAITING written; approve printed its
  waiting line and one every 5 minutes (5, 10, 15 min).
- 02:15:10Z M-259 live (`1d74be01`). 02:15:15Z approve had the lock and wrote `replayed`: from `f851f76b` (base `498cf878`) to
  `0bc0457f` on live `1d74be01`, ref `incoming/evolve-M-252-a1-r1`, patch id `2bdd30be…` (git patch-id of both ranges equal);
  its line: "evolve/main moved from 498cf878… to 1d74be01… since this change was built; the approved patch was replayed onto it
  as 0bc0457f141b (git patch-id equal)".
- 02:18:22Z proof passed on `0bc0457f` against `1d74be01` (`by: approve`); 02:18:22Z deploy by approve (`--approve 0bc0457f
  --approve-base 1d74be01`); 02:29:41Z end **live** ("Live (approved by the owner): 0bc0457f141b passed the Guard."); 02:30:46Z
  outcome **kept** ("no journey got worse"). APPROVE-WAITING removed. **Pass.**

## Check 4: the loop kept shipping

M-258 (an idea) filed 00:25:46Z, claimed 00:25:48Z, proof passed 00:31:44Z, attack survived 00:34:33Z, deploying 00:34:34Z.
Before go-live, while step 11 was built: M-251, M-253..M-257 live and kept; cycles with turnovers and repeat runs continued
(step 10's rules).

Added 03:10Z: M-258 live 00:45:53Z (attempt 2) and kept; cycle `s20261204004841` (00:49–01:53Z, child v23: 8 of 14, repeat run
8 of 10, refused at mean 8.0 under the +1 bar); M-259 live 02:15:10Z; M-252 (check 3); M-260 (based on `0bc0457f`) live 02:50:51Z
and kept; the next cycle started 02:52:48Z. The approve waited for a change, not a cycle: no bench run was stopped for it (the
bench yield is pinned by tests, not yet seen on live). **Pass.**
