# Task 8: what earlier tasks and controller rulings hand you

The brief (task-8-brief.md) is your requirements. These are the interfaces and decisions it cannot know. Each item is binding
unless it says "judge".

## State of the branch
- Branch `s16-t8` (worktree /home/luca/AXION-s16-t8) is cut from evolve-step16 ed832c2a. That commit has Tasks 1-7 and 9
  merged and reviewed.
- Runner suite there: 1116 tests, 1115 pass, 1 skipped (step 15's non-root test, skipped because we run as root).

## Interfaces you consume (read the code; these are pointers)
- Task 3 (evolve/runner/effects.ts, server/src/cli/evolve-missions.ts):
  - `fx.missions.stepFile`, `fx.missions.stepPin`;
  - `stepState()` gives `ended`, `planRequests` and `frozenAt`;
  - the CLI `step-pin` refuses with `not_build`, `already_pinned` or `differs`.
- Task 4:
  - `batchStatus(fx, step, batch, o?)` in evolve/runner/screen.ts reads `step-state` itself, for the stored rules sha and
    the code pins;
  - `fx.stepPool(n)`;
  - `resolvePool` on a build pool reads pool.json.
- Task 5 (evolve/runner/steps/unit.ts, trial.ts, f2-build.ts):
  - `startBuildUnit`, `unitActive`, `stopBuildUnit`, `heartbeatAgeMs`, `trialLeftovers`, `removeTrialLeftovers`;
  - `ensureTrialRoot`, `removeTrialRoot`.
- Task 6: `selectPhase` in evolve/runner/steps/select.ts. **Ruling C:** there is no CLI dispatch for select, so you call
  `selectPhase` in process.
- Task 7: F6 `--result --step n [--attempt k]`. F6 events carry `kind`.

## Task 5's behaviour that you must respect
- Read the heartbeat file only once the unit is active: the previous attempt's file stays stale until the new run writes
  its first beat.
- `stopBuildUnit` blocks for up to about 300 s.
- `trialLeftovers`, `removeTrialLeftovers` and `unitActive` reject when there is no answer. Never treat a rejection as
  "clean" or "gone": skip the action this tick and retry on the next.
- Every F2 event carries `attempt`. The end event is `{ok, qualified, left, cleanupOk, stopped}`. When the sweep hit its
  deadline, `left` can read 0, so read `cleanupOk`, which is authoritative.
- An F2 unit that ends without an `end` event is a failed attempt: give it the `failed` mark with a fixed PLAN_REASONS
  text. That happens on a usage error, when not root, on an unreadable state, or when the lock is held (exit 1, no event).
- The busy check is `--state=active,activating,deactivating`.
- Limits you own (global constraints):
  - one build unit on the host at a time;
  - at most 2 build starts per step per UTC day;
  - heartbeat stale after 15 min (export a constant);
  - refuse to start when trial leftovers exist.

## The pin (you write it)
- `poolSha256` = SHA-256 of the sorted task ids of pool.json, joined by "\n". Use the same function Task 4's checker uses;
  do not write a second one.
- `poolCount` = the count.
- `poolFileSha256` = SHA-256 of **pool.json's bytes**. The design's bullet at :221 ("the qualified file's bytes") is a
  slip, ruled in the ledger.
- Version 2 = version 1's rules plus exactly these three fields, via `step-pin`.

## Marks and requests
- The `ready` mark carries phase = the plan's last phase and that phase's attempt, so the plan-events unique index makes
  it exactly-once. Every mark carries `waitingOn`, and always writes `mark`.
- When a phase request is refused, always write the `failed` mark for that attempt. Otherwise Retry stays blocked
  (Task 2 M-5).
- The server computes waitingOn as follows (Task 2), so do not duplicate it:
  - a draft awaiting the scrub → `runner`;
  - a published draft → `owner-freeze`;
  - a frozen step → the newest plan event's waitingOn;
  - a closed step → `controller` only if its ready mark said so.
  Your marks set it: `runner` while the runner works, `owner-retry` after a failed attempt below the cap, and on `ready`,
  `owner-close` or `controller` when select ships.
- Today the tick refuses plan-era requests unclaimed (parsed/serve). Update it before anything files: requests with a
  phase are served by `planTick`.

## Batches and select (judge, then document)
- After the pin, `batchStatus` must see version 2's rules: pass the stored version's rules.
- An unpinned build step answers "not done" and "not refused".
- When batch A ends capped, `batchStatus('B')` drops A's unscreened tasks from the picked set, but select's `pickA` does
  not. Make them agree: select must count only screened tasks, with the same rule as batchStatus. This touches select.ts;
  keep Task 6's fixture test (`step15-select.json`: picked 3, confirmed 1, constant 9, plus015 ≈ [0.198, 0.177]) green.
- A plan lacking `batchA` or `batchB` should not screen that batch. Check that the phase order and `phaseViews` respect the
  plan as frozen.

## Carried fixes in files you touch
- Ruling B: add these PINNED entries in evolve/runner/steps/rules.ts, now that every file exists:
  - evolve/bench/build-tasks.ts
  - evolve/bench/reserve.ts
  - evolve/bench/seeded.ts (new leaf: the seeded order behind splits and select)
  - evolve/runner/steps/f2-build.ts
  - evolve/runner/steps/unit.ts
  - evolve/runner/steps/trial.ts
  - evolve/runner/steps/plan.ts
  - evolve/runner/steps/f6-release.ts

  Update any test that lists PINNED or codePins. The server copies test (evolve15-runner-copies) must stay green.
- Task 1 minor 10: the host copy evolve/runner/stepcli.ts lacks `STEP_PLAN_MARKS` and `STEP_WAITING_ON`. Add them, equal to
  the contract's (shared/contracts/src/evolve-steps.ts), and extend the copies test if one compares them.
- command.ts (evolve/runner/steps/command.ts):
  - around :120-167, the narrowings for AnyStepRules;
  - at :167, `step status` runs schema 1's checkPool on schema 2 rules.
  Make `axion-evolve step status` correct for schema 2: it shows the plan phases and the pool pin state, and never runs
  schema 1's pool check on schema 2.

## Not yours (fix wave later; do not touch)
- screen.ts `step()` source selection, the web stubs, and Task 2's minors.

## Rules
- Global constraints: /home/luca/AXION-s16/.superpowers/sdd/2026-12-11-step16-plan/global-constraints.md
- Tests fake proc, systemd-run, systemctl and docker.
- You do not run server DB tests: write them if needed, and the controller runs them. You may run
  `npx vitest run test/evolve15-runner-imports.test.ts test/evolve15-runner-copies.test.ts` (no DB) and `npx tsc --noEmit`
  in server/.
- Commit by path on `s16-t8`.
