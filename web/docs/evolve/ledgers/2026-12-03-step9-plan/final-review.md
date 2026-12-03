# Step 9 final whole-branch review (evolve-step9, 4b1cd026..71950d2b)

Reviewer: Senior Code Reviewer (read-only; nothing run that mutates the host or the worktree). Inputs: the spec
(`web/docs/evolve/2026-12-03-step9-design.md`), the plan, the ledger, the per-task reviews, the 16-commit diff
(`review-4b1cd026..71950d2b.diff`), and the real code paths around the diff. Read-only host evidence: `axion-guard status`,
`axion-evolve status`, `/srv/axion-evolve/runner-history.jsonl`, and the agent repo `/srv/axion-evolve/repo.git`.

## Strengths

- **One meaning for 0, checked end to end.** The contract (`EVOLVE_LIMITS.min = 0`, `EVOLVE_LIMIT_MINS`, `EVOLVE_BENCH_CYCLES 0..20`,
  `EVOLVE_BENCH_WEEKLY 60..10080`), the shared zod schema (`zeroOr`, used by both PUT /evolve/settings and `settings-set`), the DB
  (0072 CHECK 0..20, new column with its own CHECK, no range CHECK on the four limits), the runner's copy (`DbSettings`,
  `effectiveLimits`, `cyclesPerDay`, `weeklyBudgetMin`) and the page (`limitErrors`, `benchErrors`) agree on every range. A value
  between 0 and the old minimum is refused in the API, the CLI and the page alike.
- **Absent is never 0 (S9-R3), on every reader.** Limits: absent/`null`/negative → `ConfigError` → paused. Cycles: absent, not an
  integer or negative → `'off'`. Weekly: absent or no row → 240; `null`, a string or a negative → `ConfigError`, which
  `populationTick` catches and turns into "not started" (fail closed). Status prints `off` / `?` for these, never "no limit".
- **No-limit is `null`, never `Infinity` (S9-R4).** The compiler forces every comparison through `underLimit`; the sync and
  the scorecard carry 0 through `limitNum`, which the CLI's `int4` schema (`min(0)`, evolve-missions.ts:643-655) accepts, so
  one no-limit value can never drop a whole sync envelope. A step 8 CLI has the same `int4` schema, so a step 9 runner syncing
  to a rolled-back image is fine too.
- **Review Focus 1-5 all hold:**
  1. A step 8 `config` has no `benchWeeklyMinutes`, so the runner reads 240. This is pinned (limits.test.ts, selfimprove.test.ts).
  2. `pauseOnStreak`/`streakPause` return early on `null`. `approve`'s `?? HOST` trap is avoided explicitly (loop.ts:2047).
     Startup reads the stored limit and falls back to the host 2 if the settings are unreadable.
  3. In `benchStopReason`, a claimable mission still stops the bench with `changesPerDay 0` (bench.ts:272). This is tested with
     500 claims today.
  4. `wallMs = lim.wallMs ?? HANG_GUARD_MS`. `capMs` never collapses to 60 s. The Workshop clamp follows `noEngineerLimit` only
     for real changes. Bench tasks stay at min(setting, 30 min) (`benchCapMs`) per the controller ruling, so a run stays
     comparable with the base's recorded runs.
  5. The sync carries 0.
- **The weekly-budget memo (fix round I2) is careful.** It is keyed on base and setting, so a raised budget is read at once.
  The `budget` line is written once a day, so 20 cycles a day or 0 cannot burn a slot or write a line every 30 s.
- **golive.sh matches the real outputs.** I checked the parsers against the real `formatStatus` (guard cli.ts:282-301), the
  runner's `status` and `pause` (cli.ts:550-560, effects.ts:1191-1202: PAUSED is trimmed, so the line ends `: golive <sha12>)`),
  `guardBusy` (pid liveness, so a killed deploy reads idle), and `acquireLock` (the file is unlinked between ticks, so
  `runner lock: free` is reachable). `outcome_pending` was run against the real history: every live end since step 6 has its
  outcome line. The script prints mission ids only, never a bench task id. Its signal handling (setsid around install and
  deploy) and its "resume only our own pause" rule are sound. `evolve/golive.sh` is committed 100755. A worktree gitfile works
  as `<git-dir>`.
