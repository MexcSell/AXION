# Task 10 review: whole-step rehearsal, separation for the new writers, step 15 left-overs

Range 16b31264..2ecedb85 (a70c8198, 2ecedb85). I read the whole diff in nine passes: install.sh, command.ts and rehearse.test.ts; rehearse.ts in two passes; separation.test.ts in two passes; the server and contract files; the rehearsal script in two passes; api-evolve-steps.mjs and StepRules.tsx. I ran no tests, servers or git commands. I checked code outside the diff only for the named risks listed under "Focused checks".

### Spec Compliance

- ✅ **The rehearsal creates and freezes a build-pool step through the site.**
  - `newStep` fills the New step form with a build pool, phases and current set, then Saves.
  - `freeze` waits for `designState=published` and `waitingOn=owner-freeze`, then clicks Freeze and confirms.
  - Rules version 1 is asserted to be schema 2 and frozen by the runner's tick (web/scripts/api-evolve-step-rehearsal.mjs:118-121, 82-138).
- ✅ **Step A reaches `ready` with no CLI call of the script's own.**
  - Between the freeze and ready the script only GETs the API and re-navigates. No stdin word is sent for A, so the unit mode defaults to `ok`.
  - Every check asserts a runner-written mark, served through the site's DTO: plan marks once each, `ready` once, pin version 2 `frozenBy: 'runner'` with the F1 `pinned` event, and the requests done (mjs:122-134).
- ❌ **Forced failure and Retry meet the brief and exit check 2, but not the controller's "and recover".**
  - The brief and exit check 2 ask for "failure, Retry and abandon", and step B does all three:
    - its unit dies and the build fails with its fixed reason, which is the plan's, not the driver's;
    - the plan removes the left container before its failed mark;
    - Retry files attempt 2, which is seen `running`.
  - The controller's review point "press Retry and recover" is not met. Attempt 2 is held and abandoned, so no retried attempt ever finishes and moves the plan on. See I1.
- ✅ **Abandon of a second step during its build.**
  - Abandon on B during the held attempt 2 files the stop first. The plan stops the unit and the build shows failed, "stopped by the owner".
  - The second Abandon ends the step, and the trial root goes (mjs:166-180).
- ✅ **Separation (3).** The 9xx fixture goes through the writers, with the real code where it exists:
  - the real `planTick` and the real `runF2 --step` as the unit;
  - the real `selectPhase` and `runResult` (in-process via the plan);
  - plan marks, F2's start, build and end events, F3 select with text, and the F6 result with text;
  - the pin body and the pin's F1 event. That event is emulated with its fixed keys; the real CLI's copy is tested in server/test/evolve16-step-cli.test.ts.

  Positive controls show the ids really went in: pool.json, qualified.json, requests.json, build.log, candidates.json, the request texts and tasks.json. The no-trace assertion covers stored events, the pin body, the reasons, the logs, the shown lines and result.md (evolve/runner/steps/separation.test.ts, the new test).
- ✅ **The pinned table lists are unchanged.**
  - In separation (2), only the regex of the "call no step command" test is widened, adding File, Pin, Pool, Close, step-file, step-pin, step-close and steps/plan.
  - The `pinned` table lists of signals, evidence and ideas are not in the diff.
- ✅ **rehearse.ts is excluded and refuses the live setup.**
  - install.sh removes rehearse.ts and its test after the extraction and before INSTALLED_COMMIT, and a test pins that order.
  - It refuses an AXION_GUARD_ROOT that is unset, relative or `/`, that is under or contains `/srv/axion-evolve` or `/var/lib/axion-trial`, and any database not `axion_e2e\d*`.
  - The mission CLI re-checks the env file's database name.
  - Fail-closed fake host. See I2 for a symlink gap.
- ✅ **Item 2: the freeze text.** shared/contracts/src/metric-guard.ts:197 now says the route files an F1 request and one audit row, and the runner freezes. This matches the evolve15 route test: the route writes no rules row and no event. No test pins the old text (grep).
- ✅ **Item 3: the race tests.**
  - `blockedOnLock(pid, 5000)` polls `pg_stat_activity.wait_event_type = 'Lock'` for the waiter's backend pid every 25 ms.
  - It throws past 5 s, and both 300 ms sleeps are replaced (server/test/evolve15-steps.test.ts:224-235, 325, 344).
