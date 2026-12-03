# Step 9 fix wave re-review (71950d2b..0b43756c)

### Finding Verdicts

- **I1: golive's resume for the outcome wait handed the runner a full tick.** ADDRESSED.
  - `evolve/golive.sh:246-276`: resume → wait → re-pause is gone, and so are `paused_now` and `GOLIVE_OUTCOME_WAIT_S`. After `wait_idle`, golive runs `axion-evolve outcome --now` while paused, whoever paused.
    - rc 4 is retried every POLL_S until `past_deadline` (GOLIVE_WAIT_S), then exit 4.
    - `outcome_reverted` (golive.sh:167-177, called at :264) looks for a `reverted` or `revert_filed` line after the mission's newest live end, for any rc. If one is there, golive resumes only when `WE_PAUSED=1` and exits 3 before step 5/6.
  - `evolve/runner/cli.ts:456-477`: `outcomeNow` takes `fx.lock()` (rc 4 if busy), then calls the same exported `outcomeTick` (outcome-tick.ts:354) with `ignorePaused: true`. No logic is copied.
    - It never calls `missions.next`/`finish`, `ideaTick`, `chatCheckTick`, `selfImproveTick` or `fileRevertRequest`.
    - Inside outcomeTick, PAUSED is read in only one place: `measureWaiting` → `stopReason` (outcome-tick.ts:194). With `ignorePaused`, that read is skipped (loop.ts:614-617). Stopping, the quota pause and the run halt still stop it.
    - `runHalted`, `writeMission`, `fileOutcomeRevert` and `applyOutcomeBrake` do not read PAUSED.
  - What it writes is exactly the tick's: the same `tick()` body.
    - The outcome line and the outcomes.jsonl record.
    - The `revert_filed` line through `fileOutcomeRevert`.
    - The mission note.
    - The brake.
    - `retryRevert` for an older needed revert.
    - With the switch off, the SKIP_SWITCH_OFF line and no mission write (FW-a).
  - `res.pending`/`res.wrote` are set only after the tick's own decisions (outcome-tick.ts:429-434, 458-463, 512-517). The loop reads only `measured`/`revertPending` (loop.ts:1721), so tick behaviour does not change.
  - Checked against tickBody (loop.ts:1633-1724), the state the tick sets before `outcomeTick`:
    - config: read once, passed as `cfg`; same object shape.
    - Image support and the Settings pause: refused up front with exit 1, matching outcomeTick's own early returns and tickBody:1713.
    - Quota: the same exported `quotaReason`, including the expiry side effect (note line).
    - Run halt: not checked before outcomeTick in the tick either. outcomeTick's own `runHalted` (C5) holds; a skip line is still written under a halt, as in the tick.
    - Limits: outcomeTick gets no `limits` from the tick either, so `OUTCOME_LIMITS` applies in both.
    - Inject: false.
  - What `outcome --now` skips (settle, `s0.pending`, `guardDeploying`, `effectiveLimits`/`streakPause`, the post-tick `syncIfChanged`) is listed as Minor below. None changes what is written, for golive's call: `wait_idle` has just confirmed runner lock free, guard idle and `guard_state = none`, and the paused service ticks keep settling, because settle runs before the PAUSED check.
  - Focused run: `node --test --test-name-pattern="outcome --now" evolve/runner/cli.test.ts` → 8/8 pass (at 0b43756c).
- **M1: design doc updated.** ADDRESSED.
  - `web/docs/evolve/2026-12-03-step9-design.md`: S9-R7 is rewritten (outcome --now while paused, exit 3 on a revert, the step 9 go-live unmeasured, cost line).
  - S9-R4b has the bench-cap ruling: min(setting, 30), 30 at 0.
  - §4 step 4 has the stale-marker and outcome --now lines; §4 step 8 has the not-settled / re-install-failed line.
