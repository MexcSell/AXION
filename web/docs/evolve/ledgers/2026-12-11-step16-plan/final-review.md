# Step 16: final whole-branch review (31cbe1ad..9104b874)

Reviewer: final whole-branch review (read-only). Date: 2026-12-11.

## Passes made

The production diff was read by area. For the hub modules I read the whole file at head, not only the hunks.

1. **Contract and host copy.** `shared/contracts/src/evolve-steps.ts` and `evolve/runner/stepcli.ts`, both whole. I checked them line against line. I also hashed the step 15 fixture through both copies myself: `72c9cbc6…` in each.
2. **Plan and tick.** `steps/plan.ts` and `steps/tick.ts`, both whole.
3. **Pin chain.** The `runner/bench.ts` and `effects.ts` hunks (stepPool, step-state parse, stepFile, stepPin), `steps/rules.ts` whole, the `bench/reserve.ts` poolOf hunk, the `bench/build-tasks.ts` `--qualified-only` hunk, and `screen.ts` whole.
4. **Select and F6.** `steps/select.ts` whole, and `f6-release.ts` runResult.
5. **Build unit and trial root.** `steps/f2-build.ts` (the step form and the lock), `steps/unit.ts` and `steps/trial.ts`, plus the runner service unit and the sweep prefixes.
6. **Server side.** Migration 0076 (up and down), the `evolve-missions.ts` hunks (step-state, step-file, step-pin, step-freeze, step-close, the plan event check), `server/src/evolve-loop/steps.ts` whole, and `command.ts` freeze and status.
7. **Web.** `StepPhases.tsx` whole; the field list and validation of `StepForm.tsx`; owner gating in `Steps.tsx` and `EvolvePage.tsx`; `api.ts` routes.
8. **Install and pins.** The `install.sh` and `install-lib.sh` hunks, `protected.txt`, the PINNED consumers in tests, and a check that all 13 pinned files exist.
   - Focus 8: no installed module imports `rehearse.ts`. The only hit is install.sh's own `rm -f` line, so excluding it cannot break the installed runner.
   - None of the 13 pinned files is excluded by install.sh, and `evolve/**` is protected.
   - The tests compare `codePins` with PINNED only on synthetic roots (Minor 9).
9. **Anti-gaming.** A grep of every added line (prod and tests) and of all commit messages for `T-`/`M-` ids. Only 9xx ids appear.
10. **Tests.** The tests diff and the plan.test names, consulted for specific gaps only.

Not read in depth: `StepRules.tsx`, `StepTimeline.tsx`, the CSS and help texts, `rehearse.ts`, the two browser scripts and `metric-guard.ts`. Those had their own task reviews and touch no seam I traced.

Runs I made myself, all scratch-only with nothing written to the tree:
- the step 15 fixture hash through both copies;
- one `phaseViews` probe, behind I-1 below;
- the exact S16-R12 rules object, with all five phases, through `parseStepRules` in both the contract and the host copy. It parsed in the `frozen` form (the CLI freeze) and the `draft` form (the site path), with identical output from both copies; the F1 request form also parsed.

## Strengths

- **The three copies agree.** The contract and the host copy are identical, function for function. The step 15 fixture hashes to `72c9cbc6…` in both, and the server and web use the contract's `canonicalJson`. Field names agree end to end:
  - `phase`, `attempt`, `mark` and `waitingOn`;
  - STEP_PHASES, STEP_PLAN_MARKS and STEP_WAITING_ON;
  - STEP_SUMMARY_STRING_KEYS, the same list in the contract, the host copy and the CLI.
- **Exactly-once is held by the DB, not by memory.**
  - The request key is (step, phase, attempt) and the mark key is (step, phase, attempt, mark).
  - `existed` is treated as success everywhere.
  - Every failure writes its mark before the request is finished.
  - The restart replay tests (Review Focus 1) cover each write point.
- **The pin is enforced three times:**
  - the contract forms (`draft`, `frozen`, `pinned`);
  - the CLI `step-pin`, which compares `canonicalJson(withoutPin)` with the previous version;
  - the trigger's jsonb comparison.

  `frozen_by='runner'` can only come from step-pin. The server's freeze route also refuses after the pin, and the trigger refuses any version after a runner version.