- ❌ **Item 1: two step 15 R6 citations remain, as carry-overs for the controller, not an implementer defect.**
  - They are at evolve/runner/steps/tick.ts:1 ("rulings R6, R9") and :12 ("(ruling R6)"). The implementer was told not to edit tick.ts.
  - The controller must reword them, or record a one-line ruling in the ledger.
  - The rest are done: command.ts, tick.test.ts, steps.ts, coverage.test.ts, StepRules.tsx and evolve-steps.ts (×2).
  - My uncapped grep over evolve, server/src, server/test, web/src, web/scripts and shared (`rulings? R6`, `(R6)`, `, R6`, without `of S15`, `S<n>-R6` and `R6-<n>`) finds only these R6 citations besides the two in tick.ts:
    - in a step 16 context, S16-R6: screen.ts, select.ts, screen16.test.ts, evolve-missions.ts:182 and evolve16-step-cli.test.ts:10;
    - outcome-tick.ts:1, which is in an S6 list;
    - the unrelated slot ruling R6 at evolve/slot/run-checks.sh:22 and evolve/guard/e2e-scripts.test.ts:99;
    - server/src/evolve-loop/steps.ts:25 and :238, which already say "ruling R6 of step 15".
- ✅ **The api-evolve-steps.mjs stubs follow the contract.**
  - `phaseList` and `todoOf` leave out `at` and `reason` (absent, not null). A todo phase is at attempt 0.
  - Retry drops `reason`.
  - PUT answers `pending-scrub` and `waitingOn: 'runner'`.
  - step14 waits on `runner`. step13plain and step16draft wait on `owner-freeze`, and both branches are checked.
- ⚠️ **Cannot verify from the diff:**
  - the run results themselves: rehearsal 39/39, steps 103/103, runner 1156/1157, and the DB tests the controller ran;
  - that the rehearsal's selection "ships", so ready waits on `controller`. The check accepts either value.
- ⚠️ **The e2e27 database and ports 5872/5873 are run settings, not enforced by the code.**
  - The script and rehearse.ts accept any `axion_e2e*` database. The script refuses only ports 5190/5191.
  - That is acceptable as code, but the controller's run must set `E2E_DATABASE_URL=…/axion_e2e27`, `E2E_API_PORT=5872` and `E2E_WEB_PORT=5873`. The report says the implementer did.
- ⚠️ **Process note for the controller, not a code finding.** The report says the implementer ran server vitest DB files on axion_e2e27: the race tests 5×, and four files, 92/92. The global constraints say "No server DB tests by implementers". The controller re-ran them, so the evidence stands either way.

### Strengths

- The rehearsal drives the real `stepTick`, `planTick`, mission CLI, batchStatus, selectPhase and runResult against the e2e DB.
  - Only the host, the unit and the bench counts are faked.
  - The fake host is fail-closed, and its systemd-run regex pins the exact unit argv the plan must produce: unit name, attempt cap and the `--step/--attempt` match. So a drift in the plan's unit command would fail the run.
- The check lines mostly read state that the runner wrote, through the site's DTO:
  - plan marks, the pin version and `frozenBy`;
  - request states and fixed reasons;
  - the trial-root removal and the container cleanup.
- The outside-plan request is refused by the runner, after it is stored. The check sees a stored, refused row with the fixed reason and no plan mark, which is real state.
- The separation test has real positive controls, plus a self-check that the regex finds an id.
- The mission CLI subprocess gets a minimal env: PATH, HOME and DATABASE_URL. The server reads `.env` nowhere (grep: no dotenv or loadEnvFile in server/src), so the worktree's server/.env symlink cannot redirect it to another database.
- The race-test helper fails loudly instead of going on with an order it did not make.
- Anti-gaming is clean:
  - fixture ids are 9xx (t901-t974, M-9xx, run ids `t900`.., `rehearse-run-N`);
  - refusal and error texts are fixed and quote no value;
  - no task id, check name, per-task result or rate appears in a test name, comment, log line or commit message;
  - the rehearsal also greps every DTO and page text it saw for 9xx ids.

