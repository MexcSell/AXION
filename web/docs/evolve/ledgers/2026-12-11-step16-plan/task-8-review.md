# Task 8 review: the plan module and the step tick (ed832c2a..d36800c1)

How it was read: the 175 KB diff was read in passes. First plan.ts in full at head (521 lines). Then plan.test.ts (lines 1-800), then the
rules.ts and select.ts diffs, then the screen.ts diff, then the stepcli.ts and command.ts diffs, then the tick.ts and tick.test.ts diffs and the
copies test. Focused checks outside the diff, one per named risk:
- unit.ts: the busy scope, unitActive and its rejections, the sweep and re-list, the heartbeat.
- trial.ts `removeTrialRoot`.
- effects.ts `realProc`: it resolves on a non-zero exit, so `systemctl is-active` on a unit that never existed reads "inactive" and is not a rejection.
- stepcli.ts: the `claimed` type carries `phase`.
- the contract: the summary allow-list, `build` exactly when the pool is built, the two constants.
- server step-events: a 500-row cap, far above the event volume.
- server step-state: answers the newest rules version, so `already_pinned` resolves on the next tick.
- selfimprove.ts: what `served` does.
- loop.ts: `secrets()` is on the real effects.
- the design: abandon is refused while a build unit runs.

Runs: `steps/select.test.ts` (12/12; Task 6's fixture is still green) and one scratch test in the scratchpad that reproduces issue 1. Nothing in the
tree was changed.

### Spec Compliance
- ✅ The seven actions run in the brief's order: ended roots → stop → claimed → oldest pending → next phase → running batch → (unmarked failure) →
  ready. Each tick does at most one action. Every exit is a single action, a wait (`none`), or a `Wait` thrown on a systemd or docker rejection.
- ✅ Every brief test exists and tests what it claims:
  - **Review Focus 1, two tests:**
    - The snapshot-and-replay test runs a new runner, with a new memo, on a cloned store, host and disk. It must produce exactly the writes of the
      real next tick.
    - The crash-at-every-write test (≥ 20 crash points) restarts the runner. It asserts these invariants: no file twice, no mark twice, no unit
      start twice, no select or result twice per attempt, and at most one pin. A refused request always has its failed mark, and no request is
      left open.
  - **Review Focus 4** uses the real `batchStatus` (the `batch: undefined` override) and gets `poolDiffers`. A Retry only checks again.
- ✅ Handoff items:
  - **The pin and the shared function:**
    - `poolIdsSha256` is the one hash. `resolveBuildPool` (Task 4's checker) now calls `buildPoolFile`, the same function the pin uses.
    - `poolFileSha256` is the hash of pool.json's bytes from `fx.stepPool`. v2 = v1 plus the 3 fields, through `step-pin`.
  - **PINNED:** the 8 entries, 13 in all.
  - **stepcli:** `STEP_PLAN_MARKS` and `STEP_WAITING_ON` equal the contract's, and the copies test compares them.
  - **`step status` on schema 2:** it never runs schema 1's `checkPool` on a build pool. It shows the pin state, the plan phases, the fixed failed
    reasons and `ready` with its waitingOn.
  - **select:** it counts only screened batch A tasks, through `screenedA`. batchStatus's `short` uses the same function.
  - **Marks:**
    - a refused phase request writes `failed` first;
    - the ready mark carries the last phase and its attempt;
    - every mark carries waitingOn, checked against `STEP_WAITING_ON`.
  - **Limits:**
    - 2 build starts per UTC day, counted from the start marks, before the claim;
    - one unit per host (the busy check covers `axion-step*-f2-*`);
    - `HEARTBEAT_STALE_MS` is 15 minutes;
    - leftovers are removed before a start, with no claim.
  - **A unit with no end event** gets `stoppedWithout`.
  - **Rejections** from `unitActive`, `trialLeftovers` and `removeTrialLeftovers` throw `Wait`. No mark is written, nothing is claimed or
    started, and there is a test for it.
  - **The plan follows the frozen plan:** `phaseViews` maps only `rules.plan.phases`, and screen.ts gates the A and B chunks on the plan.
- ✅ The `cleanupOk` ruling is met. After an ok end, the unit is confirmed inactive first; an active unit is stopped and checked again. Then
  `removeTrialLeftovers` sweeps and re-lists with `trialLeftovers` (plan.ts:387), before `buildPoolFile` and `stepPin` (:389-405).
  - A failed or unanswered docker list rejects (`listTrial` → null → throw; `dockerOf` turns a proc rejection into code 127). That is a `Wait`,
    so no pin.
  - A count above 0 gives a `left` failure.
- ✅ The tick changes:
  - `isPlan` routes every phased request and `stop` away from `serve`;
  - `publish()` runs `scrubber(redactSecrets(t, secrets))` and fails closed;
  - the f2 and f6 refusals apply to unphased forms only.
- ⚠️ Deviation, accepted: a pending request for a phase outside the frozen plan is refused with no failed mark (plan.ts:417). There is no phase
  of the plan to mark, and Retry cannot apply, so this is reasonable. It is still an exception to "always writes failed".
- ⚠️ Extra scope beyond the brief, judged reasonable, but the controller should know:
  - the tick's F1 freeze accepts schema 2 (tick.ts `freeze`), filling in a reserve pool's hash;
  - the tick serves the unphased F6 `result` in process.
- ⚠️ Cannot verify from the diff:
  - That the server refuses abandon while a build unit runs. Action (1) would otherwise remove the trial root of an abandoned step whose unit
    still runs, and nothing would sweep that step's docker prefix.
  - That the server's unique keys answer `existed` exactly as the fake does: file on (step, phase, attempt), mark on (step, phase, attempt, mark).
  - That Retry files attempt k+1 only after a failed mark, and refuses beyond 3.
  - That at most one frozen step governs at a time.
  - That F2 writes its end event before its process exits. The fix for issue 1 relies on this; it is plausible, because the end is emitted
    in-process before return.
  - The 7 server DB files the controller ran.

**The stale-claim widening (open item, judged): acceptable, not Important.** I traced each case:
- **A claimed in-process F3 select or F6 result after a crash:** `claimed()` (plan.ts:347-354) answers on the next tick. With the attempt's own
  event the phase is done; without it, it fails with `restarted`, always with the mark first.
  - A crash before the start mark is covered too: the claimed request makes the view running and started.
  - The crash test exercises this, and `restarted` is among its allowed reasons.
- **A claimed F2 whose unit never started:** `unitActive` reads "inactive", because realProc resolves exit 3 and does not reject. With no end
  event, the view is `stoppedWithout`, so the leftovers are removed and the request fails on the next tick.
  - phaseViews tests it ("claimed, and no unit"), and the crash test's `retried > 0` shows the window was hit.
- **A claimed `stop`:** `stop()` reads the held stop from `s.claimed` on every tick.
  - With no claimed F2, the stop is finished at once.
  - With a claimed F2, the stop repeats only while the unit stays active. systemd bounds that: TimeoutStopSec=300, then KillMode=mixed's SIGKILL.
- **What can still leave a claim open:**
  - systemd or the mission CLI never answering. That is the intended `Wait`, by ruling.
  - Claimed plan requests of a step that ended: planTick reads only the governing frozen step. This is harmless because the step is over.
- **The old one-hour refusal was itself wrong for plan requests:** it refused with no failed mark, which would have blocked Retry (Task 2 M-5).

- ✅ Seams verified against the real code, not the fakes:
  - **F2 events carry `attempt`:** the emitter at f2-build.ts:569 passes `{ attempt }`, and :266 merges it into every summary.
  - **`runResult(fx, step, attempt, out, err, deps)` matches the plan's default call** (plan.ts:457). It returns 0 on success, and its event
    carries `kind: 'result', phase: 'report', attempt` (f6-release.ts:235), the keys phaseViews matches on.
  - **The server's `step-event` for `plan`** (evolve-missions.ts:1191-1212) checks only mark, phase and attempt. It accepts the aggregate keys
    (`left`, `qualified`, `poolCount`, `capped`, `unscreened`), and a duplicate on the unique key answers `existed: true`.
  - **F2 sets `ok` only when** pool.json's task count equals `qualified` and every task is a train task (f2-build.ts:672-713).
- ✅ Anti-gaming, checked mechanically:
  - the `+` lines of the diff hold only the ids T-901..T-905;
  - the only decimal with 2 or more places is the rule parameter 0.85;
  - the 3 commit messages in the diff header name no id, rate or check.

### Strengths
- Every decision comes from the store, systemd and docker. Nothing comes from process memory, and the replay and crash tests prove that strongly.
- A mark always comes before the request is finished. A resumed action reads the marks before writing, and `existed` is a success.
- Rejections are never read as clean or gone.
- A start that answers badly is checked with `unitActive` before it fails, so a build that did start is never started twice.
- An ok end with a lingering, stale unit is stopped before the pin (d36800c1).
- The heartbeat age is the minimum of the file's age and the time since the claim, so an earlier attempt's stale file never fails a new unit.
- The day limit and the leftovers wait without spending an attempt.
- Reasons are fixed texts of at most 80 characters, checked against `checkStepSummary`. Log lines carry counts only. Refusal words are filtered
  to `[a-z_]`. Unit argv, paths and refs come only from the integers n and k.
- The fixtures are 9xx-only, and `invariants()` asserts that no id appears in any mark.

### Issues

**1. Important — plan.ts:360-361 (`build()`): a successful build can be failed by a read-order race.**
- **What:** `build()` reads the F2 events first, then asks `unitActive`. Suppose the unit writes its ok `end` event and exits between those two
  calls. That window spans one mission-CLI process exit and one systemctl spawn. The tick then sees no end and an inactive unit. phaseViews gives
  `stoppedWithout`, and the attempt is failed and its request refused, although the pool was built.
- **Proof:** I reproduced it. A scratch copy of plan.test.ts's helpers, with one hook that runs `finishBuild` right after the F2 `stepEvents`
  answer, gives marks `["build 1 start","build 1 failed"]` and the request `refused: the build stopped without finishing`.
- **Why it matters:** unattended, this throws away a multi-hour build that succeeded. It spends one of 3 attempts and one of the 2 daily starts,
  and it needs the owner's Retry to rebuild. Each build has one such end, so the odds are small, roughly the window divided by the ~5-minute poll.
  The outcome contradicts the brief ("end says ok → pin; otherwise, when the unit is gone → failed"), and the fix costs two lines.
- **Fix:** ask `unitActive` first, then read the F2 events. The unit writes its end before it exits, so if it is inactive at the first read, the
  later events read is complete.
  - **The same class in `stop()`, plan.ts:316-326:** the end is read before `stopBuildUnit`. A build that ends ok in that window is then failed
    "stopped by the owner", against "a late stop never fails an ended build". Re-read the end after the unit is confirmed inactive, before
    failing.
  - **Regression test:** the hook above, which runs `finishBuild` after the F2 events answer, expecting `build 1 done`.

**2. Minor — plan.ts:443: a busy host spends an attempt.**
- **What:** the claim and the start mark come before `startBuildUnit`. A `busy` answer, because another `axion-step*-f2-*` unit is active, then
  fails the attempt and counts a day start.
- **Inconsistency:** the day limit and the trial leftovers wait without spending anything, but this host-state check spends an attempt.
- **Likelihood:** rare while abandon is refused during a build. A unit that lingers from another step, or a manual run, would burn attempts.
- **Fix:** run the same `list-units` busy check before the claim and wait (`null`), as for the day limit.

**3. Minor — plan.ts:324, :379, :305, :433: some waits answer `served` with no write.**
- **What:** a unit that will not stop answers `served` on every tick.
- **Why it matters:** in selfimprove.ts:656 the early part's `served` ends the whole tick, screening included. Each such tick also blocks for up to
  `STOP_MS` in `systemctl stop`. systemd's SIGKILL after TimeoutStopSec bounds this, so it is not a deadlock. But it is the one place where "a
  step that waits never starves the rest of the runner" (the header comment, plan.ts:11-12) does not hold.
- **Fix:** answer `none` when nothing was written. Then the memo's quiet window spaces out the retries too.

**4. Minor (documentation) — plan.ts:417.** Note the "phase not in the plan: refused without a mark" exception in the handoff or ledger. Also
record the two extra tick behaviours from the spec section above (the schema 2 F1 freeze and the in-process unphased F6), so Task 10 and the
whole-branch review know about them.

**5. Minor — tick.ts `kindOf` and plan.ts:221: phased requests and `stop` on a step that is not a frozen schema 2 step are never answered.**
- **What:** `isPlan` takes these away from `serve`, but `planTick` returns `none` unless the step is frozen with schema 2 rules. So on a draft or a
  schema 1 step they stay pending. The base refused them unclaimed, and tick.test.ts now asserts that they sit.
- **Why it matters:** this is harmless only if the server never files them there. A `stop` on a draft is the plausible case.
- **Fix:** refuse a phased request or a `stop` on a step that is not a frozen schema 2 step, with a fixed reason. Or confirm the server refuses to
  file them (⚠️ cross-task).

**6. Minor — plan.ts:406-407: `qualified` and the pool count are recorded but never compared.**
- **What:** the done mark records `qualified` from the end event and `poolCount` from the pool.json it pinned, without comparing them.
- **Why it matters:** F2 only ends ok when they are equal. A mismatch at pin time means the file changed after the end, or came from another
  attempt.
- **Fix:** fail `poolUnreadable` when `typeof end.summary.qualified === 'number' && end.summary.qualified !== pool.count`. That is a cheap guard
  against pinning an unverified pool.

**7. Minor — plan.ts:339: a stored reason is copied without a check.**
- **What:** `failed.reason` from a stored mark is copied into the request's refusal reason without the `PLAN_REASONS` membership check that
  command.ts applies.
- **Why it matters:** only the runner writes plan marks, so the risk is low. A guard keeps "error texts are fixed" true on its own terms.
- **Fix:** use `known.includes(failed.reason) ? failed.reason : PLAN_REASONS.refused`.

### Assessment
**Spec compliance:** ✅
**Task quality:** Needs fixes
**Reasoning:** The state machine, the crash and replay safety, the pin and the ruled checks are all sound and well tested. The widened stale-claim
skip leaves no claim waiting forever. One proven read-order race in `build()`, and the same class in `stop()`, can fail an F2 that succeeded. It
is a two-line fix with a regression test, and it should land before this runs unattended.
