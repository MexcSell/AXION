# Step 16 exit check: evidence

Read on live on 2026-12-17/18 (UTC), after the close. Design §5 lists the checks. Times are UTC.

## 1. Tests per ruling

- On `evolve-step16` 385e0b59, after the final review and its fix wave:
  - runner 1171 pass, 0 fail, 1 skip (it needs root);
  - bench 87/87, Guard 321/321, outcomes 41/41, egress 24/24;
  - server and web type checks exit 0;
  - server vitest: 257 files, 5321 tests pass, 37 skipped, 0 fail.
- Browser scripts on the test stack (api-auth-flow, the rehearsal and five Evolution scripts): exit 0, 533 PASS, 0 FAIL.
- The ruling tests are listed per task in the ledger (`ledgers/2026-12-11-step16-plan/`). The final review checked them against
  the design.
- Go-live fixes 55372e85..72dd04ca: runner 1171/0/1 skip, bench 87/87. A faithful pre-flight (git archive of the candidate,
  minus what images exclude) gave both type checks exit 0. Its server vitest had 5318 pass and 3 fail. All 3 fails were setup
  artifacts of the pre-flight, and they passed in the real deploy.
- The Guard's checks on the live go-live commit 72dd04ca: 5322 passed.

## 2. A whole-step rehearsal

- Host rehearsal at live 72dd04ca, on the e2e database: 55 PASS lines, `ALL PASS`. The run is saved in the ledger as
  `exit2-rehearsal-72dd04ca.txt`.
- Step A: a browser script creates a draft with rules and freezes it. A runner with fake bench and build effects then takes it
  through build, batchA, batchB, select and report to "ready". Nobody acts between the freeze and ready.
- Step B: a build unit that dies fails the build with its fixed reason. Retry by the owner files attempt 2, and the plan then
  reaches ready by itself. Abandon and stop are also covered.
- Hands-off: every request the runner moved was filed by the runner or the owner.

## 3. The freeze on live

- Rules version 1 frozen 2026-12-15 20:20:35Z (sha256 `11d28e30…`).
- The build started at 20:30:58Z, after the freeze.
- Rules version 2 written by the runner at 23:58:55Z (sha256 `bbe606d4…`).
- A canonical JSON comparison of version 1 and version 2: the only top-level key that differs is `pool`. Inside it, the only
  keys that differ are `poolFileSha256`, `poolSha256` and `poolCount` (41). These are the three pool fields.
- The first run stamped with step 16 started 2026-12-16 00:02:03Z, after version 2.

## 4. Hands-off

Between the freeze (20:20:35Z on 2026-12-15) and ready (14:35:33Z on 2026-12-17), step 16 has:

- **events:** 45, all by the runner (F5 27, plan 11, F2 4, F1 1 (the pin), F3 1, F6 1);
- **controller events:** exactly two in the step's whole life, and both are outside the window: the F1 freeze itself and
  the close note at 2026-12-17 23:05:52Z;
- **requests:** all three (F2, F3, F6) filed by the runner.

In that window the controller ran only `axion-evolve step status` on step 16 (the read-only watcher). The step's tables show
no controller row.

## 5. The build

- It ran as its own unit, `axion-step16-f2-1.service`. The unit started 2026-12-15 20:31:02Z on the runner-made trial root
  `/var/lib/axion-trial/16`.
- It finished 23:05:18Z ("F2 build done: 41 qualified"), and systemd reported the unit deactivated successfully.
- Counts reported: 41 qualified from 87 candidates, 0 leftovers after cleanup.
- Leftovers after the close:
  - trial containers and images (prefix `axion-t16t`): 0;
  - the trial root `/var/lib/axion-trial/16`: removed by the runner's first plan tick after the close, at 2026-12-17
    23:16:37Z (journal: "plan: step 16: the trial root of the ended step is removed").
- Runner restart inside the build: none. The runner kept one PID (2703845) from before the build until after the close, so
  this case is shown by the unit test only.

## 6. The measurement

- Batch A: 83 stamped runs, 2026-12-16 00:02Z to 2026-12-17 13:37Z. Batch B: 9 runs, 13:39Z to 14:30Z. Both ended with
  `capped: false` and 0 unscreened.
- Engineer minutes: 390 of the 720-minute total cap. Per day: 210 on 2026-12-16 and 179 on 2026-12-17, against the 240 daily cap.
- The select event (F3, kind `select`) exists: 2026-12-17 14:33:41Z.
- The F6 result event exists (14:34:55Z) with its text. The Steps tab is in the served bundle.
- `GET /api/v1/evolve/steps` without a session answers 401 on live.
- **Forbidden strings, on the data the tab shows:** 140 strings and 44,476 characters, covering the step row, the rules,
  the events with their texts, and the requests. The step scrubber, built from the live bench sets and every step directory,
  changes exactly 1 of them: the step's goal. That goal was scrubbed when it was published, before the build. The build then
  made one of the missions it names a task source, and the stored goal still names it. Texts are scrubbed when they are stored, not when they are read,
  so a text stored before a build is never checked again. **This item fails.**
- Not done on live: an admin browser session. The controller has no admin login for the live site, which is the same limit as
  step 15.

## 7. The loop kept shipping

From the freeze to ready, 27 agent changes went live (M-407 to M-433). All 27 were measured kept, and none was rolled back.

## 8. Measured (not gates)

| Measure | Value |
|---|---|
| Qualified tasks | 41 (of 87 candidates) |
| Batch A | 27 always solved, 5 never solved, 3 mid-range, 0 unscreened |
| Batch B | 3 confirmed mid-range |
| `ships` | false |
| Pass share at +0.15 per task | 31.3% (A/A), 29.4% (re-judged); the bound is 50% |
| Pass share at +0.30 per task | 61.0% (A/A), 63.0% (re-judged) |
| Qualified tasks per 100 missions | 47 |
| Mid-range tasks per 100 missions | 3.4 |
| Pace | 8.7 agent changes a day (61 in the 7 days to 2026-12-17) |
| Days of agent work per extra mid-range task | about 3.3; about 30 days for the 9 that are missing |

The estimate assumes the mix of missions stays the same. It is optimistic: the recent missions are small wording fixes, and
tasks built from them are solved every time.
