# Task 8 report: the plan module and the step tick (S16-R1..R4; S16-R10 item 8)

Status: DONE_WITH_CONCERNS (the concerns are below; none blocks the merge)

Branch `s16-t8` (worktree /home/luca/AXION-s16-t8), cut from evolve-step16 ed832c2a. Three commits, all by path:
- acd57ed1 `evolve(16): carried fixes for the plan: the host plan marks and waitingOn, select counts only screened batch A tasks (one rule with batchStatus), select events carry their attempt, screening follows the plan's batches`
- f5b05b6d `evolve(16): the plan advances itself in the step tick (S16-R1..R4; item 8)`
- d36800c1 `evolve(16): a build whose end is ok but whose unit lingers past the stale limit is stopped before its pin (S16-R4)` (a self-review fix: before it, a stale unit with an ok end could be pinned while still active)

## What was built, file by file

### evolve/runner/steps/plan.ts (new)
- Exports:
  - `PlanRequest`, `PhaseView` and `PlanEvent` (`Pick<StepEventDto,'fn'|'at'|'summary'>`);
  - `HEARTBEAT_STALE_MS` (15 min) and `BUILD_STARTS_PER_DAY` (2);
  - `PLAN_REASONS`: 21 fixed texts, each at most 80 characters;
  - `phaseViews` (pure), `PlanDeps` and `planTick`.