### Issues

**I1, Important: Retry is never shown to recover.** web/scripts/api-evolve-step-rehearsal.mjs:166-176
- **What:** After the forced failure, `say('unit hold')` makes the retried attempt 2 hang until it is stopped and abandoned. The rehearsal proves that Retry files attempt 2 and that attempt 2 starts. It never proves that a retried phase completes and the plan carries on to the next phase. That is the path step 16 itself will need if its live build fails once.
- **Why it matters:** The controller's bar is "force a failed unit, press Retry and recover". Exit check 2 and the brief are met only literally ("failure, Retry and abandon"). A defect in the done mark of an attempt above 1 would pass this rehearsal. Examples: the done mark keyed on attempt 1, the start/done once-only logic, or the `waitingOn` after a retried done. The plan and tick unit tests may cover it, but the rehearsal is the end-to-end evidence.
- **Fix:** Show recovery with a different unit mode on the retried attempt, then abandon during a held build.
  - Preferred: on B, `unit die` then Retry with `unit ok`. Assert that build is done at attempt 2 and that batchA starts or a later phase is marked, from the DTO and the page.
  - Then use a third step C (`unit hold`) for the Abandon-during-build part. The die and ok runs on B use both of B's daily build starts (at most 2 per step per UTC day), so B cannot also host the held build.
  - Keep A untouched, so its "no action between freeze and ready" claim stands.

**I2, Important: the production refusal is defeated by a symlink, and the root is overwritten without checking that it is empty.** evolve/runner/steps/rehearse.ts:55-62, 115-122
- **What:** `rehearsalRefusal` uses `path.resolve`, which does not follow symlinks. With `AXION_GUARD_ROOT=/tmp/x`, where `/tmp/x` points at `/srv/axion-evolve` (or at a copy or bind mount of it, such as `/srv/axion-evolve.old` or a restore), the refusal passes. `main` then writes `state.json`, `secrets/live.env` and `secrets/rehearse.env` unconditionally (`writeFileSync`, so it overwrites), and creates tree/, steps/, trial/ and live.git there.
- **Why it matters:** The controller requires that the rehearsal be impossible to run against production. Overwriting the live `state.json` or `secrets/live.env` would break the live runner and the slot. The likelihood is low, since the driver always uses mkdtemp, but the fix is cheap.
- **Fix:**
  - (a) Apply `realpathSync` to the root, or to its nearest existing parent, before the prefix checks.
  - (b) Refuse a root that already exists and is not empty, or at least one that holds `state.json`, `secrets/`, `guard/` or `repo.git`. The driver's fresh mkdtemp root always passes.
  - Add both cases to rehearse.test.ts with a temp symlink.

**M1, Minor: one check line asserts a value the driver wrote.** mjs:130, 136
- **What:** "the build's F2 end event is ok with the qualified count" checks the F2 end event, which the fake unit itself wrote (rehearse.ts unit `ev({stage:'end', ok:true, qualified:40})`). The page check `/40/` on the build node's count reads the same value, and the pattern is loose: it would also match "140" or "400".
- **Why it matters:** That sub-claim cannot fail on a product defect. The meaningful evidence on the same line is real: the select event and the report's F6 result. So are the pin's `poolCount: 40`, which the runner read from pool.json, and the done mark. The check name suggests more than it proves.
- **Fix:**
  - Reword the clause to "the fake unit's end event is served", or drop it.
  - Anchor the page count to the pin's count, which is runner-derived. Match `\b40\b`, or read the specific qualified and pool elements.

**M2, Minor: the trial-root removal checks lack a precondition.** mjs:146, 179
- **What:** `!existsSync(join(root,'trial',String(n)))` would pass if the root had never been created. Today it was, because the fake clone creates it and a clone outside TRIAL would fail closed.
- **Fix:** Before Close or Abandon, assert that the directory exists.

