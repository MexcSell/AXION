# Step 11 final whole-branch review (9ae101c2..092b2e2e, 10 commits)

Reviewer seat: final, whole branch. Read: design (S11-R1..R7, §2, §4), plan (Global Constraints, Review Focus), progress ledger,
task-1..4 reviews and the task-3 re-review, the full diff of `evolve/` and the two docs. I also read the code around the diff:
`runForever`/`tickBody`, `stopReason`, `benchStopReason`/`guardTestWaiting`, `oneoff.ts` waits, `rejudge.ts` holds, the
runner's `guardTest`/`spawnGuardDetached`, `install.sh` and `install-lib.sh runner_running`, the whole `golive.sh`, and the
server's `evolve-missions.ts` `finish`/`progress`/`approved`. M-251/M-253 (merge 092b2e2e) were read only for conflicts with
step 11.

Checks run:
- runner suite `node --test --experimental-strip-types *.test.ts`: **764/764 pass**
- guard suite, golive.test.ts included: **317/317 pass**
- a scanner probe in the scratchpad (see Minor 5)
- a bash+node probe: does a detached child of `axion-evolve` inherit golive's lock fd 9? No. Node's children do not get fd 9.
- anti-gaming grep of every added line, against the real bench task ids and judge test file names from
  `evolve/bench/tasks*.json`: 0 hits

## Strengths

- **The approval stays bound to the approved patch.** S11-R3's binding is the strongest part of the branch:
  - Both patch ids are computed from git at approve time.
  - The replay must be exactly one commit whose parent is live (`effects.ts replayHeld`).
  - The ref is create-only and written only after the ids match. The loop checks the ids again and deletes a ref whose ids
    differ.
  - The worktree is always removed, git runs with hooks off and a clean env, and before `approved` nothing on the mission
    changes.
  - The replayed sha is carried consistently through the proof, the deploy line, the Guard's `--approve`, the end, re-held
    and unsettled lines, the churn record and the mission's `evolve.commit`.
  - I checked the server side the fakes do not cover. `finish` and `progress` (`assertRunningChange`, `write`) never compare
    `evolve.commit` with the stored one, and `outcome`/revert filing key on the mission's *current* commit. A clean replay
    can therefore finish `completed`, and the outcome check and thumbs-down revert then address the replayed sha. No
    validator rejects the new `replayed` event or a `-r<k>` ref (`isPlainRef` only).
- **The marker only ever idles the runner.** The tick returns `halted` right after the PAUSED and quota checks, before any
  claim, idea, one-off, re-judge or cycle. The bench checks it between tasks, ahead of the day cap. `parseApproveMarker`
  never throws and ignores a dead pid, an aged, future-dated or malformed file. `clearApproveWaiting` removes only a file
  that names its own pid. `stoppedToday` mirrors the `MISSION_CLAIMABLE` exemption at its only use site.
- **golive's lock is taken right.** It is taken before step 1 and before any CLI call. Fd 9 is closed for `run_critical`'s
  children and its `tail`. The takeover regex is anchored to the exact `axion-evolve pause` format and requires
  `quota pause: no`, and the failure paths still never resume. `emit` cannot fail the script.
- **S11-R6 is minimal.** `testCapMs` applies only in scripts mode, and a deploy's checks keep `checksTimeoutMs`.
  `run-checks.sh` has no inner overall timeout that would make the cap moot, and `MAX_TEST_FILES` = 100 admits 68 scripts.
- **S11-R1 is minimal.** Only the fetch rule sees the rewritten line. The URL rule and every other rule see the original
  line. App code is unchanged (a `startsWith('web/scripts/')` test; lookalike prefixes are tested).
- **The tests check behaviour, not mocks.** Examples: the real-git `replayHeld` tests with a single-worktree assertion, the
  golive fd-9 `/proc` test, and the cap read from the actual docker `run` call.

## Issues

### Critical (Must Fix)

None.

### Important (Should Fix)