- **Screening re-checks the pool on every chunk.** `readStepPool` calls `resolveBuildPool`, which compares the ids hash, the count and the file hash. `runBench` then compares the sha again on the very read that gives the run its tasks. An unpinned build pool is `off`, and never falls through to step 14's path.
- **systemd and docker failures are never read as "gone" or "clean".**
  - `unitActive`, `trialLeftovers` and `buildUnitBusy` reject when they get no answer, and plan.ts turns that into a `Wait`.
  - The F2 unit's stop reaches the whole process group, and its final sweep has a deadline inside TimeoutStopSec.
- **Owner-only routes.** Freeze, retry, stop and close use `requireFirstAdmin`, with 403 tests for a member and for a non-first admin.
  - `/requests` refuses F2, `plan`, `stop`, F3 select and phased F6.
  - Retry parameters are built from the phase alone and pass `parseStepRequest` again.
- **Anti-gaming is clean.**
  - No real id appears in code, tests or commits.
  - Every reason is a fixed text: PLAN_REASONS, SELECT_REASONS and the route texts.
  - The F2 refusal and end events carry counts only.
- **The S16-R12 rules parse and the workload's inputs exist.** All values are within range:
  - maxCandidates 200 ≤ 400, earlyStopSame 6 ≤ maxResults 9, batchBResults 6 ≤ 12, capMin 720 ≤ 2000, dailyCapMin 240 ≤ 1440;
  - trainSize 16 in [8, 24], trainRuns 16 in [8, 32], perDay 0 in [0, 10];
  - pickLow 0.2 ≤ pickHigh 0.85, powerBound 0.5 > 0;
  - countEarlierScreen false, as a build pool requires.

  The CLI `step freeze` accepts a schema 2 build pool without pins (the `frozen` form). The installed `tasks.json` is v5 on `ca2daf17…` with 16 train tasks. `tasks-v1.json` and `tasks-v2.json` exist, and every committed `tasks*`/`reserve*` file has `missions` lists, so F2's strict `excludeCommitted` parse will not trip.
- **Migration 0076 is expand-only:**
  - nullable columns;
  - CHECKs only widened;
  - a new unique index and a partial index;
  - the guard function replaced, with the down restoring 0075's body.

  The step 15 image's freeze, event and request inserts still pass.

## Issues

### Critical (Must Fix)

None found.

### Important (Should Fix)

#### I-1. A build whose claimed request ends without a mark stays `running` for good, and the owner has no action left.

**Where:**
- `evolve/runner/steps/plan.ts:147-152` (phaseViews);
- `plan.ts:503-533` (advance);
- `server/src/evolve-loop/steps.ts:133-138`, `:331`, `:352` (buildRunning).

**What is wrong.**
- `phaseViews` looks only at requests with `attempt > attempt-of-the-newest-mark`. A request at the *same* attempt as the build's `start` mark, refused or done with no done or failed mark, is ignored.
- `advance()` calls phaseViews with `{active: true}`, so the build reads as `running`.
- `claimed()` only finds *claimed* requests.
- Nothing ever writes the failed mark. My scratch probe confirms this: a start mark plus a refused F2 at attempt 1 reads `running` with `active: true`.

**Why it matters.** The server's `buildRunning` is "the newest build mark is `start`", so both owner actions are blocked:
- Abandon gets 409 "The build is running; stop it first".
- Stop is accepted, but the runner's `stop()` finds no claimed F2 and finishes it as `notRunning`.

The owner is stuck, and only the controller's CLI `step close` or SQL can end the step, which breaks exit check 4.

**Trigger.** Narrow but real: any refusal of the claimed F2 outside plan.ts. For example:
- the R9 stale-claim refusal under CLI version skew (an image that does not return `phase` on claimed rows, so `isPlan` is false after one hour);
- a manual `step-request` refusal.

The same hole leaves select and report `running` forever, though there the owner can still abandon.