- **Migration 0072 is expand-only for the step 8 image.** The step 8 store selects named columns, so the new column is
  invisible to it. The constraint name matches 0067's inline check. The live row (cycles 2, limits at defaults) gets 240 and
  keeps its values.
- **Anti-gaming.** No new reason, line, page or CLI output names a task, a per-task result or a repeat subset. The new texts
  are minutes, counts and mission ids.

## Issues

### Critical

None.

### Important

**I1. golive's outcome wait resumes the runner into a full tick, and golive's re-pause then kills whatever that tick started.
This includes the revert of a change the measurement just found bad.**
Where: `evolve/golive.sh:219-260`, with `evolve/runner/loop.ts:1714-1745`, `loop.ts:1277-1281` and `outcome-tick.ts`
(`pendingRevert`).

What happens:
- `resume_checked 4` lifts golive's pause, and the next tick measures the newest live change.
- The tick re-reads PAUSED only once, right after the measurement (loop.ts:1723-1729), about 1-3 s after the `outcome` line.
  golive polls every `GOLIVE_POLL_S` (10 s), so in most runs the tick carries on before golive pauses again.
- Carrying on, the same tick does whatever work is next:
  - It files and claims the revert the measurement filed (loop.ts comment: "a revert it files is claimed by `next` below in
    this tick").
  - Or it claims a queued owner or idea mission.
  - Or it runs an idea round.
  - Or, new with S9-R9 (ideas on, no round due), it starts a self-improvement cycle.
- golive's pause then lands within 10 s, and the claimed work hits its next `checkpoint` → `Stop`, which finishes the mission
  **failed** (loop.ts:1277-1281; `stopReason` includes PAUSED, loop.ts:611-614). Concretely:
  - **A revert.** It gets one attempt and is stopped before or after its typecheck. Its commit already has a `revert_filed`
    line, so `pendingRevert` counts it closed and never files it again. golive then deploys `<sha>` on top, and the
    **measured-bad change stays live and unreverted**. (After golive's deploy, `inLiveCode` also finds no runner `deploy` line
    to walk, as the T4 re-review noted.)
  - **An owner mission.** The engineer runs to its end (up to 30 min, which golive waits through), then the mission is failed.
  - **A cycle.** Its `start` line takes one of the day's slots (`cyclesToday`), and a stopped run counts toward S7-R12's 2 per
    day.

The ledger ruling "a reverted/revert_filed outcome does not block golive: the revert mission is filed and queued; after the
resume the runner reverts it" rests on a false premise: the revert is claimed in the resume tick, not left queued.

What is traced and what is estimated:
- Traced in the code: the same-tick claim, PAUSED → `Stop` → `failed`, a revert's single attempt, and `revert_filed` closing
  `pendingRevert`.
- Estimated, not reproduced: the timing ("about 1-3 s between the outcome line and the pause re-read, against a 10 s poll, so
  in most runs"). Even if golive won the race often, any run in which it loses fails the claimed work.

Why it matters: golive's purpose is a go-live that loses nothing. The state that triggers this path (a change went live while
golive's pause was in force) is the common one golive was built for (the M-239 case). Each occurrence can fail a real mission
or leave a measured-bad change live. Measured verdicts are about 6% `reverted` on the host (2 of 34).

Fix (pick one; (a) is the real fix, (b) is an acceptable interim):
- (a) **Measure without resuming.** Add a runner command, for example `axion-evolve outcome --now`. Under runner.lock it runs
  `outcomeTick` once while PAUSED (it still honours the Settings pause, a run halt and the quota). It may file a revert but never
  claims anything. golive calls it while paused instead of resume → wait → pause. This is the same principle as ruling C3,
  "measuring is not new work".
- (b) **Interim.** Drop the resume: keep the warning ("M-x goes unmeasured"), which is the step 8 status quo, and go on.
- In both cases, if the outcome line is `reverted` or `revert_filed` (or a revert mission is queued), golive should stop before
  step 6: its own pause is lifted, exit 3/4, "let the revert run first, then run golive again". Otherwise it deploys on top of a
  change it knows is bad.
- Update the ruling and S9-R7 in the design.

### Minor

**M1. The design doc still carries the false S9-R7 premise (fix before merge, docs only).**
`web/docs/evolve/2026-12-03-step9-design.md:73-75` still says "a change's outcome check runs in the same tick as its end, so no
code change". The ledger says S9-R7 was amended, but no commit touches it. §4 step 4 does not mention the outcome wait, and
S9-R4b has no bench-cap exception (the controller ruling: bench tasks stay at min(setting, 30 min)). The spec is binding, so it
should say what was built (and, after I1, what golive does with a pending or bad outcome).

**M2. `golive.sh:310-321`: every non-zero `axion-guard deploy` is reported as "the Guard rolled back by itself", and old live
is reinstalled.**
That is right for exit 1 rejected or rolled back, exit 3 and exit 4: live is still old. It is wrong for the Guard's
double-fault exits, where the Guard throws with `deploying` left on disk:
- `deploy.ts:400-404`: advance threw and `liveSha()` failed too; evolve/main may be at `<sha>`.
- `deploy.ts:447-458`: the switch back failed; state.json names the candidate active.

There, the re-install of old live is refused by install.sh itself (`guard_deploying`, install-lib.sh:245ff, keys on state.json
`deploying`; exit 2, before it touches anything). golive then takes its "re-install FAILED" branch and ends with exit 7:
runner stopped and paused, "installed = UNKNOWN (the tree may be mixed)".

The end state is safe. In fact installed = `<sha>` (step 7 succeeded and the refused re-install changed nothing), and the
Guard needs `axion-guard rollback`. The defect is only the misleading wording: "rolled back by itself", "the tree may be
mixed". It is rare.

Fix (cheap, optional): after a failed deploy, read `guard_state`. If an UNFINISHED DEPLOY shows, skip the re-install and exit 7
with "the Guard left an unfinished deploy: axion-guard status, then axion-guard rollback; installed = `<sha>`, the runner stays
stopped and paused". This is the ledger's deferred "every deploy failure reported as rolled back", confirmed as wording only.

**M3. The rollback note for stored 0s must name the real effect (go-live note, not code).**
A step 8 *runner* (a manual reinstall of the step 8 runner, not a Guard rollback of the app image) does not fail as a stopped
loop:
- `wallMinutes 0`: it claims a mission and fails it at the first checkpoint (`elapsed() >= 0`, 4b1cd026 loop.ts:864), one
  queued mission per tick.
- `engineerMinutes 0`: every engineer run gets 60 s.

This happens only after the owner has stored a 0 and someone then downgrades the runner. It cannot happen at golive's exit 7
re-install, because a step 8 API refuses those 0s, and none is stored now. The step 9 report should say: "before installing a
step 8 runner, set every 0 back to a number".

**M4. Go-live precondition: `benchCyclesPerDay 0` flips meaning at 0072.**
Today the step 8 page offers 0, meaning "no cycles". After step 9 the same stored 0 means "no limit: back to back". The live
row is 2 now. golive does not check it, so the go-live note (or golive step 1) should re-check that the stored value is not 0
right before the deploy.

**M5. golive.sh: a stale `pending (deploy in progress)` line with no UNFINISHED line while the Guard is idle (a deploy killed
after the CLI wrote `pending` but before the core wrote `deploying`; guard cli.ts:652) is waited on for 90 min.**
golive then exits 4 instead of refusing at once. The end state is safe (paused, nothing stopped). Optional: treat "pending +
guard: idle" on two polls like the stale UNFINISHED marker.

**M6. Leftover hard-coded or stale 240 for the weekly budget (missed-site sweep).**
- `population.ts:287-295`: `budgetCheck`'s `oneOff: false` branch still enforces `POPULATION.weeklyEngineerMin`. It is dead
  today (both callers pass `oneOff: true`), but a future caller would silently ignore the setting and 0. Remove the branch.
  This is T2 M1.
- `rejudge.ts:9`: the header comment still says "the week's 240".

No page, CLI line or prompt still shows or enforces the old constant.

**M8. S9-R9 with the runner lock and the bench overlap: what holds, and one consequence beyond the spec's stated cost (Minor,
a note).**

What holds:
- An idea round that is due still runs first (`ideaTick` before `selfImproveTick`).
- A filed idea is claimed in the same tick, never benched.
- The day cap and `capIdle` are unchanged.
- `benchStopReason` still stops a run between tasks when a mission is claimable. With `changesPerDay 0` it is never "capped"
  (Review Focus 3).
- The population tick's early returns keep an idle tick cheap. This now matters more, because with ideas on it runs on every
  idle tick.

The consequence: while a cycle holds runner.lock (up to the 3 h cycle wall), no tick runs. So with ideas on, idea rounds and
the filing of a thumbs-down revert request wait for the cycle. Only a mission that is *already claimable* (an owner request, or
a revert the outcome check filed earlier) stops it, between tasks. A thumbs-down given during a cycle is filed only after it.
`benchStopReason` deliberately does not stop for an unfiled request (bench.ts:240-245).

This was already true with ideas off. S9-R9 extends it to ideas on, and it is the spec's stated cost ("fewer idea changes per
day while cycles run"). The thumbs-down delay is not stated there and should be added to the help or the report. No code change
needed.

**M7. Go-live head ≠ the reviewed head.**
Live is `de4f9607` (M-240, M-241 went live after step 8). It is not in the AXION repo, so golive step 2 refuses until
evolve/main is merged into the step 9 branch. The overlap is nil: M-240/M-241 touch only `web/src/features/agents/*` and two new
`web/scripts/*.mjs`, and there is no second 0072. Still, the merge commit is what goes live, so it needs its own tsc and suite
run (and the e2e list check, if those scripts were registered).

## Triage of the ledger's rulings and deferred minors

| Ledger line | Must fix before merge? |
|---|---|
| Preflight ruling: T1 ∥ T4, T2 ∥ T3 in parallel worktrees | No (process; the merges are clean, disjoint files) |
| Ruling: recon folded into the plan; misses caught by review | No. This review's sweep found only M6 (dead code and a comment) |
| T1 minors: test title count, API message assertion, `zeroOr` comment (task-1-review M3-M5) | No (cosmetic or test-only) |
| T1 minor 1: `BENCH_CYCLES_CEILING` change leaves T1 alone red, with nothing to merge between T1 and T2 | No. Resolved: T2 is on the branch and the runner is green |
| Ruling: 0072 down does not reset stored 0s; a step 8 image reads them fail-closed → report note | No code fix. The note must exist before go-live and must say "claims and fails missions", not "stopped loop" (M3) |
| Ruling: subagents get no test-DB env; DB tests only in the controller's suite | No, provided the controller's full server suite and tsc on the final head are green (still running at review time) |
| T4 ruling on minors folded into round 1 (UNFINISHED DEPLOY → exit 4 at once; validate GOLIVE_POLL_S/WAIT_S; `commit: unknown` → exit 3) | No. Done (stale marker on two reads while the Guard is idle, after round 3; `positive_number`; `live_commit` requires a 40-hex sha) |
| Ruling on T4 I3: golive waits for the last live change's outcome line (resume own pause, wait ≤10 min, pause again) | **Yes, rework before golive is used** (I1): the resume window fails claimed work |
| T4 minor (deferred): pause-fail exit 2 says "nothing changed" when the pause was written | No (rare; the last line names the pause state) |
| T4 minor (deferred): every deploy failure reported as "rolled back" (M2) | No. Wording only: on a Guard double fault install.sh refuses the re-install, so the host ends stopped and paused with installed = `<sha>`; the last line misstates it. Optional cheap fix |
| T3 minor (deferred): Revert test uses a stored invalid value as a stand-in for an empty box; BenchForm remount key | No |
| T3 minor (deferred): BenchForm key remount drops a draft; web-parts:85 readability | No (low impact, same pattern as LimitsForm) |
| T1 follow-up ruling (evolve5-attacker-api 48) | No. Done (322f538b) and green in the controller's run |
| T4 minor (deferred): M2 wording, M3 pause written-then-failed, decimals in env waits | M2 → see above; M3 and decimals: no |
| Ruling: a reverted/revert_filed outcome does not block golive | **Yes**: false premise (the revert is claimed in the resume tick and then failed by golive's re-pause). Fix with I1 |
| Ruling: bench task cap = min(setting, 30), 30 when 0 | No. Implemented and tested; record it in the design (M1) |
| T2 minors M1-M5 (task-2-review) | M1 → M6 here, recommended; M2-M5 no |
| T2 minor (deferred): budget memo delays a cycle or the new day's budget line ≤15 min | No (bounded, documented) |
| Ruling: exit check 1 needs status to print cycles/day and weekly minutes | No. Done (`selfImproveLimitLines`) |
| T4 minor (deferred): golive.sh:178 comment; "unreadable" wording for a missing paused line; the SIGTERM test no longer hits the race window | No |

## Declined to judge

- `axion-evolve status`'s "last entries of runner-history" prints `bench solved` / `bench unsolved — judge` lines (per-task
  results in task order). This is pre-existing (unchanged context, step 7/8) and not touched by step 9. Worth a separate look
  against the anti-gaming rule.
- That a `Stop` ends a claimed mission `failed` (loop.ts:1277). This is pre-existing pause semantics; it is used here only as
  evidence for I1.
- The Guard's deploy, rollback and migration internals, and install.sh's own steps. They are not changed by step 9; I relied
  on their contracts as written.
- S9-R1's weakening of C2: an administrator can now lift a ceiling. Owner-ordered; the spec accepts the cost.
- Whether 4 h is the right hang guard, and the 15-min budget memo length. These are spec and controller rulings with
  stated costs.
- Fewer idea changes per day while cycles run (S9-R9). This is the spec's stated cost. I judged its interaction with golive
  (I1) and with the lock and the bench overlap (M8), not whether the trade is right.
- Whether the page fits 1440×900 and how it looks. I cannot render it here; I relied on task-3-rereview's screenshots.
- `web/scripts/api-evolve-strategy.mjs`'s new check (`getByRole('radio').count() === 0` on the whole page). Not run; it is a
  browser script.
- golive when somebody else lifts a pause that was already there before golive started, mid-run. This is outside §4's
  defined end states; the last line reports the state.
- The unprotected `systemctl` calls and SIGPIPE (T4 re-review). The end states are safe and reported; the tmux advice covers
  them.
- The step 4 (non-population) self-improvement path. It is not the live path (live has the population commands); I checked
  it only for the day-cap arithmetic.
- Exit checks 5 and 6 (step 9 went live with golive in one command; the loop kept shipping). These are post-merge, go-live
  evidence.

## Assessment

**Ready to merge: With fixes.**

The settings work (Tasks 1-3) is correct across the task boundaries: the ranges, the meaning of 0, absent handling, and the
int4 sync. A step 9 runner on a rolled-back step 8 image reads an absent weekly budget as 240 and absent cycles as off.

The reverse direction (a step 8 runner reading stored 0s) never fails open. But with wall or engineer 0 it claims and fails
missions, so it needs the rollback note (M3).

The settings work can merge once the controller's full server suite and tsc on the final head are green.

golive.sh (Task 4) must not be used for the go-live until I1 is fixed. Its outcome wait resumes the runner into a full tick,
and its re-pause then fails whatever that tick claimed. That can include the revert of a change just measured bad, which then
stays live.

Fix M1 (the design text) in the same pass. M2, M5 and M6 are optional. M3, M4, M7 and M8 are go-live or report-note items.
