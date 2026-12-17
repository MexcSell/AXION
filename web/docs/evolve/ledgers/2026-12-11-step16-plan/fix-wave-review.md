# Step 16 final review: fix-wave re-review (9104b874..ede08aec)

Reviewer: a single scoped re-review, read-only, on 2026-12-11.

**Scope.** I read the whole diff of the 14 commits. Line numbers are from my own reads at `ede08aec` in `/home/luca/AXION-s16-fix`. For context I read `plan.ts`, `select.ts`, the `screen.ts` pool and state path, `unit.ts`, the server `steps.ts` (planView, freezeRules, requestFreeze, retry, stop, endStep, appendStepEvent, fileRequest), the CLI `step-freeze`/`step-event` and the effects `stepFreeze`/`stepCall`. I re-ran no suites and no tests.

PINNED files in this diff: `plan.ts`, `select.ts`, `screen.ts` and `unit.ts`. `rules.ts` is pinned too, but only its test changed. None of these is pinned: `tick.ts`, `rehearse.ts`, `effects.ts`, `bench.ts`, `stepcli.ts`, install*, server, shared and web.

## Finding Verdicts

- **I-1 (plan.ts): ADDRESSED.**
  - The rule is at `evolve/runner/steps/plan.ts:550-563`. It fires only on a running phase that is not a batch, has a start mark at k, has a refused or done request at k, and has no pending or claimed request at k.
  - **It cannot fire wrongly:**
    - A claimed request whose mark is late is neither refused nor done, and `run()` sends it to `claimed()` before `advance()` anyway.
    - Every runner path writes its mark before it finishes the request: `fail()` at `:294-297`, the done paths in `pending()`/`claimed()`/`build()`, and `stop()` at `:346`.
    - `this.requests` comes from the step-state snapshot, which the tick reads before `run()` reads the plan events. So a request read as done always comes with its done mark.
    - The batches are excluded. The existing replay and crash tests are unchanged and the fixer reports them green; only the systemd-run argv regex changed in the old plan.test.
  - **The build order is right:** `active(k)` first (a rejection is a Wait), then `stopBuildUnit`, then asked again; a unit that is still there gives `none`. Then `left(true)` (a rejection is a Wait), then the failed mark with `left`. Each step can be resumed: the same rule matches on the next tick until the mark exists.
  - The reason is a fixed text of 41 characters, within PLAN_REASONS and `KNOWN_REASONS`.
- **I-1 (server): ADDRESSED.**
  - At `server/src/evolve-loop/steps.ts:137-145`, `buildRunning` = the newest build mark is a start at k AND an F2 phase=build request at k is pending or claimed.
  - A claimed F2 whose unit is active still blocks Stop→not-building and Abandon→building (`:357`, `:380-381`). The test covers pending too.
  - The residual window is under New Breakage 1.
- **I-2: ADDRESSED.**
  - `select.ts:209-214` checks the rules in screening's order:
    - the parse in the frozen form, else the pinned form, as screen.ts's `governingStep` does;
    - `rulesSha256` against the stored sha;
    - `checkPins(s.rules.codePins, root)`.
  - `select.ts:240-245` checks the pool: `fx.stepPool` and then `resolveBuildPool` for a build pool, and `checkPool` for a reserve pool. These are the same functions `readStepPool` uses (`screen.ts:169-197`).
  - The refusal texts are fixed: `SELECT_REASONS.rules` and `.pins` (`:171-172`), and `.pool`.
  - Select does not repeat screening's version 3, base and all-train parse, but that is implied: `resolveBuildPool` requires the file hash to equal the pin, and the pin was taken from a file that `buildPoolFile` validated.
  - **The Task 6 fixture is still exact:** the `select.test.ts` diff changes only setup (a real version 3 pool file, true pins, the true hash, the same t950+ ids). No assertion of the fixture test changed.
