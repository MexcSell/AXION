# Step 9 fix wave report (final review I1, M1, M2, M5, M6)

Worktree /home/luca/AXION-s9, branch evolve-step9. Started at 71950d2b. Commits:

- dcbd9ea4 evolve(9/fix): I1: axion-evolve outcome --now (runner)
- b764e29b evolve(9/fix): golive: I1 + M5 + M2
- c96d8cf4 evolve(9/fix): M6: budgetCheck
- f68f5d4f evolve(9/fix): M1: design
- 0b43756c evolve(9/fix): golive tests: two more I1 branches (exit 1 after a reverted line; exit 0 `{mission:null}` while still pending)

Nothing was written under /srv. No env file was sourced and no DB-backed test was run. No subagents.

## Finding → change → covering tests

### I1 (runner side): `axion-evolve outcome --now`

- `evolve/runner/outcome-tick.ts`: `outcomeTick` is reused. Nothing of its logic is copied.
  - It takes a new option `ignorePaused`, passed to `measureWaiting`. PAUSED is consulted only in its busy wait, through `stopReason`.
  - It now returns `OutcomeTickResult`. The loop still reads only `measured` and `revertPending`; the new fields are:
    - `pending`: `{mission, commit}` when there is a live change to measure; `null` when nothing is pending; absent when the tick could not tell (unsupported image, Settings pause, no secrets, a stop, an error before it looked).
    - `wrote`: `{mission, commit, outcome, revert}`. It is set right after the runner-history outcome line, so a later failure still reports it.
- `evolve/runner/loop.ts`:
  - `stopReason(fx, { ignorePaused })`: with the option, only the PAUSED file stops nothing. Stopping, the quota pause and the run halt still stop it.
  - `quotaReason` is exported.
- `evolve/runner/cli.ts`: new `outcome --now`, with its parse, the USAGE line and the header comment. In order:
  1. Takes `fx.lock()`. Busy → exit 4.
  2. Image without the outcome check → exit 1.
  3. Settings › Evolution pause → exit 1.
  4. Active quota pause → exit 1, using the tick's own `quotaReason`.
  5. Otherwise it calls `outcomeTick(fx, { cfg, ignorePaused: true })`:
     - `wrote` → prints `{mission, outcome[, revert]}`, exit 0. This includes an `error` or `skipped` verdict: a line was written.
     - `pending === null` → prints `{mission: null}`, exit 0.
     - anything else → exit 1, "M-x was not measured".
  - It never calls `next`, `finish`, an idea round or a cycle.
  - With the outcome check off, it writes the tick's own `skipped` (switch off) line. As the tick does, it writes no mission record for that (FW-a).
- Tests in `evolve/runner/cli.test.ts`, 8 new:
  - parse, usage and header.
  - Pending → measured `kept`; lock taken and released; one measurement; no claim.
    - `missions.next`/`finish` throw if called.
    - Asserts no `claim`/`start`/`idea`/`bench`/`population` history line.
  - `reverted` → the revert is filed as the tick would (`revert_filed` line, `revert: M-70` in the JSON). Still no claim.
  - Nothing pending → `{mission:null}`, nothing measured.
  - Busy lock → 4.
  - Paused still measures. PAUSED is set and the first `guardMeasure` answers busy, so the busy wait reads `stopReason`. It goes on and measures.
    - RED: with `ignorePaused: false` this test fails, as checked.
  - Outcome check off → the tick's `skipped` line, no measure, no mission write.
  - Refusals: no outcome check, Settings pause, quota pause (exit 1, nothing written). A run halt → exit 1 "M-9 was not measured", nothing written.

### I1 (golive side), `evolve/golive.sh`

- The resume / outcome wait / re-pause loop is gone. So are `GOLIVE_OUTCOME_WAIT_S` (header, validation, tests) and `paused_now`.
- Step 4 runs `wait_idle`. Then, if `outcome_pending` names a mission, it runs `axion-evolve outcome --now` while paused, whoever paused:
  - **Exit 4:** retried every GOLIVE_POLL_S within the overall GOLIVE_WAIT_S. When that runs out → exit 4 (paused, nothing stopped).
  - **After any other exit code:** `outcome_reverted <m>` looks for a `reverted` or `revert_filed` outcome line of m after its newest live end line. The history line is written first, so exit 1 can follow a `reverted` line.
    - If one is there, golive resumes its own pause only (the existing `resume_checked`, only when `WE_PAUSED`). It exits 3 before step 6 with "a revert was filed for M-x; let it land, then merge evolve/main and run golive again".
    - An older `reverted` line, before the newest live end, does not count.
  - **Otherwise:**
    - exit 0 → it logs the outcome. If the mission is still pending, it warns instead.
    - exit 2 → WARNING: an installed runner older than step 9 has no `outcome --now`, so the change goes unmeasured.
    - exit 1 → WARNING with the CLI's last stderr line.
    - In each case golive goes on, then runs `wait_idle` again.
  - There is one call per run, plus the exit 4 retries.