- `phaseViews` builds each phase's view from three sources, in this order:
  - **The marks:** the highest attempt with a mark gives done, failed (with that mark's reason), or running (a start mark only).
  - **The requests:** a later attempt that is pending or claimed gives running. A refused attempt with no mark gives failed (refused).
  - **The evidence, for a running phase that has started:**
    - build: the F2 end event of that same attempt. An end that is not ok gives failed (no pool). With no end, a unit that is inactive or a heartbeat older than 15 min gives failed ("stopped without finishing").
    - batches: `batchStatus`.
    - select: the F3 select event of that attempt.
    - report: the F6 result event of that attempt.

  Only the phases the frozen plan names appear.
- `planTick(fx, s, deps)` takes at most one action per tick. It answers 'served' only when it wrote or ran something; every wait answers 'none'. It never throws: a systemd or docker rejection waits for the next tick, and any other error is logged once a day.

  The actions, in the brief's order:
  1. Remove the trial root of each `ended` step. This also runs when no step governs.
  2. A `stop`: stop the unit, and retry on the next tick while it is still active. Remove the leftovers, write the failed mark ("stopped by the owner"), and finish the stop. A stop for a build that already ended ok, or that is not running, is refused with "the build is not running". A late stop never fails an ended build.
  3. A claimed request:
     - **After a restart:** a request whose attempt already has a done or failed mark is finished or refused to match that mark.
     - **F2:**
       - The unit is active and fresh: wait.
       - The unit is active and stale: stop it first, whatever the view says, and ask again next tick while it stays. A lingering unit after an ok end is never pinned while it runs.
       - The view says failed: stop the unit, remove the leftovers, write the failed mark, and refuse the request.
       - The end is ok and the unit is gone:
         - remove the leftovers;
         - read pool.json (`buildPoolFile`);
         - pin it with `step-pin` (v2 = v1 plus poolSha256, poolCount and poolFileSha256), or compare it with an existing pin;
         - write the done mark {qualified, poolCount} and finish the request.
     - **batchA / batchB:** start mark.
     - **select / report:** resumed from their own events.
  4. The oldest pending plan request:
     - **Before claiming it:**
       - a phase outside the plan is refused with no mark;
       - an invalid request gets its failed mark, then is refused.
     - **Extra checks for F2:**
       - already pinned: failed ("the pool is pinned already…");
       - the UTC day already has two build starts: the request stays pending and no attempt is spent;
       - trial leftovers: remove them first, then wait.
     - **Claim, then write the start mark before anything runs.**
     - **Then, by kind:**
       - F2: `ensureTrialRoot`, then `startBuildUnit`. A busy answer gives unitBusy. A failed answer is checked with `unitActive` first: a unit that did start counts as the build.
       - plan: finished done.
       - F3 select and F6 result: run in process.
  5. The next phase: the first todo phase whose earlier phases are all done.
     - batchA and batchB write a start mark at attempt 1.
     - Every other phase files attempt 1 with `stepFile`; an `existed` answer gives 'none'.
  6. A running batch: done {capped, unscreened}, or failed, from `batchStatus`. It is given the stored version's rules, so after the pin it sees v2.
  7. A failed view that has no failed mark yet gets its mark. Then the `ready` mark is written once, at the last phase's attempt. Its waitingOn is `controller` when that select attempt's event says `ships === true`, and `owner-close` otherwise.
- Every mark goes through `checkStepSummary`, carries `waitingOn`, and uses only allow-listed keys and fixed texts. A failed mark always comes before the refusal (Task 2 M-5).

### evolve/runner/steps/tick.ts
- **Routing:**
  - `isPlan(q)` (a request with a phase, or fn `stop`) is served only by `planTick`, never by `serve`.
  - `planTick` runs after publish and before the unphased requests. It also runs when no step governs, to remove ended trial roots.
  - The stale-claim refusal skips every plan claim.
- **`publish()`:** applies `redactSecrets(text, await fx.secrets())` before `stepScrubber`. When the secrets cannot be read, or the list is empty, it publishes nothing (fails closed).
- **`parsed()`:**
  - accepts F1 schema 2 drafts;
  - returns null for F2, plan, stop, F3 select and phased F6, which belong to `planTick`;
  - serves an unphased F6 `result` in process (`--result --step n`).

  The `f6` refusal stays for F6 in step 15's form, and the `f2` refusal stays for unphased F2.
- **`freeze()`, schema 2:** a reserve pool gets poolSha256 and poolCount from `resolvePool`. A build pool is frozen without pool fields, because its build pins it.
- `StepTickDeps.plan?: PlanDeps`.
- selfimprove.ts is unchanged: the call site did not change.

### evolve/runner/steps/rules.ts
- PINNED gains the 8 files of ruling B, for 13 in all.
- New `poolIdsSha256(ids)`, the one hash function (sorted ids joined by "\n"). `resolvePool` and the plan both use it.
- New `buildPoolFile(b, file)`, which checks pool.json: version 3, the base, train-only, unique non-empty ids, and a sha of 64 hex characters. It gives {ids, sha256, count, fileSha256}, where fileSha256 is the hash of pool.json's bytes.

### Other files
- **evolve/runner/stepcli.ts:** `STEP_PLAN_MARKS` and `STEP_WAITING_ON` host copies (Task 1 minor 10).
- **server/test/evolve15-runner-copies.test.ts:** compares both copies with the contract's.
- **evolve/runner/steps/select.ts:**
  - `screenedA(c, screening)` (c.n >= earlyStopSame) is the one rule. `selectCandidate`'s picked, aAlways, aNever and unscreened all use it, and so does batchStatus's `short`.
  - selectPhase events carry `attempt`.
  - The step15-select.json fixture test stays green.
- **evolve/runner/screen.ts:**
  - batchStatus uses `screenedA`;
  - `stepReadState` gates the A and B chunks of a schema 2 step on the plan naming batchA or batchB.
- **evolve/runner/steps/command.ts:**
  - **freeze:** a build pool skips the pool resolution; its output says "a build pool (pinned after its build)".
  - **`step status` for schema 2** never runs schema 1's pool check. It prints:
    - the pool line (reserve check; build not pinned yet; or build pinned with N tasks, and whether the file matches or differs from its pin);
    - the plan line from `phaseViews` over the plan events;
    - the failed phases with their fixed reason;
    - `ready` and its waitingOn.
- **evolve/runner/steps/separation.test.ts:** the tick part's fake fx gained `secrets` (two lines). publish needs them now. Task 10 owns this file otherwise.

## The brief's tests and where they are
| Brief test | Where |
| --- | --- |
| phaseViews on each state combination | plan.test.ts: the five `phaseViews:` tests, plus `PLAN_REASONS:` |
| planTick freeze to ready, one action per tick, every phase | plan.test.ts `planTick: from the freeze to ready` (it asserts the exact writes of each tick) |
| Review Focus 1, snapshot, new memo, replay | plan.test.ts `Review Focus 1: a snapshot after every tick` (a new runner on a cloned world equals the next tick: no second filing, mark or unit start; `existed` is accepted), plus `Review Focus 1: a crash at every write` (a crash at each write, then a new runner: it reaches ready with the invariants held) |
| failed build, Retry (attempt 2), success | plan.test.ts `a failed build (no pool)…` (also: an old heartbeat file is not read as stale before the new unit beats) |
| attempt cap | plan.test.ts `the attempt cap…` |
| stop | plan.test.ts `S16-R4 stop…` (and a late stop) |
| stale heartbeat with the unit active | plan.test.ts `S16-R4: a stale heartbeat with the unit still active…` (also a unit that will not stop, and an ok end whose unit lingers stale: stopped, then pinned and done) |
| pool-file mismatch gives failed (Review Focus 4) | plan.test.ts `Review Focus 4…`, with the real `batchStatus`; Retry only checks again |
| trial root removed for an ended step | plan.test.ts `S16-R4: the trial root of an ended step is removed` |
| publish() redacts a secret form | tick.test.ts `S16-R10 item 8: publish() redacts every form…` (also the fail-closed case) |

Extra tests:
- **plan.test.ts:**
  - the day limit;
  - rejections are not clean or gone;
  - ready waiting on the controller, and a reserve plan with no build;
  - a select refusal and its Retry;
  - invalid and not-in-plan requests;
  - no-ops that never throw;
  - a bad unit start answer.
- **tick.test.ts:**
  - phased requests are not served by `serve`;
  - the stale-claim skip;
  - the unphased F6 result;
  - the schema 2 F1 freeze.
- **command.test.ts:** the build pool freeze and the schema 2 status.
- **screen16.test.ts:** the plan gate.
- **select.test.ts:** the reconciliation of select and batchStatus.

The fakes:
- proc fakes systemctl, systemd-run (the argv pattern is asserted), docker and git; any other program throws.
- Nothing touches /srv/axion-evolve, /var/lib/axion-trial, systemd, docker or a database.
- The fixture ids are 9xx only.

## Handoff items and how each was met
- **Task 5's behaviour:**
  - The heartbeat is read only while the unit is active, as the minimum of the heartbeat age and the time since the claim or start, so an old file is never stale for a new attempt.
  - `stopBuildUnit`'s block is bounded by the unit's own stop.
  - A rejection from `trialLeftovers`, `removeTrialLeftovers` or `unitActive` skips the tick ('none'); a test covers it.
  - A unit gone with no end event is failed with "the build stopped without finishing".
  - The four limits are kept: one unit (the busy answer gives unitBusy), 2 starts per UTC day, 15 min stale (`HEARTBEAT_STALE_MS`), and no start while trial leftovers exist.
- **The pin:** `poolIdsSha256` (the one function), the count, and the SHA-256 of pool.json's bytes. v2 = v1 plus exactly these three fields, via `step-pin`. `already_pinned` is read again on the next tick; any other refusal gives pinRefused.
- **Marks:**
  - ready carries the last phase and its attempt;
  - every mark carries waitingOn;
  - a refused phase request always gets its failed mark first, except a phase outside the plan, which has no phase to mark;
  - the server's waitingOn rules are not duplicated: marks set `runner`, `owner-retry`, `owner-close` or `controller`.
- **Requests with a phase** are served by planTick; the tick no longer refuses them.
- **Batches and select (judged):**
  - batchStatus is given the stored version's rules, so it sees v2 after the pin;
  - an unpinned build answers not done and not refused (Task 4's code, kept);
  - select and batchStatus share `screenedA`;
  - a plan without batchA or batchB never screens it (screen.ts gate, plus phaseViews and the phase order follow the frozen plan).
- **Carried fixes:**
  - PINNED (ruling B): the 8 entries;
  - the command.test "5 code pins" now reads `${PINNED.length}`;
  - the stepcli constants, with the copies test extended;
  - command.ts `step status` and freeze for schema 2.
- **Not touched:** screen.ts `step()` source selection, the web stubs and Task 2's minors.

## Decisions
- Decision: the stale-claim refusal skips every plan claim and `stop`, not only "a claimed F2 whose unit is active". Why: planTick reads each plan claim from the marks, systemd and the F2 end (a restart resumes it). A build whose end is read more than an hour after its claim must be pinned, not refused as "restarted".
- Decision: the leftover check after a build uses the runner's own docker listing after it removes the leftovers, not the end event's `left` or `cleanupOk`. Why: the handoff says `left` can read 0 after a deadline. A fresh listing taken after our own removal is at least as authoritative as `cleanupOk`, and it also covers a unit that died without an end.
- Decision: waitingOn is `owner-retry` on every failed mark, also at the attempt cap. Why: S16-R8 reads it as "retry or abandon". At the cap the server refuses the Retry, and the owner abandons.
- Decision: a third build start in a UTC day leaves the request pending; no claim is made and no attempt is spent. Why: the limit is a wait, not a failure.
- Decision: leftovers before a build start are removed first, with no claim; while any remain, the build waits. Why: "refuse to start when trial leftovers exist" without spending an attempt on a machine-state problem the runner can clear.
- Decision: one reason, "the build stopped without finishing", for both a unit gone with no end and a stale heartbeat. Why: the design lists that single text.
- Decision: a `startBuildUnit` 'failed' answer is checked with `unitActive` first. Why: a bad answer after a real start must not fail a build that runs (and so cause a second start).
- Decision: select events carry `attempt`. Why: so a Retry never takes an earlier attempt's event.
- Decision: the tick serves the unphased F6 `result` in process. Why: S16-R2 and R7 let the site file it. The `f6` refusal stays only for step 15's form.
- Decision: the tick's F1 freeze accepts schema 2 (a reserve pool gets its hash filled in; a build pool has none). Why: S16-R2. Task 8 is the only editor of tick.ts, and Task 10 freezes through the site.
- Decision: `publish()` fails closed when the secrets cannot be read, and also when the list is empty. Why: item 8 forbids publishing an unredacted secret form. Note: a host whose secrets list is empty never publishes. The live host has secrets, so this does not bite there.
- Decision: phaseViews takes `PlanEvent` (`fn`, `at`, `summary`), and step-events rows are mapped from `kind` to `fn`. Why: planTick and command status read the plan events through `stepEvents({kind:'plan'})`, so both shapes stay pure.
- Decision: a resumed action reads the marks before it writes, so a mark is never rewritten after a crash, and the unique-key `existed` answer is still accepted as success. Why: exactly-once without trusting a process memory.

## Tests run (on the committed state)
- `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 1147 tests, 1146 pass, 1 skipped (the root-only skip). The baseline was 1116.
- The bench suite: 87/87.
- `cd server && npx tsc --noEmit`: clean.
- `cd server && npx vitest run test/evolve15-runner-imports.test.ts test/evolve15-runner-copies.test.ts`: 13/13.

## For the controller to run
- The server DB tests near the pins: evolve15-screen-counts.test.ts, evolve15-steps.test.ts and evolve15-step-cli.test.ts.
  - Each defines its own two-entry `PINS` map, so the 8 new PINNED entries should not affect them.
  - They import runner code (screen.ts, steps/rules.ts), and select's `screenedA` change touches the counts they may check.
  - I could not run them (they need a DB).
- The full server suite, if it is part of the wave's gate.

Anti-gaming: a final grep of `git diff ed832c2a..HEAD` and this report found no non-9xx task ids and no rate values. The only decimals are rule parameters in the fixtures, such as pickHigh 0.85.

## Concerns
- **`cleanupOk` is not read.** The handoff says to treat `cleanupOk` as authoritative, but plan.ts uses its own leftover check: after the build ends, the runner removes the trial leftovers through docker, then lists them again.
  - Effect: an ok end with `cleanupOk: false` still pins, as long as the runner's own listing comes back clean afterwards.
  - Why I think it is equivalent: F2's sweep and the runner's listing cover the same trial images and containers. The deadline case is exactly what the runner's second sweep clears.
  - The fix if the controller wants the literal reading: fail the build with `left` whenever the end says `cleanupOk: false`. That is a one-line change in `build()`.
- **The stale-claim skip is wider than the brief.** The brief asks to skip only "a claimed F2 whose unit is active". The code skips every plan claim and every `stop`. Why: each claimed path resumes from the marks and events, and stopping a lingering unit on its own (d36800c1) leaves no claimed path that waits forever. The cost: no hour-based backstop refuses a stuck plan claim.
- Adding the 8 PINNED entries means a step frozen with the old 5 pins refuses 'pins' in batchStatus until it is frozen again. This is by design (ruling B), but it matters if a step is still live and frozen when this deploys.
- separation.test.ts (Task 10's file) gained two lines (`secrets` in a fake), because publish needs it now.

## Fix round 1

Commit 92b7dfce on s16-t8, by path (plan.ts, plan.test.ts, tick.test.ts, unit.ts). It addresses review I-1 and minors m2, m3, m5, m6 and m7, as the controller ruled.

### Changes
- **I-1, build():** systemd is now asked first, and the F2 events are read only after the unit is known to be gone.
  - The events are read when the unit is inactive, or after the runner has stopped a stale unit and confirmed it is gone. A unit writes its end before it exits, so that read is complete.
  - The view is then built with the unit inactive. When the runner stopped a stale unit, the reason stays "the build stopped without finishing", even if the stop made F2 write a not-ok end.
- **I-1, stop():** systemd comes first here too.
  - An active unit is stopped. While it stays active, the tick waits: 'served' when this tick claimed the stop, 'none' otherwise.
  - Once the unit is gone, the end is read again, and the decision below applies.
- **m2:** a new `buildUnitBusy(proc)` in unit.ts runs the same `list-units` check. `startBuildUnit` now uses it too (same argv; unit.test.ts is green).
  - pending() calls it before the claim. A busy host leaves the request pending, spends no attempt or day start, and logs once a day.
  - A systemd rejection is a `Wait`.
  - `unitBusy` remains only for the race where another unit starts between the check and the start.
- **m3:** these waits now answer 'none':
  - a unit that will not stop, in build() and in a held stop;
  - a claim refusal, in stop() and pending();
  - `already_pinned`.

  Every 'served' answer now means something was written or run (a claim, a mark, a request, a docker removal or a unit start).
- **m5:** on a step with no frozen schema 2 plan (a draft, a schema 1 step), each pending request with a phase, and each `stop`, is refused unclaimed with the new fixed reason `PLAN_REASONS.noPlan` ("the step has no frozen plan"), one per tick. It gets no mark, because there is no plan to mark. tick.test.ts now asserts the five refusals, and that `serve` never ran them.
- **m6:** after pool.json is read, an end whose `qualified` differs from the pool count fails with `poolUnreadable`, before any pin.
- **m7:** a stored failed mark's reason is copied into the refusal only when it is one of the PLAN_REASONS texts, else `PLAN_REASONS.refused` (the same membership test as command.ts).

### Decision on the stop window
Decision: when the unit is gone and its end says ok, the owner's stop wins only if the end came strictly after the stop was filed. Otherwise the end is the build's own: the stop is refused with "the build is not running", and the pin follows on the next tick.
- What "filed" means:
  - for a pending stop, its `at`;
  - for a held (already claimed) stop, its `claimedAt`, the latest time it can have been filed, because step-state gives claimed rows no `at`.
- Equal times count as the build's end.

Why: this is the controller's preference. Using `claimedAt` as an upper bound errs toward keeping a successful build when it is unclear which came first (a restart right after the claim). The owner can still abandon the step.

The one-hour stale-claim skip is unchanged, as the review accepted it.

### New tests (plan.test.ts)
- `review I-1: a build that writes its ok end and exits between the two reads…` uses a hook that ends the unit right after the tick's first read (either the F2 events or `is-active`). It expects no failed mark, then `build 1 done`. It fails on the previous plan.ts.
- `review I-1: the stop window…` has two cases:
  - an ok end from before the filing, with the unit lingering: the stop is refused with notRunning, then the build is done;
  - an ok end written during `systemctl stop`, after the filing: the build fails "stopped by the owner" and the stop is done.

  It fails on the previous plan.ts.
- `another build unit on the host is a wait before the claim…` (m2).
- `the end's count must be the pool file's…` (m6).
- `a stored failed mark whose reason is not a fixed text…` (m7).
- The stale-heartbeat test's "unit that will not stop" case now expects 'none' (m3).
- The fake `list-units` now honours `systemdDown`.

Review Focus 1 (replay and crash at every write) is still green.

### Commands and counts
- `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 1152 tests, 1151 pass, 1 skipped (the root-only skip), 0 fail.
- `cd evolve/bench && node --test --experimental-strip-types *.test.ts`: 87/87.
- `cd server && npx tsc --noEmit`: clean.
- `cd server && npx vitest run test/evolve15-runner-imports.test.ts test/evolve15-runner-copies.test.ts`: 13/13.

### Notes (review minor 4, documentation)
- A pending request for a phase outside the frozen plan, or for a step with no frozen plan, is refused with no failed mark. There is no plan phase to mark, so Retry does not apply.
- The tick has two behaviours beyond the brief that Task 10 and the whole-branch review should know about:
  - the F1 freeze accepts schema 2;
  - the unphased F6 `result` is served in process.
- unit.ts (Task 5's file) gained the exported `buildUnitBusy`, so the code pin of unit.ts changes with this commit.