- **I-3: ADDRESSED.**
  - `poolFixedByBuild` (`steps.ts:224-231`) applies when a build start mark of this step exists and `withoutPin(pool)` differs from the current version's pool.
  - It is called in `freezeRules` (`:249`), after the step row's `for update` (`:242`), and the CLI `step-freeze` maps it to `build_started` (`evolve-missions.ts:1138-1139`). The early check is in `requestFreeze` (`:280`). The route answers 409 with the fixed `STEP_POOL_FIXED_TEXT` (`:364`, `:485`).
  - The runner's version 2 pin goes through `step-pin`, never `freezeRules`; the only caller is `evolve-missions.ts:1137`.
  - A reserve-pool or schema 1 step has no build start marks, so step 15's amendment path is untouched.
  - The runner's wrapper passes any error word on (`effects.ts:889`), so the F1 is refused with `freezeRefused('build_started')`.
  - A residual race is under New Breakage 4.
- **M1: ADDRESSED.** `unit.ts:34` sets `BUILD_RUNTIME_MAX_SEC = 86_400` and `:68` passes `--property=RuntimeMaxSec=86400`. The 24 h value was accepted by the controller. A host smoke run is still needed.
- **M2: ADDRESSED.**
  - `plan.ts:456`: the lock is removed right after `buildUnitBusy` answers false. That function lists active, activating and deactivating units (`unit.ts:50-53`), and a rejection is a Wait.
  - The removal comes before the claim and `startBuildUnit`, in the same single-threaded tick, so no F2 started by a unit can hold the lock at that moment. A deactivating unit, whose cleanup is still running, counts as busy.
  - Only an F2 run by hand outside a unit could be hit.
- **M3: ADDRESSED.** `install-lib.sh:269-279` fails closed when the list fails. It is called at `install.sh:33`, before anything changes.
- **M5: ADDRESSED.** `tick.ts:224-231`: a publish that is refused or throws now runs `planTick` in the same tick. The unphased requests still wait.
- **M6: ADDRESSED.**
  - `StepPhases.tsx:29-40` (`retryWaiting`, `needsOwner`), `:84`/`:92` (Retry disabled with the fixed text) and `:132-133`/`:195-197`.
  - Only a pending or claimed request at a higher attempt counts. A refused Retry keeps "Needs you"; so does the runner's refusal of a filed Retry, which writes its own failed mark at k+1 and leaves the row refused.
- **M8: ADDRESSED.**
  - Only a `readFile` error other than ENOENT is marked `transient` (`effects.ts:2257-2258`).
  - `screen.ts:176-178` turns that mark alone into a thrown wait. Not JSON, a missing file, or any hash or count mismatch inside `resolveBuildPool` still returns `'pool'` (`:179-189`).
  - The select pre-check (`plan.ts:466-470`) waits only on `transient === true`. Anything else goes on to select, which refuses it.
  - So a sha mismatch can never wait. The limits of the `transient` class are under New Breakage 2.
- **M9: ADDRESSED.** `rules.test.ts:196-207` checks the real tree: every pinned path is a file, lies under `evolve/` and is not in install.sh's `rm -f` list; also `codePins(repo)` equals PINNED and `checkPins` is clean.
- **T4m: ADDRESSED.**
  - `screen.ts:349` makes `build` come from the governing rules.
  - `:508-515` and `:528` derive the source from it. A build pool never falls to the reserve.
  - `:187` passes the pinned `poolFileSha256`, which `resolveBuildPool` has just checked to equal the read hash.
- **T8m: ADDRESSED.** `plan.ts:340-342`: the end wins only when both times parse and end ≤ filed; otherwise the stop wins.
- **T10m: ADDRESSED.**
  - `rehearse.ts:96-100` and `:143-146`: the real path is set into `AXION_GUARD_ROOT` before `runnerPaths`.
  - A nit: `rehearsalRoot` runs `realOf` again after its own check, rather than returning the exact value it checked. The window is microseconds, in a scratch-only tool.

## New Breakage in the Fix Diff