- Tests in `evolve/guard/golive.test.ts`. The fake `axion-evolve` supports `outcome --now`: busy count, older runner (exit 2), refusal exit, verdict. It records `outcomePausedAt`. The old I3 tests, N2 and paused_now tests are replaced by:
  - kept → proceeds. It was measured while paused, with no resume before the deploy, and before `systemctl stop`.
  - reverted → resume own pause + exit 3. Last line asserted; nothing stopped, installed or deployed.
  - reverted under the owner's pause → measured anyway, not resumed, exit 3.
  - busy ×3 then free → retried (4 calls), proceeds.
  - never free → exit 4 (GOLIVE_WAIT_S 0.4).
  - older runner (exit 2) → warning, proceeds.
  - exit 1 → warning with the reason, proceeds.
  - outcome line already there → not called.
  - an older `reverted` line before the newest live end → proceeds.
  - exit 1 after the `reverted` line was written → still exit 3 (0b43756c).
  - exit 0 with `{mission:null}` while M-9 is still pending → warning, proceeds (0b43756c).

### M5: a leftover `pending (deploy in progress)` line alone, with the Guard idle

- `stale_marker` now also matches the pending line alone while `guard: idle`, and sets `STALE_MSG` to the message for the marker it saw. The Guard CLI writes `pending` while it holds the lock (guard cli.ts:652, "the CLI already holds the lock"), so a running deploy still shows `guard: deploying` and is waited through.
- It uses the same two-reads rule at step 2 and in `wait_idle`.
- The owner message says `axion-guard rollback` does not clear that line ("nothing to do" without `deploying`, guard cli.ts:327) and only the next deploy replaces it.
- Tests:
  - The old "pending line alone blocks until the timeout" test became the M5 step 2 test: exit 4 at once, in under 10 s with GOLIVE_WAIT_S 30, nothing changed.
  - New: the pending line shows up during the wait → exit 4 on two polls, paused, nothing stopped.
  - New: a pending line during a running deploy (guard deploying) is still waited through.

### M2: the end state after a failed deploy

- After a failed `axion-guard deploy`, golive reads `guard_state` and `live_commit` again.
  - **The Guard settled** (no deploy in progress, live = old live): this is the ordinary path; the re-install and its exit 7 test are unchanged.
    - If the re-install fails, the last line is "deploy failed (the Guard rolled back: live is still <old>) and the re-install of live failed; … installed = UNKNOWN (<new> if install.sh refused before changing anything, else partly <old>); live = <old>". The runner is stopped and paused. "the tree may be mixed" is gone.
  - **The Guard did not settle** (a double fault: a deploy marker shows, or live is not the old live): no re-install, since install.sh refuses while the Guard shows a deploy (install-lib.sh `guard_deploying`). The runner stays stopped and paused. Exit 7 with "installed = <new> (the re-install … was not tried: the Guard did not settle); live = not settled (axion-guard status: commit <x>, deploy state <s>)". The owner is told to look at axion-guard status and run axion-guard rollback once no deploy runs.
- Tests:
  - The re-install-fails test now asserts the exact last line.
  - New double-fault test: the fake deploy leaves pending + UNFINISHED. It asserts no re-install, never started, installed = new, the exact last line, and no "rolled back … by itself".
- **Deviation:** skipping the re-install on a Guard that did not settle is the reviewer's optional variant, beyond the ruling's wording, which covers only the last line on a failed re-install. I kept it because otherwise the last line would say "live = old" when the Guard may have left the candidate active (deploy.ts:400-404 and 447-458). The ordinary rolled-back path is unchanged.
  - `guard_state` reports `pending` before it looks for UNFINISHED, so this branch also catches two cases where the old code re-installed and started the runner: a lone `pending` line after the failed deploy, and an unreadable `axion-guard status`. Now the runner stays stopped and paused in both. For a lone pending line, `axion-guard rollback` has nothing to undo, so the owner has to look.