- **M2: last line on a Guard double fault states the end state exactly.** ADDRESSED.
  - `golive.sh:327-346`: after a failed deploy (:329 re-read, :330-335 not settled, :336-340 re-install failed), golive re-reads `guard_state` and `live_commit`.
  - Not settled → no re-install; INSTALLED = `<sha12>` (re-install not tried); LIVE = "not settled (commit X, deploy state S)"; exit 7, runner stopped and paused.
  - Re-install failed → "the Guard rolled back: live is still <old>" plus INSTALLED = "UNKNOWN (<sha12> if install.sh refused…, else partly <old>)". "Rolled back by itself" and "mixed" are gone from that path.
  - golive.test asserts both exact last lines.
- **M5: a lone stale `pending (deploy in progress)` line with the Guard idle → exit 4 with an owner message (two reads apart).** ADDRESSED.
  - `golive.sh:128-143`: `stale_marker` matches the lone pending line with `guard: idle` and sets STALE_PENDING.
  - Step 2 reads it twice, POLL_S apart (golive.sh:207-210). `wait_idle` needs two consecutive polls.
  - A healthy deploy holds the Guard lock while `pending` is on disk (guard cli.ts:652-664), and `finish`/`settled` drops `pending` (cli.ts:316-319). So a running or finished healthy deploy never trips it.
  - Tests cover: step 2, during the wait, and a running deploy waited through.
- **M6: the dead 240 branch of budgetCheck removed; one-off cap kept.** ADDRESSED.
  - `population.ts:287-291` is the one-off cap only. Both callers (oneoff.ts:235, 299) pass the usage object, and there are no other callers.
  - The rejudge.ts:9 header names the setting.

### New Breakage in the Fix Diff

No Critical or Important problems.

Minor:
1. `cli.ts:456-477`: `outcome --now`, used on its own, skips the tick's earlier gates.
   - The gates: `s0.pending` (a runner deploy still open), `guardDeploying` (an unfinished Guard deploy), unreadable or invalid settings (`effectiveLimits` fail-closed), and the rollback-streak pause.
   - It can then run the measure next to an open or unfinished deploy: `measureWaiting` waits on a busy Guard up to 30 min, or it writes a permanent `skipped` (not live) line.
   - golive is not exposed, because `wait_idle` checks `guard_state = none` right before the call.
   - Optional: refuse when `fx.guardDeploying()` is non-null.
2. `golive.sh:264-267`: when the measurement says `reverted` but `fileRevert` failed, there is no `revert_filed` line yet. golive still exits 3 with "a revert was filed for M-x". The action is right: the resumed runner retries the filing (revertPending). Only the wording is wrong.
3. `outcome-tick.ts:249`: `revertTries` is per process. A filing failure inside `outcome --now` does not count toward the service's OUTCOME_REVERT_TRIES. This is bounded by the 24 h staleness give-up.
4. `cli.ts:456`: `outcome --now` does no scorecard `syncIfChanged` of its own. A later service tick's sync carries the new outcome (loop.ts:1627). A paused tick passes `outcomes` undefined, so the stored switch state is kept (loop.ts:1575).
5. `golive.sh:251`: `otmp` is not removed if a signal arrives during `outcome --now`. This is cosmetic.
6. `cli.ts:458-466`: if `fx.missions.config()` (or `quotaReason`) throws, `outcomeNow` does not catch it.
   - The tick fails closed (`paused`) instead.
   - The top-level handler (cli.ts, `isMain` block) sets exitCode 1. It never sets 2 or 4, which golive reads as "older runner" or "busy".
   - So golive warns "not measured" and goes on, which is acceptable.
7. `cli.ts:450-479`: the `outcomeNow` block was inserted between `benchLine`'s JSDoc (:450) and `benchLine` (:479), so that comment now sits above `outcomeNow`. This is cosmetic.

### Out-of-Scope Observations

- The M2 deviation, which the ledger accepted: a deploy that throws before the core writes `deploying` leaves `pending` alone. golive then takes the not-settled branch and tells the owner "axion-guard rollback once no deploy runs", which answers "nothing to do" for a lone pending. The end state reported is exact; the owner hint is incomplete.
- `retryRevert` can file a revert for an older mission inside `outcome --now`. golive checks only the newest pending mission, so it deploys over the queued revert. This is covered by the ledger ruling "a revert already filed and queued is claimed after golive's resume": no change.

### Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage.