**Fix (either is a few lines):**
- **(a) Runner side.** In `advance()`, take a phase that is `running` at attempt k with no done or failed mark at k, whose request at k is `refused` or `done`, as failed. Write its mark with the request's reason if that reason is in PLAN_REASONS, else `refused`. Use the same path as the existing "unmarked" rule.
- **(b) Server side, as a safety valve.** Make `buildRunning` also require an open (pending or claimed) F2 request at that attempt.

Add a plan.test case for it.

#### I-2. The select phase reads the pool and the code without any pin check.

**Where:** `evolve/runner/steps/select.ts:200-233`.

**What is wrong.** `selectPhase` reads `pool.json` with a lenient `{tasks:[{id}]}` parse. It never compares the file with `poolFileSha256`, `poolSha256` or `poolCount`. It also does not run `checkPins` or check the rules hash. F3 calibrate does check the pins (`f3-calibrate.ts:116`).

**Why it matters.** To the focus question "can a changed pool ever be selected?" the answer is **yes**. A pool.json changed after batch B (a hand edit or a disk restore) is selected silently.
- Ids missing from the counts read as `{0,0}`, so they count as unscreened.
- The event's `pool` size and composition then differ from the screened pool.

And `select.ts` and `calibrate.ts` are pinned precisely because the selection depends on them, yet nothing checks those pins at selection time.

**Likelihood.** Low, since the step directory is root-only, mode 700. But this is the binding mechanism of S16-R3, and deferred minor line 11 already points at the lenient reader.

**Fix.** For a build pool, read through `fx.stepPool(n)` and `resolveBuildPool(rules, file)`. Refuse with a fixed `SELECT_REASONS.pool` on any mismatch. Add `checkPins(s.rules.codePins, root)` and the rules-hash check, refusing with fixed reasons, as `readStepPool` does. Add a select.test case with a changed file.

#### I-3. A human amendment while the build runs lets the runner pin a pool under rules it was not built from.

**Where:**
- `server/src/evolve-loop/steps.ts:243-258` (requestFreeze);
- the CLI `step-freeze` (`evolve-missions.ts`, which refuses only after a runner pin);
- `plan.ts:414-417`.

**What is wrong.**
- Amendments stay open until the pin, as the spec says, and the tick serves an F1 while planTick answers `none` during a build.
- The F2 unit read the rules version current at its start.
- At the end, `build()` pins `{...this.rules, pins}`, where `this.rules` is the *current* top version.
- `step-pin` and the trigger compare only against the immediately previous version.

So a `pool.build` amendment filed mid-build (for example missionTo or maxCandidates) is pinned with a pool that was built from the earlier version.

**Why it matters.** This defeats goal 4 and S16-R3, "rules version 1 fixes how the pool is made", by mechanism. Only exit check 3's after-the-fact timestamp comparison would show it.

**Likelihood.** Low, because it needs a deliberate act:
- the web never sends `{rules}`, and `draft_rules` is editable only while the step is a draft;
- so it takes an owner API call or the controller's CLI.

**Fix (small):**
- In `requestFreeze` and the CLI `step-freeze`, refuse a new human version of a build-pool step whose `pool` differs from the previous one once any build `start` mark exists. Alternatively, refuse any human version once the build started.
- Or have F2's start event carry the `rulesSha256` it read (an allow-listed key), and have `build()` refuse the pin when it differs from the current top version.

### Minor (Nice to Have)

1. **No wall limit on the build unit.** `unit.ts:56-57` sets no `RuntimeMaxSec`. A hung `build-tasks` child keeps the parent's heartbeat fresh, so the build phase can run for days with no failure. The only way out is the owner's Stop.
   - Suggested fix: add `--property=RuntimeMaxSec=…` (for example 12 h). systemd then stops the unit, F2's SIGTERM path writes its end event with `ok` false, and the phase fails as "the build ended without a pool" on its own.
2. **A stale `f2.lock` can block every attempt.** `f2-build.ts:278-290` decides liveness by `kill(pid, 0)`. After a SIGKILL, an OOM or a power loss mid-build, the lock stays behind. If its pid is later reused, every attempt exits 1 with no event, all 3 attempts fail, and only abandon remains.
   - Suggested fix: `pending()` already knows that no `axion-step*-f2-*` unit is active (`buildUnitBusy` is false). It can remove `<step dir>/f2.lock` before `startBuildUnit`.