**M3, Minor: the header comments overstate the rehearsal.**
- mjs:4 says the script "runs no CLI command of its own". The stdin word `file outside-plan` makes rehearse.ts file a request through the mission CLI's step-file on the script's behalf. This happens on step B only, after A's ready, so A's claim is unaffected.
- rehearse.ts:8-9 says any other program throws and nothing reaches the real host. F4 and F5, if one were requested from the site, run in-process with their own `execFile`: `git --git-dir <scratch>/repo.git`, `tmux ls`. These are read-only and never triggered in this rehearsal.
- **Fix:**
  - Reword both comments.
  - Optionally, wrap `fx` so that an F4 or F5 request fails closed in the rehearsal.

**M4, Minor: the rehearsal bypasses the tick's quiet memo.** rehearse.ts:282
- **What:** A fresh `{...fx}` for each tick deliberately bypasses the quiet memo. The rehearsal therefore proves the plan's logic under a different effects lifecycle than selfimprove.ts uses, with a persistent fx and minute-scale quiet periods. A memo that never clears after a phase change would not be caught here.
- **Fix:** Say so in the step 16 report's evidence for exit check 2, and point to tick.test.ts's quiet-memo tests. Alternatively, add a short persistent-fx run if the quiet constants allow it.

**M5, Minor: the hands-off check is narrower than its name.** mjs:148
- **What:** It checks step A's events only. It does not check requests' requesters (the DTO carries no `requestedBy`), and it does not check step B.
- **Fix:** Extend it to B. Alternatively, rename it to "no event of step A by the controller", since the live exit check 4 uses the DB anyway.

**M7, Minor: separation (3) covers the success path only.**
- **What:** `runF2` exits 0 and the plan reaches ready, so no `failed` mark and no not-ok F2 end event ever meets the 9xx fixture. In the rehearsal, step B's failure happens before any pool exists.
- **Why Minor:** I read plan.ts. The failed mark's summary is `{phase, attempt, mark, waitingOn, reason?, ...counts}` (plan.ts:279), and every reason comes from the fixed `PLAN_REASONS` (plan.ts:49-72). No id can enter today.
- **Fix:** Add one failing pass to the separation test, so that a regression is caught. For example, a pool file that differs from its pin, or a unit that ends not ok after writing qualified.json.

**M6, Minor: an unhandled rejection is possible in the second race test.** server/test/evolve15-steps.test.ts:343
- **What:** `second` has no rejection handler. If `blockedOnLock` throws and `second` later rejects, the result is an unhandled rejection on top of the failure.
- **Fix:** `second.catch(() => {})` before the await, or the `.then(ok, err)` pattern of the first test.

**Changes outside the brief's file list**

All are correct and safe:
- **server/src/evolve-loop/steps.ts:** the docblock comment only. No production behaviour changes.
- **shared/contracts/src/evolve-steps.ts:** two comments only.
- **evolve/runner/steps/command.ts:** the header comment only.
- **shared/contracts/src/metric-guard.ts:** a `ROUTE_NO_INPUT` text value. It is runtime data, but documentation-only, and no test pins the text.
- **Server tests:** additive. The evolve16-step-cli pin separation test and the two bad PUT rules are sound. The evolve16-steps `note` and `missions` entries assert 400.
- **api-evolve-steps.mjs:** follows the controller's addition. 2ecedb85's wait on "now draft next freeze" fixes the base's wrong-step selection: the list is newest first, so 17 was selected.

**Focused checks (risk → what I checked)**