1. **Minor: Abandon can pass while an F2 unit is still alive (server, not PINNED; the guard would go in PINNED `plan.ts`).** `server/src/evolve-loop/steps.ts:142`.
   - **When it happens.** A claimed F2 is ended by some other hand: a manual `step-request`, or the stale-claim refusal under CLI version skew. Until the runner's next plan tick, or for as long as the runner is down, `buildRunning` is false although the unit may still run. An owner's Abandon is then accepted.
   - **What follows.** The step is no longer frozen, so `planTick` never stops that unit. It runs until RuntimeMaxSec (24 h). Meanwhile `buildUnitBusy` and the new install.sh check stay blocked, and tick (1) (`plan.ts:243-248`) removes the step's trial root under the live build.
   - **Why only Minor.** It needs an out-of-runner write and a tight window. The controller's CLI `step close` already had this shape, and it is the reviewer's own suggestion (b).
   - **Decision before the freeze.** If a guard is wanted, it belongs in PINNED `plan.ts` (tick (1) could skip an ended step whose unit is still active), so it must be decided before the freeze.
2. **Minor: a permanent IO error makes screening and select wait without bound (PINNED `screen.ts` and `plan.ts`; the mark itself is in `effects.ts`, not pinned).** `effects.ts:2258`, `screen.ts:177`, `plan.ts:466-470`.
   - `transient` covers every error other than ENOENT, permanent ones included: EACCES, or EISDIR, which `bench.test.ts` uses as its own example.
   - A `pool.json` that stays unreadable therefore waits without bound: one log line a day and no owner signal. The batch shows `running` and select stays pending.
   - This is the ruling's trade-off. A mismatch can never land here. The owner can still Abandon.
3. **Minor: host-copy doc drift (not PINNED).** `evolve/runner/stepcli.ts:92` lists the `step-freeze` refusals without `build_started`. It is behaviour-neutral, because `effects.ts:889` passes any word on.
4. **Minor: the I-3 binding check does not fully serialize with the start mark (server, not PINNED).**
   - `freezeRules` locks the step row, but the start mark's writer does not: `appendStepEvent`, `steps.ts:288-294`, has no `for update`. The CLI comment "checks it under the step's lock" therefore overstates it.
   - The owner's path is safe, because one runner tick serves both the F1 and the plan.
   - Only a controller `step-freeze` run at the same moment could race. Even then it matters only if its transaction stays open across the mark, the trial-root step, systemd-run and F2's own rules read, which is seconds. Under READ COMMITTED, a freeze that commits before F2 reads the rules is consistent anyway.
   - A fix would be one `select … for update` in the `step-event` CLI for `fn = 'plan'`.

There is no Critical or Important breakage.

## Out-of-Scope Observations

- **A transient error still costs a finished build (PINNED `plan.ts`).** `plan.ts:414` turns any `stepPool` throw at the pin read into `poolUnreadable`, so a transient IO error fails a finished build and spends an attempt. That costs more than the select case this wave fixed, and the `transient` mark is now available there. It is outside M8's text. Since `plan.ts` is PINNED, it can only change before the freeze.
- **The page cannot abandon while the runner is down (web, not pinned).** The page's stop-first Abandon answers 409 (not running) for a build start whose F2 ended, until the runner writes the I-1 mark. If the runner is down, the page cannot abandon although the server would allow it. The fixer reports this (concern 2); web can change after the freeze.
- **Smoke RuntimeMaxSec on the host.** Add it to the host smoke of the build unit (final review recommendation 2).

**Anti-gaming: clean.**
- No `T-`/`M-` ids and no non-9xx task ids appear in the added lines or the commit messages.
- The fixtures are 901-904, 915, 916, 940 and t950+.
- The new reasons, log lines and the 409 text are fixed strings, with no rates.
- No allowlist file changed. The contract (`evolve-steps.ts:127`) and the validator (`validators.ts:647`) both mark `phase` and `attempt` optional. The server emits them only for plan rows (`steps.ts:176-177`), and the int column reads as a number. The host copy has no StepRequestDto; the runner reads step-state.

## Verdict

**Fix wave:** All findings addressed, no new Critical/Important breakage.

The four Minor items are optional:
- Items 1 and 2 and the `plan.ts:414` observation all touch PINNED files. They must be decided (fix or accept) before step 16 is frozen.
- Items 3 and 4 are outside the pinned files and can wait.