3. **install.sh does not check for a running build unit.** `evolve/install.sh:28` refuses while the runner runs, but not while an `axion-step*-f2-*` unit is active. A reinstall during a build swaps `/srv/axion-evolve/guard` under the running unit: the children spawned later run the new tree.
   - This is unlikely in the hands-off window, but the check is one `systemctl list-units` line.
4. **`ensureTrialRoot` clones inside the tick.** `trial.ts:33`, called from plan.ts `pending()`, makes a `--no-local` clone of the live repo (timeout up to 30 min) inside the runner's tick. That blocks the whole daemon tick, missions included, for the length of the clone.
   - This is acceptable once per step, but worth a log line with the duration.
5. **A refused draft publish starves the plan.** In `tick.ts:222-226`, a publish the CLI refuses returns `none` before `planTick` runs. A persistently refused publish of another draft would stop the plan, including a stop request.
   - Suggested fix: fall through to `planTick` instead of returning.
6. **The owner cannot see that a filed Retry is waiting** (`web/src/features/evolution/StepPhases.tsx:64`, `ownerButtons`).
   - While a filed Retry waits (the day limit or a busy host), the page still shows the phase `failed`, "Needs you" and an enabled Retry button. The button then answers 409 "already filed".
   - A step whose build waits on the day limit shows no reason at all.
   - Suggested fix: disable Retry when a request at `attempt + 1` exists (`step.requests`), and say "waits for the next UTC day or the host's build unit".
7. **A freeze of a second draft is never served while a step governs** (`server/src/evolve-loop/steps.ts:243`, `requestFreeze`; the governing-step query at `server/src/cli/evolve-missions.ts:1049-1050`).
   - With step 16 frozen, the site's Freeze of a newer draft files an F1 that is never served (only the governing step's requests are), and the draft keeps showing "owner (freeze)".
   - The controller's CLI can freeze a second step, which displaces the first as the governing step and orphans its plan, unit and stop.
   - Suggested fix: refuse the freeze route, and ideally `step-freeze`, while another step is frozen. At least document it.
8. **A transient read error fails a batch.** In `screen.ts:166-176`, a read error in `fx.stepPool` (EIO, EACCES) gives `refused: 'pool'`, so the plan fails the batch and spends an attempt. A thrown read could instead be a `Wait`, keeping `refused` for a parse or hash mismatch.
9. **No test checks that the pinned files exist in the real tree.** PINNED (`evolve/runner/steps/rules.ts:18`, 13 files) is checked only against synthetic roots. If a path were renamed or excluded by install.sh, every freeze would fail closed, which is visible but late.
   - Suggested fix: a 3-line test asserting that every PINNED path exists in the repo and is not in install.sh's `rm -f` list.

## Deferred-minors triage (final-review-minors.md, one line each)

**"Later" for anything in a PINNED file means after step 16 closes, never between its freeze and ready.** This covers:
- Minors 1, 2, 4 and 8 above;
- triage lines 8 to 10, 12 and 30 to 34, and the plan.ts half of 38.

These sit in `unit.ts`, `f2-build.ts`, `trial.ts`, `screen.ts`, `select.ts`, `f3-calibrate.ts` and `plan.ts`, all pinned. Fix them in the go-live 1 wave, or after the close.