1. **A waiting approve can take `runner.lock` inside golive's window, so `install.sh` refuses and golive ends exit 6 with
   the runner stopped and paused.**

   Code: `evolve/runner/loop.ts:2048` (the wait loop), `loop.ts:2091` / `2098` (replay before `stopReason`),
   `evolve/install.sh:28`, `evolve/golive.sh:273-287` / `352` and the install step.

   *What happens:*
   - golive pauses (step 3), waits until `runner lock: free` (step 4, polls every 10 s), then runs step 5, `systemctl stop`
     (step 6) and `install.sh` (step 7).
   - `install.sh:28` refuses (exit 2) while *any* live pid holds `runner.lock`. `runner_running` says so explicitly: "an
     `axion-evolve once/approve`".
   - The approve wait loop never looks at PAUSED. It retries `fx.lock()` every 5 s for up to 60 min (the new default).
   - Once it holds the lock, approve now runs `replayOnto` **before** `stopReason`. A paused approve therefore holds the lock
     for a worktree add, a cherry-pick and two diffs (seconds). If the replay fails it also asks the mission CLI for a
     requeue (a docker run, up to 120 s). Only then is it refused with "the runner is paused".
   - So an approve waiting when golive starts races golive's idle check. If golive wins, the approve very likely takes the
     freed lock (5 s poll) during golive's steps 5-7, which take seconds.
   - If it holds the lock at `install.sh:28`, golive says "install.sh FAILED … the tree may be mixed … do not restart
     anything" and exits 6, with the runner stopped and paused. In fact `install.sh` changed nothing, since it refused at its
     first check.

   *Why it matters:*
   - Before step 11, approve gave up at once, so this window was practically unreachable.
   - Step 11 makes approvals wait by default, and §4.2 sends golive lines while "the runner is … in a cycle", which is
     exactly when an approve is likely to be waiting.
   - Nothing wrong is deployed, so this is not Critical. But the loop stays stopped until someone reruns golive, and the owner
     gets a scary paste request. That is the cost this step exists to remove.
   - The approve itself is also wasted: it is refused, and the owner must run it again.
   - Step 11's own go-live is not exposed (the installed step-10 approve has no `--wait`). Every later golive is.

   *Fix (small, in one block):*
   - (a) In the wait loop, before each `fx.lock()`, read `fx.paused()` and the quota pause. If either is active, end the wait
     at once: exit 4, "the runner was paused while this approve waited (…); nothing changed, the change stays held; approve
     again after the resume". The marker goes in the existing `finally`.
   - (b) Move `stopReason` ahead of `replayOnto` (this is deferred Task 4 minor 1). A paused approve that does get the lock
     then releases it in milliseconds, with no `replayed` line, no worktree and no requeue.
   - Tests:
     - PAUSED appears during the wait: the lock is never taken and the marker is removed.
     - Lock free + PAUSED + main moved: refused, `replayHeld` never called, no history line, no mission write.

### Minor (Nice to Have)

1. **`--wait` allows 240 min, but the marker counts for only 3 h.** Code: `cli.ts:162`, `config.ts:129`, `effects.ts:484`.
   - After 3 h the next tick deletes a live approve's marker as stale. The runner then resumes claiming while the approve
     waits on, competing only between ticks.
   - Fix: cap `--wait` at 180, or rewrite the marker's `since` at each 5-minute note.

2. **An approve stop of an A/A, seed or re-judge run is counted, and two such counted stops hold the day's cycles.**
   Code: `oneoff.ts:92`, `oneoff.ts:380-385`, `rejudge.ts:308-310`, `selfimprove.ts:722-723`.
   - S11-R2 exempts only the cycle purposes, the same as S10-R7. A test pins this, so it is per spec.
   - But two counted stops of the same one-off purpose on a day make `oneOffStep` wait ('skipped'), which returns before the
     cycle. Two counted re-judge stops trigger `waitForTomorrow(…, hold = true)` → 'skipped' → no cycle that day.
   - So two approves landing on such runs in one day hold the day's cycles. This is the outcome §4.4 wants to avoid, by
     another path. Rare (approvals are few).
   - Exempting `APPROVE_WAITING` for every purpose is safe, because the tick-start yield means no run starts while a marker
     counts, so there is no stop loop. Such a fix must also skip the process-local `notDoneToday` count in `oneoff.ts`
     (it counts every not-done run whatever the reason).
   - Design-level: for the controller to rule on.

3. **A long `axion-guard test` does more than make the runner "wait".** Code: `bench.ts:553`, `loop.ts:1142`,
   `proof.ts:213`, `attack.ts:379`; design S11-R6 "Cost".
   - A 78-120 min test holds `guard.lock`. The runner's busy wait is `busyMaxMs` = 30 min. After that:
     - a change's proof check ends the change **failed** ("Nothing was deployed");
     - the attack ends as an error, "the attack did not run";
     - a bench task ends **error**, which S7-R12 counts.
   - The runner's own wait for `axion-guard test` has no timer (`spawnGuardDetached` resolves on exit). Its callers in
     `proof.ts:204` and `attack.ts:377` loop only on a busy answer, so the runner never gives up before the Guard's longer
     cap. The problem is only the busy waits of other work.
   - A side note: S11-R6's "the proof check … unchanged" holds only while scripts + 2 × server test files ≤ 20.
     - The proof check runs the change's own test files, and I found no size limit in `proof.ts`.
     - The attack is bounded by `ATTACK_LIMITS.maxFiles`.
     - A larger change gets a longer cap. That is harmless, because the runner has no timer.
   - Fix: correct the design's cost line, and adopt the operating rule "pause the runner (and let it go idle) before a long
     `axion-guard test`".