- **Live paths beyond AXION_GUARD_ROOT** → `runnerPaths`, config.ts:206-229. Every path derives from AXION_GUARD_ROOT. `TRIAL_BASE` is used by plan.ts only as the default of `deps.trialBase`, which rehearse.ts passes.
- **The mission CLI reading a `.env` that points at a live DB** → no dotenv or loadEnvFile in server/src. evolve-missions.ts reads `process.env.DATABASE_URL` only.
- **A direct child_process call that bypasses the fake proc** → effects.ts uses `realProc` only as the default of `o.proc`. The rehearsal passes `proc: host`, and `spawnGuard` points at a nonexistent guardBin. f4-review.ts and f5-golive.ts `execFile` read-only git and tmux, and only when an F4 or F5 request exists (M3).
- **Hardcoded live paths in f2-build.ts `trialPaths` (`/var/lib/axion-trial/<n>`, `/srv/axion-evolve/steps/<n>`)** → its only caller is `runF2` (f2-build.ts:313), and there `deps.trialRoot` and `deps.outDir` override it. plan.ts, tick.ts and unit.ts do not use it. The rehearsal never runs `runF2`: the fake unit stands in for it, so these paths are not reached.
- **Removing files from the guard copy breaking an integrity check** → I ran an uncapped search over evolve/ for `INSTALLED_COMMIT` and `guardCommitFile`, and for `ls-tree`, `diff -r`, `sha256sum` and `git archive`.
  - `INSTALLED_COMMIT` is read only by install.sh:64 (the skip check) and effects.ts:1259, which reads the sha.
  - The ls-tree and archive hits are candidate, base or bench operations, such as guard/effects-docker.ts:436 on `cfg.repo`.
  - Nothing compares the installed guard copy with the commit, so removing the two files breaks no check.

### Flake analysis (advisory, confidence low)

**The symptom.** After `PATCH role=admin`, `mp.goto('/evolve?tab=steps')` never showed `[data-steps-list]`, then the click on step 16 timed out. That is about 45 s without the list, which means a stuck page state, not slowness.

**Made unlikely by what I saw:**
- **A stale server role:** server/src/auth/session.ts says it resolves the signed-in user "cached per request". I did not trace the PATCH role handler, so session revocation on a role change is not checked.
- **Rate limiting:** server/src/ratelimit.ts states that reads are never limited, and the stubbed route is a read.
- **A service worker bypassing `page.route`:** there is no service worker or PWA in web/src.
- **A persisted client role:** web/src/store/auth.ts has no persist, and `apiBoot` fetches `/me` on each load.

**The likeliest remaining cause.** It is a boot-time failure on Mira's page that the SPA does not retry:
- `apiBoot` (web/src/store/auth.ts:140-153) sets `phase: 'offline'` on any network blip, 5xx or UNAVAILABLE from `GET /me`.
- If `/me` instead yields nothing usable, `EvolvePage` renders `Denied` (EvolvePage.tsx:26), because `isAdmin(useMe())` is false.
- Either way, the Steps list never mounts, which matches "the page seemed to stay without the list".
- Under load (the rehearsal runner and vite on the same host), a transient `/me` or `/people` failure on that one navigation is plausible at 1 in 6.

The other candidate is the member page's first load (line 379) leaving a pending wait or poll state that the reload races. I could not tie that to the code.

**Recommended:**
- Before `mp.goto`, wait until `(await mp.request.get(base+'/api/v1/me')).json().me.role === 'admin'`.
- On failure, dump `mp.locator('main').innerText()`, a screenshot and `/me`'s role, so the next failure names its state.
- Optionally, do one `mp.reload()` retry if `[data-steps-list]` is absent after 5 s. Treat this as a diagnosis aid, not a fix: if the dump shows "offline" or "Administrator access is required", the cause is the boot path above.

### Assessment

**Spec compliance:** ❌
- Against the brief and exit check 2 ("failure, Retry and abandon"), every item is met except item 1's two tick.ts citations. Those are a controller carry-over, because tick.ts was off-limits.
- The ❌ is for the controller's binding review point "press Retry and recover", which the rehearsal does not show (I1).

**Task quality:** Needs fixes

**Reasoning:**
- The rehearsal is honest. It drives the real tick, plan and CLI against the e2e DB, and nearly every check reads runner-written state, so exit check 2's "ready with no CLI call" is genuinely evidenced.
- Two cheap fixes are needed before it is the go-live evidence:
  - show that a retried phase recovers (I1);
  - close the symlink and non-empty-root hole in the production refusal (I2).