1. T1 m4 (no route test for the refused plan requests): **later.** Covered now by `evolve16-steps.test.ts:668-670` and the owner-route block at `:456`.
2. T1 m5 (interim placeholder comments): **later.** Comments only.
3. T1 m6 (the 81-char samples fail on the key, not the length): **later.** Test precision only; no production effect.
4. T1 m7 (no "stored" parse form): **later.** effects.ts and screen.ts both do the same frozen-then-pinned fallback; cosmetic.
5. T1 m8 (`verdict` unused in the allow-list): **later.** Already ruled keep; a harmless fixed key.
6. T1 m9 (parseTail's trainSize 0 then overwrite; the schema 1 cast): **later.** The output is correct; cosmetic.
7. T1 m10 (host copy lacks PLAN_MARKS and WAITING_ON): **later, resolved.** Both are in `stepcli.ts:163-164`.
8. T6 (stale v6-candidate.json): **later.** A select retry only follows a failed attempt, and a failed attempt removes its own file. Not reachable from the plan.
9. T6 (an id in both pool and current set): **later.** For a build pool, `excludeCommitted` removes the current set's missions. For a reserve pool, the excluded splits do. Not reachable for S16-R12.
10. T6 (SEQUENTIAL vs `BAR_SETS[0]`): **later.** They are equal today and step 16 changes no bars. Fix it when bars change.
11. T6 (refusal test; the lenient pool reader): **must-fix**, folded into I-2. The lenient reader is the pin-chain gap.
12. T7 (f3 `.tmp` left on a rename throw): **later.** A cosmetic leftover in a root-only directory.
13. T7 (resultText bounded by 500 events): **later.** Step 16 writes far fewer events.
14. T7 (the ships:false sentence names the power reason): **later.** `ships` is false only by the power bound, so the sentence is accurate.
15. T7 (ssh:// and user@ origins write no github-repo): **later.** F6 prints the placeholder and says so; the controller's remote form is known.
16. T9 (`stopped` state leaks across steps): **later.** Only one build runs on the host. Add `key={step.number}` when I-1 is fixed, since a refused stop is I-1's symptom in the UI.
17. T9 ("Needs you" not gated by owner): **later.** Display only; the server decides.
18. T9 (script lacks the promoted-admin 403s; the edit form is not in grabText): **later.** Server tests cover the 403s (`evolve16-steps.test.ts:456-468`).
19. T9 (dead CONFIRM.freeze; stepHash.ts unimported): **later.** Keep stepHash.ts as the third hash copy that the constraints name.
20. T9 (StepForm copies OTHER_RANGES; hsl colour): **later.** The server re-validates; style only.
21. T9 note (the script stubs the API): **n/a, note.** The real-server persistence is proven by the Task 2 DB tests and the rehearsal (54/54).
22. Note T3 c5 (command.ts narrowings): **later, resolved.** `step status` now has a schema 2 branch (`command.ts:177-196`).
23. Note T3 c6 (store.ts edit): **n/a.** Accepted.
24. T3 (step-file does not require frozen, the phase in the plan, or refuse F2 after the pin): **later.**
    - It is a root-only host CLI, its parameters pass the allow-list, and plan.ts `pending()` refuses notInPlan and pinned.
    - No web path reaches it.
    - Caveat: an F2 filed by hand after the pin gets a failed build mark that Retry cannot clear. That is root misuse only.
25. T3 (planSummary does not require `mark`): **later.** The runner always writes `mark`, and the server skips marks without one.
26. T3 (step-freeze answers rules_final for a closed step): **later.** A wrong refusal word, CLI only.
27. T2 M-1..M-8: **later.**
    - M-3 (400 vs 409) and M-7 (fallback to the draft plan) are cosmetic.
    - M-8 (N+1 reads) is fine at 50 steps.
    - M-2 (a regex that is too broad) only maps the trigger's texts to a fixed 409.
28. Note T4 c1 (BenchRunOptions.step): **n/a.**
29. T2 (exercised.ts reasons): **later, resolved.** The lines were removed in 05909eec.
30. T4 (`source: 'pool'` taken from `poolFile`'s presence): **later.**
    - For a build pool, `readStepPool` always sets `poolFile` or refuses, so the invariant holds.
    - If it ever broke, a reserve run with the pool's ids would error, not screen.
31. T4 (pass the pin, not the read sha): **later.** The read sha already equals the pin, checked by `resolveBuildPool` in the same chunk.
32. T4 (schema 2 that parses in neither form throws out of screeningStep): **later.** It fails closed: screening logs "unread".
33. T5 (`left` 0 on a failed list, and others): **later.**
    - plan.ts reads `left` from its own `removeTrialLeftovers`, which rejects on a failed list.
    - The strict committed-set parse is verified OK against the current base files.
34. T5 (pid guard; deadline `left:0`; a docker client outliving the unit): **later.** A spawned child's pid is never 0 or 1, and `cleanupOk:false` is authoritative.
35. T2 (a closed step's `controller` waitingOn never clears): **later.** Display only.
36. T2 (api-evolve-steps.mjs stub drift): **later, resolved.** Task 10 took it (2ecedb85, cf34cd44).
37. Note T8 m4 (a phase outside the plan is refused unmarked): **n/a.** The server's retry route refuses `not-in-plan`, so no Retry is lost.
38. T8 (NaN date compare; repeated refusal log; no held-stop or equal-time test): **later.** Dates come from DB ISO strings and are never NaN; a held-stop test would be nice.
39. Note T10 M4 (cadence not rehearsed): **n/a, note.** Watch the 5-min quiet window on live (exit check 2 evidence).

## Declined to judge

These are behaviours I considered and set aside as outside the plan or spec.

- **The plan only advances when the daemon tick reaches `selfImproveTick`.** A Settings pause, a waiting approve or a Guard deploy holds it, along with Stop and heartbeat detection. This is the design's chosen mechanism (§3 A, ruling T10 N1).
- **Abandon is refused while a build runs, even when the runner is down.** This is S16-R4 as written ("Nothing abandons on its own"). The controller's CLI `step close` remains the escape hatch.
- **An ok end written after the stop was filed loses to the stop**, so a good pool is discarded. This is ruled behaviour (Task 8 fix round).
- **Pinning when `cleanupOk` is false but the runner's re-list is clean.** This is ruling T8 c1.
- **The total cap during batch A leaves batch B unscreened** (B is "done (capped)" with no results). This is S16-R1 as written: the cap is one total.
- **Stale-claim exemption widened to all plan claims.** This is accepted T8 c2.
- **build-tasks' `--from-went-live` mode still runs its fixed CANDIDATES** (dropped after the build, at the cost of extra Guard time). This is step 15 behaviour, and only a cost.
- **The real `systemd-run`, KillMode and PATH behaviour on the host.** It is faked in every test by plan constraint. I judge it only as a go-live recommendation below.
- **Server phaseViews (newest mark) vs runner phaseViews (highest attempt).** They can differ only on out-of-order marks, which I found no writer producing.
- **A non-owner admin's unphased F6 result or F3 calibrate.** It cannot advance a phase: the phase evidence needs `phase` and `attempt`. This is admin-by-design (S16-R2).
- **The UI attention badge and counts details.** Display only.

## Recommendations

1. **Fix I-1, I-2 and I-3 before go-live 1, not after.** `plan.ts`, `select.ts` and `rules.ts` are among the 13 PINNED files, and step 16's freeze pins them. Any later edit, even a comment, makes screening refuse with `pins` and leaves only abandon.
2. **Smoke the build unit on the host before freezing step 16.** The build phase has only 3 attempts and at most 2 starts a UTC day, and systemd-run is faked in every test. For example: `systemd-run --unit axion-step9999-f2-1 --collect … node /srv/axion-evolve/guard/evolve/runner/cli.ts step run F2 build --step 9999 --attempt 1`. It should exit with usage 2, which proves that systemd-run, the node resolution and the environment work. Then check `systemctl is-active` answers `inactive`.
3. **After go-live 1 and before the freeze:**
   - confirm that `step-train-runs` returns at least 16 complete v5 train runs on `ca2daf17…`, or select will refuse (`currentRuns`) only at the end;
   - confirm that `/var/lib/axion-trial/15` is no longer needed. planTick removes the trial root of every ended step on its first tick.
4. **Watch the 5-minute quiet window on live.** Note in exit check 2's evidence that the rehearsal bypassed it.

## Assessment

**Ready to go live?** With fixes.

**Reasoning:** The seams agree end to end, the pin is enforced in three places, and nothing blocks the S16-R12 workload. Three small, low-likelihood gaps should be closed before go-live 1, because the freeze pins the files they live in:
- a build that can stay `running` for good with no owner action (I-1);
- a selection without its pin checks (I-2);
- a pin that can follow a mid-build amendment (I-3).