4. **The bench's busy-Guard wait checks only `stopReason`, not the marker.** Code: `bench.ts:546-557`.
   - A bench waiting for a busy Guard does not yield to an approve for up to 30 more min.
   - Fix: use `benchStopReason` there, or add the marker check.

5. **S11-R1 plus a pre-existing scanner gap: a browser test can call the global `fetch` with no flag at all.**
   Code: `gates.ts` `FETCH_ALIAS` and S11-R1.
   - The shorthand `{ fetch }` is not flagged anywhere. Probe: `const o = { request: { fetch } };` → `[]`.
   - With S11-R1, `o.request.fetch(u)` in `web/scripts/` is no longer flagged either.
   - This adds nothing beyond S11-R1's accepted cost: `p.request.get(urlVar)` already reaches any host, and a literal URL is
     still flagged.
   - Optional: add `{` and shorthand property forms to `FETCH_ALIAS`. That also closes the gap in app code, where
     `o.fetch(` is still flagged at the call.

6. **golive's exit-6 text overstates an `install.sh` refusal.** Code: golive.sh step 7.
   - The text says "install failed partway; the tree may be mixed … do not restart anything", even when `install.sh` exited 2
     at its runner-running check before changing anything.
   - Pre-existing, but Important 1 made it reachable.
   - Optional: re-check `runner_running` (or the exit code) and say "refused before changing anything; run golive again" (the
     takeover makes the rerun clean).

## Deferred minors: triage

**Must fix before this goes live:**

- **Task 2 minor 1: no held-change pre-check before the marker (`loop.ts:2040`).**
  - The ledger already rules it "load-bearing → final fix wave", but HEAD still raises the marker before reading history.
  - Since approve now waits by default, an approve with nothing to deploy stops a running bench for nothing:
    - a typo;
    - an already-handled mission (e.g. the owner re-pastes `axion-evolve approve M-252` after it went live; a no-op approve
      attempt already happened on 2026-12-03);
    - an injected held line.
  - The cost is a lost cycle, or a counted stop of an A/A, seed or re-judge run.
  - Before step 11 the same approve answered at once and cost nothing. This is a regression, and cheap to fix in the same
    block as Important 1: an unlocked `readHistory`, the same held, closed and injected checks, then exit 1 before the
    marker. The locked checks stay as they are.
- **Task 4 minor 1: a failed replay asks for the requeue before the stop checks.** Folded into Important 1 (b): move
  `stopReason` before `replayOnto`. During every golive pause this path is the common case, not a corner.

**Not before go-live** (fine to keep deferred):

- Task 1: stale hash comment and test title in `prompts.test.ts`; the FLAG_LIST wording "to the test server". Cosmetic. The
  wording matches S11-R1's stated cost.
- Task 2:
  - The signal-handler clear is untested: the `finally` covers it.
  - A second concurrent approve overwrites the marker: rare, and safe (a pid-checked clear, and the first approve still
    polls).
  - Tests were written after the code: process only.
- Task 3: an owner pause whose whole reason is `golive <12 hex>`: inherent to the format. The lock test's 0.4 s sleep fails
  loudly, not vacuously. A refused run logs into the first run's log, `flock` missing reads as "another golive", and the
  `mktemp` fallback fails silently: all of these refuse safely.
- Task 4:
  - (2) opaque "cherry-pick stopped" text: messaging only.
  - (3) `--stable` ignores whitespace: the +/- lines are taken verbatim by cherry-pick, and any overlap conflicts. Only
    context whitespace can differ, and that is S11-R3's accepted cost (the proof and the Guard follow).
  - (4) the closers differ between `approve` and `trimHistory`: bounded and harmless.
  - (5) `patchId` one-line guard, ref name from `refName` and not `held.ref`: these agree for every line the runner writes.
  - (6) a `replayed` line naming a removed ref: an audit nicety, made rarer by Important 1 (b).
  - (7) a transient replay failure is treated as non-applying. Today's server refuses the requeue, so the held line stays and
    a rerun of approve works. Nice to have: the message could say "or run approve again".

## Cross-task interactions (the controller's focus questions)

- **The approve marker vs golive's pause/wait/stop.**
  - The marker itself does not interfere. The tick returns `paused` before it reads the marker, PAUSED already stops a bench
    between tasks, and `systemctl stop` ignores the file. The approve that wrote it is refused (or, with fix (a), ends)
    during golive's pause. Its `finally` then removes the file, so no marker outlives the golive; a killed approve's dead-pid
    file is dropped by the next tick.
  - The waiting approve *process* does interfere: see Important 1.
  - It cannot block the stop, and it cannot deploy during golive, because `stopReason` refuses under golive's pause. It can
    break the install, and it wastes the owner's approval.