### M6: dead weekly branch of `budgetCheck`

- `evolve/runner/population.ts`: `budgetCheck(o: { oneOffSeconds })` keeps only the one-off cap. The `weekSeconds > POPULATION.weeklyEngineerMin` branch is removed. `POPULATION.weeklyEngineerMin` stays, because limits.test.ts:77 and population.test.ts:28 pin it.
- `evolve/runner/oneoff.ts`: both callers now pass the usage object directly.
- `evolve/runner/rejudge.ts:9`: the header now reads "the week's budget (the setting, default 240; none at 0)" instead of "the week's 240".
- Test: `population.test.ts` "budgetCheck: the one-off cap of 150 minutes only". It covers 149, 150 and 150+1 minutes, a week far over 240 that is not refused, and that the function no longer names `weeklyEngineerMin`/`weekSeconds`.

### M1: design doc (`web/docs/evolve/2026-12-03-step9-design.md`)

- **S9-R7:** rewritten. golive measures the newest live change with `axion-evolve outcome --now` while paused, with no resume (why: I1), and stops before the deploy (exit 3) when that change was reverted. The step 9 go-live itself goes unmeasured with a warning (the installed runner is older). Cost line added.
- **S9-R4b:** the bench-cap ruling is added as given.
- **§4:**
  - Step 4 gets the stale-marker line (M5) and the `outcome --now` line.
  - Step 8 gets one line for a Guard that did not settle or a failed re-install (M2).

## Commands and exact counts (final head 0b43756c)

- `node --test evolve/runner/*.test.ts` → tests 732, pass 732, fail 0, cancelled 0, skipped 0.
- `node --test evolve/guard/*.test.ts` → tests 304, pass 304, fail 0, cancelled 0, skipped 0. golive.test.ts alone: 49/49. This was run after 0b43756c; the runner suite, tsc and `bash -n` ran on f68f5d4f, and 0b43756c touches only golive.test.ts.
- `bash -n evolve/golive.sh` → 0.
- `cd server && npx tsc --noEmit -p .` → 0 (tsc 7.0.2).
- `cd web && npx tsc --noEmit -p .` → 0.
- Extra: an ad hoc `tsc --ignoreConfig --strict` run over the touched runner files found no error in the changed code. The only errors are the CJS `import.meta` setting and older test-only typings at golive.test.ts:212/615 and population.test.ts:320-321.
- RED evidence:
  - The new golive tests (before 0b43756c) against HEAD's golive.sh: 12 failures. Two of the new or rewritten tests pass on both scripts: "outcome line already there" and "a pending line during a running deploy is still waited through". The file was restored and verified with cmp.
  - The cli paused test fails with `ignorePaused: false`.

## Concerns

1. **The step 9 go-live itself gets no measurement.** golive's step 4 calls the installed (older) runner, which has no `outcome --now`. It takes the exit 2 branch: a warning, and the change goes unmeasured, as in step 8. This is tested. A workaround, such as running the worktree's cli.ts against the live root, would be the controller's call; I did not build one.
2. **M5 can block until the owner acts.** For a stale pending line alone, nothing but a new `axion-guard deploy` clears it (rollback says "nothing to do"), and golive now refuses on it. So golive cannot run until the owner clears it. The message says so.
3. **A revert filed but not claimed under a fresh pause.** A runner tick that measured `reverted` and then met golive's new PAUSED leaves a revert that was filed but not claimed, and no pending outcome. golive then deploys over it, and the revert is claimed after the resume. golive does not check for a queued revert; the ruling did not ask for it.
4. **A revert of an older mission is not seen.** `outcome --now` runs the tick's `retryRevert`, so it can file a revert for an older mission. golive's per-mission check only covers the newest pending mission.
5. **M2 deviation**, as described above: no re-install when the Guard did not settle.
6. A grep of `evolve/` and the step 9 design and plan for `GOLIVE_OUTCOME_WAIT_S|paused_now|pendingOutcome|outcomeDelayMs|resumedOnce` finds nothing.
7. **`outcome --now` has no SIGTERM handler**, like `measure`. A signal ends the process, the measurement records nothing, and the next tick or golive run measures again.
