# Step 15 exit check: evidence

Written for the owner and later builders. Aggregates only: no task id, task text, per-task result or rate, and no mission id
that a benchmark task is built from. Times are UTC.

## 1. Tests per ruling

- At go-live 1 (b321fbc8): runner 1037/1038 (one skip that needs root), bench 81/81, Guard 319/319, outcomes and egress 65/65,
  server vitest 5239 passed and 37 skipped (0 failed), server and web type checks exit 0, five Evolution browser scripts pass
  (the Steps tab script 46/46, 0 forbidden strings), and the production build succeeds.
- The Guard's checks on the live commits: 5240 passed (b321fbc8 and 665fb51c).
- At the close (665fb51c plus these docs): runner 1037/1038, bench 81/81, Guard 319/319, server and web type checks exit 0.

## 2. The freeze on live

- Step 15 created at 22:08Z as a published draft. The scrubber changed 1 of its 3 texts.
- Rules version 1 frozen 2026-12-10 22:08:42Z: pool 26 tasks (pool check ok), 5 code pins (ok).
- First stamped run: 2026-12-10 22:35:26Z. The freeze came first.
- Triggers (catalog read, read-only): `evolve_step_events_guard`, `evolve_step_events_insert_guard`,
  `evolve_step_events_truncate_guard`, `evolve_step_rules_guard`, `evolve_step_rules_insert_guard`,
  `evolve_step_rules_truncate_guard`, `evolve_step_state_guard`.

## 3. F3 reproduces step 14

- The runner's tick ran F3 on B14 with n = 16 (binding) at 04:46Z.
- `/srv/axion-evolve/steps/15/calibration.json` equals `evolve/bench/calibration.json` once parsed.
- Chooser index 0 (set a), the same as installed. 4 failed bounds: "+0.15" and "+0.30" in both shapes, as step 14 reported.
  The figures match step 14's (13.4% / 28.4% A/A).

## 4. F5 reproduces the hand checks

See the addendum at the end. The close commit was staged dry, F5 ran on it, and the result was compared with the controller's checks.

- The stale flag was seen: between go-live 1 and the close, all 21 F5 events carry `stale: true` with `check_merged: false`. In
  that time the agent landed changes that were not yet merged into the step branch.

## 5. F6 reproduces 1.11.0

- `steps/f6-release.test.ts`: 18/18, which includes the 1.11.0 fixture and scrubber-clean output.
- Live: F6 wrote the 1.12.0 texts to `/srv/axion-evolve/steps/15/release/` (5 files) and recorded one F6 event. VERSION.md and
  README.md take their section and line from those files.

## 6. F4

- Agent range b321fbc8..665fb51c, every agent commit merged in this step: 21 commits, 27 files, web 27, protected-path hits 0,
  risky lines 0. The controller read each commit before merging: all web (Job Search fixes, one shared file-size format), and the
  scripts use no exec, network or environment.
- The model review of go-live 1's diff (fd1cbe4a..b321fbc8): 3 parts, each stored with text, scrubbed; 23 sections withheld.

## 7. F2

- Batches A and B: 21 stamped runs (batches A, B), 154 engineer-minutes. The total cap is 600; the daily cap of 240 was never reached.
- The trial build, `axion-evolve step run F2 build`:
  - trial root `/var/lib/axion-trial/15`, prefix `axion-t15t`;
  - 60 missions asked for, 54 went live, 0 excluded, 54 candidates;
  - 25 qualifying tasks; 21 skipped (revert does not apply 17, merge 0, other 4); 0 hard;
  - cleanup removed 2 images; 0 containers and 0 images left (checked with docker).
  - The first attempt exited 1 at the base test, because the trial repository lacked the `info/attributes` line that `install.sh`
    writes. Its cleanup left 0. The rerun exited 0.

## 8. Measured

- Batch A: 165 results. 23 tasks stopped early at 6 equal results and 3 ran to 9. 18 tasks were always solved, 5 never, 3 mid-range.
- Batch B: 3 tasks × 6 results. 1 stayed mid-range.
- v6: not shipped. Candidate: 16 train (15 from v5, 1 new), 9 of them constant.
- At set (a): "+0.15" 19.8% / 17.7%, "+0.30" 42.4% / 42.2%, "-0.15" 0.3% / 0.1%, "the same" 4.5% / 3.0% (A/A / re-judged).

## 9. The site

- Live 665fb51c, blue slot: the Steps tab is in the served bundle (`EvolvePage-*.js`).
- `GET /api/v1/evolve/steps` without a session answers 401.
- The data the tab shows (steps, rules, events with their texts; 66,981 characters) holds none of the 461 forbidden strings.
- Not done on live: an admin browser session. The browser script covers that view on the test stack.

## 10. The loop kept shipping

- From go-live 1 to the close: 21 agent changes went live, 21 were measured kept, 0 were rolled back.