- **An approve waiting while golive installs a new runner.** In the current code no approve survives a golive:
  - It takes the lock the first time it is free during golive's pause and is refused.
  - With fix (a) it ends at the pause.
  - So old approve code never deploys against a newly installed Guard or runner.
  - It can still be refused at the wrong moment (Important 1).
- **The marker vs the re-judge and one-off runs.** They yield:
  - all bench purposes go through `runBench` → `benchStopReason`;
  - the tick-start check keeps new ones from starting;
  - the `selfimprove.ts` pre-checks also use `benchStopReason`.

  They should yield: they hold the lock for up to the re-judge's 60-min cap. But their approve stops count, and can hold the
  day's cycles (Minor 2).
- **The Guard's test cap vs the runner's waits.** The runner's wait for `axion-guard test` never times out before the
  Guard: there is no timer in `effects.guardTest`, `proof.ts` or `attack.ts`, and the change's wall is checked between
  steps. Most proof, attack and bench lists keep 30 min (a proof of a change with many test files gets more, harmlessly;
  see Minor 3). The real interaction is the other way round, other runner work meeting a busy Guard (Minor 3).
- **Anti-goals (§2).**
  - Only the exact approved patch: held, by git patch ids at approve time plus single-commit-on-live.
  - No runner-initiated protected deploy: held. The marker only idles; the replay runs only inside the owner's approve,
    under the lock.
  - Network calls in app code and literal outside URLs still flagged: held for app code and every URL. In `web/scripts`, see
    Minor 5, within S11-R1's accepted cost.
  - golive never resumes a pause it did not make: held. Only the anchored golive format is taken over, never with a quota
    pause, and a lock excludes a running golive.
- **Anti-gaming.**
  - The new reasons, lines and CLI outputs hold fixed wording, shas, counts and mission ids only. The bench stop names "task
    i of n" and no mission.
  - git stderr goes only to the runner log.
  - The committed design and plan name no task, per-task result or subset.
  - Grep of all added lines against the real task ids and judge test names: 0 hits.
- **M-251/M-253 (merge 092b2e2e).** Web-only. The merge touches no `evolve/` file and does not change
  `evolve/e2e-scripts.txt`. The two new scripts contain no `fetch` or URL, so S11-R1 does not apply to them. No conflict.
  - M-252's held base (498cf878) and the M-253 files are disjoint from M-252's two files, so the S11-R7 replay should apply
    cleanly onto the step-11 live commit.

## Declined to judge

- The choice of `patch-id --stable` over `--verbatim`: named literally by the design and the Global Constraints (see the
  Task 4 minor 3 triage).
- The server refusing a requeue of a `waiting_approval` mission ("Retry the mission from its page"): a controller ruling,
  with no server change in scope.
- `MISSION_CLAIMABLE` stops counting for the A/A, seed and re-judge runs: an S10-R7 ruling, outside step 11. Only its
  approve analog is raised (Minor 2).
- The runner's `busyMaxMs` policy (30 min, then fail): the runner's own change rules are a non-goal of step 11. Only the
  design's cost wording and the operating rule are raised (Minor 3).
- The content and UX of M-251/M-253 (`Mentoring.tsx`, `MyForecasts.tsx`, the two scripts): already live and read by the
  controller. Checked for conflicts only.
- The live parts of the exit check (§4.2-4.4) and M-252's live history: not verifiable from the tree. The Task 4 review
  notes the controller checked M-252's history.
- TDD order in Tasks 2 and 4 (tests after the code): process, already recorded in the ledger. The tests themselves are
  behavioural.
- Lock fd 9 inherited by golive's short-lived CLI calls (`axion-evolve status/pause/resume/outcome --now`): checked. Node does
  not pass fd 9 to its detached children (probe), and the CLIs themselves end, so no lock leak.

## Recommendations

- Land Important 1 (a)+(b) and the Task 2 pre-check as one small fix wave in `approve`, with the three tests named above. Then
  rerun both suites.
- Add the operating rule "pause the runner before a long `axion-guard test`" to the design's S11-R6 cost line (Minor 3).
- Ask the controller to rule on exempting `APPROVE_WAITING` for every bench purpose (Minor 2).

## Assessment

**Ready to merge? With fixes**

**Reasoning:** The safety core holds and both suites pass (764/764, 317/317):
- The patch-id-bound replay, the idle-only marker, golive's lock and anchored takeover, and the scoped scanner and cap all
  match S11-R1..R6 and every anti-goal.
- The pieces' interaction with golive is not safe yet. An approve that now waits by default can hold `runner.lock` at
  `install.sh`'s check and turn a go-live into an exit 6 with the runner stopped.
- An approve with nothing held can stop a running cycle.

Both are small fixes in the same `approve` block and should land before this code is installed.
