# Task 10 report: whole-step rehearsal, separation for the new writers, step 15 left-overs (S16-R9, R10)

Branch s16-t10 in /home/luca/AXION-s16-t10. The base is d36800c1, plus the s16-t8 merge (16b31264, s16-t8 head 92b7dfce), as the coordinator asked. The rehearsal and every test below ran against the final plan.ts.

Commits:
- a70c8198 evolve(16): whole-step rehearsal on the test stack, separation for the new writers, step 15 left-overs (S16-R9, R10)
- 2ecedb85 evolve(16): the admin strip check waits for the selected step's Now (the old one fades out first)

Nothing else is committed. server/.env is a local, gitignored, untracked symlink to the main checkout's .env, which api-e2e.sh needs. It is not committed.

## What was built, file by file

### New files

**evolve/runner/steps/rehearse.ts**
- What it is: the rehearsal runner, used by the test stack only.
- Refusals:
  - It refuses (exit 2, with fixed texts in `REHEARSE_REFUSALS`) when AXION_GUARD_ROOT is unset, relative or `/`.
  - It also refuses when AXION_GUARD_ROOT is under or contains /srv/axion-evolve or /var/lib/axion-trial.
  - It refuses when REHEARSE_DATABASE_URL is not an `axion_e2e<n>` database.
- Root setup, in a temp dir:
  - tree/: the pinned files, plus a synthetic evolve/bench/tasks.json of 9xx tasks;
  - steps/;
  - trial/;
  - live.git;
  - state.json, holding the e2e database name;
  - secrets/live.env, holding the e2e URL with no credentials;
  - secrets/rehearse.env.
- The loop: it drives the real `stepTick` (publish, F1 freeze, planTick, unphased requests, then the late part). It uses the real makeEffects mission CLI, the real batchStatus, selectPhase and runResult, and the real F6 run.
- Each tick gets a fresh `{...fx}`, so the quiet memo never hides a change. Ticks run every 600 ms.
- The host proc is faked:
  - The `docker run … evolve-missions.ts` call runs locally under tsx in server/, with DATABASE_URL set to the e2e URL. It first checks the env file's database name.
  - systemctl list-units, is-active and stop are faked.
  - systemd-run starts a simulated F2 unit in one of three modes:
    - ok: the start event, then pool.json, the build event and an ok end with the pool count;
    - die: the start event, then a left trial container, then inactive;
    - hold: beats until the stop, then an end event that says stopped.
  - docker ps, images, rm and rmi are faked.
  - `git clone --bare --no-local` is faked for the trial root.
  - Any other program throws (fail closed).
- stdin words:
  - `unit ok|die|hold`;
  - `file outside-plan <n>`, which files an F6 phased request for a phase outside the plan, runner side;
  - `quit`.
- At the end it prints one summary line of counts.

**evolve/runner/steps/rehearse.test.ts**
- It tests the refusals.
- It tests that install.sh holds the rm line after the extraction and before INSTALLED_COMMIT.
- It tests that the pool fixture passes parseTaskSet and buildPoolFile.

**web/scripts/api-evolve-step-rehearsal.mjs**
- What it is: the browser and API driver.
- Guards:
  - DATA_MODE=api is required.
  - The e2e database is required.
  - The live ports 5190 and 5191 are refused.
- It spawns rehearse.ts with a fresh mkdtemp root, and with only PATH, HOME, AXION_GUARD_ROOT and REHEARSE_DATABASE_URL in its env.
- It runs step A (all five phases, to ready, then Run F6, then Close) and step B (no report phase: die, outside-plan, retry, hold, abandon twice).
- Then it runs the separation checks and the runner summary check.

### Changed files

**evolve/runner/steps/separation.test.ts**
- Header (3).
- The third test's regex now also covers the step 16 writers.
- Two new tests, described under "Separation coverage".

**server/test/evolve16-step-cli.test.ts**
- New test: `step-pin` separation. A pin that carries a mission list or a 9xx id anywhere is exit 2 and writes nothing. The pin's F1 event has its fixed keys and no text.

**server/test/evolve16-steps.test.ts**
- The list of bad PUT rules gains a build-pool `missions` list and a `note` holding a 9xx id. Both are expected to be 400.

**server/test/evolve15-steps.test.ts**
- Item 3: the race tests' sleeps are replaced, see "Step 15 left-overs".
- Item 1: one test name now reads "(ruling R6 of S15)".

**evolve/install.sh**
- After the archive extraction, `rm -f` of rehearse.ts and rehearse.test.ts. The extraction line itself is kept verbatim, because evolve/guard/effects.test.ts pins it.

**web/scripts/api-evolve-steps.mjs**
- The stubs follow the contract:
  - a todo phase is `{phase,state:'todo',attempt:0}` with no `at` and no `reason`;
  - a non-todo phase has `at` and no `reason` unless it failed;
  - a PUT returns pending-scrub, waiting on `runner`;
  - Retry drops the reason;
  - step 14 waits on `runner`.
- New checks:
  - a published draft with no rules shows no phase map, and its strip reads "Now Draft / Next Freeze / owner (freeze)";
  - the step 14 strip waits on the runner.
- The admin check now clicks step 16 before it reads the strip. The list is newest first, so step 17 was selected. This check failed on the base before any change of mine; I confirmed that by running the original script.
- The second commit makes that check wait until the strip shows step 16's "Now". The strip's AnimatePresence keeps the old Now during its exit, so the extra text could mix the two steps.

### Item 1 rewording files

The R6 citations now read "ruling R6 of S15" in these files:
- evolve/runner/steps/command.ts
- evolve/runner/steps/tick.test.ts (header and one test name)
- server/src/evolve-loop/steps.ts
- server/test/contracts/coverage.test.ts (comment only)
- web/src/features/evolution/StepRules.tsx
- shared/contracts/src/evolve-steps.ts (two places)

### Item 2 file

**shared/contracts/src/metric-guard.ts**
- The freeze route's text now describes the step 15 flow: the owner's freeze is filed as an F1 request with one audit row, and the runner freezes the rules version.

## The rehearsal's check lines (final run, all PASS, no ids)

```
PASS Runner: the rehearsal runner starts against the e2e database
PASS A: the New step form saves a build-pool draft with the five phases
PASS A: the draft waits for the runner (its design waits for the scrub); five phases to do
PASS A: the runner publishes the design and the owner freezes from the site (an F1 request)
PASS A: the runner's tick freezes the schema 2 rules as version 1 for the owner
PASS A: the plan reaches ready with no action between the freeze and ready
PASS A: every phase is done at attempt 1
PASS A: the build was seen running before it was done (the map moved by itself)
PASS A: ready waits on the owner's close (or the controller when the selection ships) — controller
PASS A: the pool pin is rules version 2, frozen by the runner, with the pool count (F1 pinned event)
PASS A: the plan marks: start and done of each phase once, then ready once; start and done wait on the runner
PASS A: the build's F2 end event is ok with the qualified count; the select event and the report's F6 result exist (attempt 1)
PASS A: the plan's requests (F2 build, F3 select, F6 result) were filed by the runner and are done
PASS A (page): five nodes done; the strip says Ready and waits on the owner (close) or the controller; Close is on
PASS A (page): the build node shows its counts (qualified and the pool)
PASS A: Run F6 files the unphased result; the tick serves it in process (request done, a new F6 result event without a phase)
PASS A: Close ends the step (the owner, from the site)
PASS A: the runner removes the trial root of the closed step
PASS A: no event of the step was written by the controller (hands-off)
PASS B: the New step form saves a draft without the report phase
PASS B: published and frozen from the site
PASS B: the build unit that dies fails the build (attempt 1) with its fixed reason; the step waits on the owner (retry)
PASS B: the trial container the dead build left is removed before its failed mark (which counts 0 left)
PASS B: a request for a phase outside the frozen plan is refused with its fixed reason
PASS B: … and it leaves no plan mark (no failed mark) for that phase; the build stays the failed phase
PASS B (page): the build node is failed with its reason; Retry and Abandon are on
PASS B: Retry (the owner) files attempt 2 of the build
PASS B: attempt 2 of the build runs (its unit is held)
PASS B (page): during the build Close is off and Stop build and Abandon are on
PASS B: Abandon during the build asks to stop first
PASS B: the first Abandon files the owner's stop; the runner stops the unit; the build shows failed (stopped by the owner) at attempt 2
PASS B: the second Abandon ends the step
PASS B (page): the step shows Abandoned and every owner button is off
PASS B: the runner removes the trial root of the abandoned step
PASS Separation: no 9xx fixture id in any step DTO the site served
PASS Separation: no 9xx fixture id in any page text seen
PASS Separation: the step directories hold the pool (9xx ids stay there, root-only)
PASS No page errors
PASS Runner: it ends with no fake failure, no unit active and no trial container left
```

That is 39 of 39. The runner's summary line reported these counts:
- mission CLI calls: step-state 97, step-publish 2, step-request 19, step-freeze 2, step-events 43, step-file 5, step-event 24, step-pin 1;
- 3 unit starts and 1 unit stop;
- 58 ticks, 23 requests served, 2 designs published;
- 0 units active, 0 containers left, 0 failures, and no ceiling hit.

A grep of the run's output for `t9\d\d` finds 0 matches.

Notes on the rehearsal:
- Step A's selection shipped, so ready waits on `controller`, not on owner-close. The check accepts either, as the server allows both.
- The outside-plan request is filed runner side, with the step-file CLI. The site cannot file a phased request, which is correct. The runner then refuses it with the fixed reason.
- selectPhase prints a console line of counts. It goes to rehearse.ts's stdout, which the driver reads but does not echo. That line holds counts only.

## Separation coverage

**Runner side, in separation.test.ts.** The new test "separation (3): a 9xx fixture through step 16's writers":
- What it drives: the real planTick loop, with the real batchStatus, selectPhase and runResult, over an in-memory store. The real `runF2 --step` is the build unit, with spawn, git and signal fakes. The CLI's F1 pin event is emulated with its fixed keys.
- Positive controls: the 9xx ids must be in pool.json, qualified.json, requests.json, build.log, candidates.json, the request texts and the tree's tasks.json. This proves the fixture really went through.
- What must hold no id: every event, the pin body, every reason, the logs, every shown line, and result.md.

**Runner side, the rules test.** It checks that a missions list, an ids list or an extra key is refused in the draft, frozen and pinned forms of the rules.

**The third test's regex.** It now also covers Pin, Pool and Close, step-pin and step-close, and steps/(tick|plan).

**Server side.**
- evolve16-step-cli `step-pin` separation test: the pin refuses a mission list or 9xx id with exit 2 and writes nothing. The F1 pinned event has exactly its fixed keys and no text. This adds to the existing exact-summary DB test of the pin event.
- evolve16-steps PUT: the bad-rules list gains a `missions` list and an id in an extra `note` key, each 400.

**End to end.** The rehearsal checks that no 9xx id appears in any DTO the site served or in any page text, and that the ids stay in the step directories.

## Step 15 left-overs (S16-R10)

### Item 1: the R6 citations now read "ruling R6 of S15"

The files are listed above under "Item 1 rewording files".

Not done:
- **tick.ts lines 1 ("rulings R6, R9") and 12 ("(ruling R6)")**. Editing tick.ts is forbidden for this task, so these two comments still need rewording by whoever may edit tick.ts.
- **evolve/slot/run-checks.sh:22** cites a different, unrelated ruling R6, so I left it alone.

### Item 2: the freeze route text

The text is in shared/contracts/src/metric-guard.ts:197, not in server/ or web/ where the brief's grep looked. That is why the grep found nothing. It is reworded to the F1 request flow.

### Item 3: the race tests

In both race tests of server/test/evolve15-steps.test.ts ('a freeze racing a stamp…' and 'two freezes racing are ordered…'), the 300 ms sleeps are replaced:
- New helper: `blockedOnLock(pid, ceilingMs = 5000)` polls pg_stat_activity every 25 ms until the waiter's backend reports wait_event_type 'Lock'. If that does not happen within 5 s, it throws.
- The waiter's pid is read with `select pg_backend_pid()`.

I ran them 5 times on **axion_e2e27**, with the stack down: 2 passed in each of the 5 runs, 10 of 10. I did not use axion_test, which the constraints forbid me. They are still on the controller's list below.

## Defects in plan.ts or tick.ts

None found. The rehearsal ran the merged Task 8 plan.ts through every path it covers:
- the build running, then done;
- the unit dying, with its container cleanup before the failed mark;
- the outside-plan refusal;
- retry;
- the owner's stop, with the end re-read after the unit is gone;
- abandon;
- the pin's count check.

All of these behaved as the design says. The only open point on tick.ts is the comment wording in item 1.

## Commands and their counts

I re-ran the runner suite, the bench suite and both type checks at HEAD 2ecedb85, after the Task 8 merge.

**Runner and bench**
- Runner suite: in evolve/runner, `node --test --experimental-strip-types *.test.ts steps/*.test.ts`. Result: 1157 tests, 1156 passed, 1 skipped, 0 failed.
- Bench suite: in evolve/bench, `node --test --experimental-strip-types *.test.ts`. Result: 87 of 87.
- evolve/guard/effects.test.ts, run because of the install.sh change: 61 of 61.

**Type checks**
- `npx tsc --noEmit` in server/: exit 0, no output.
- `npx tsc --noEmit` in web/: exit 0, no output.

**Race tests (item 3)**
- In server/, with TEST_DATABASE_URL set to the main .env's DATABASE_URL with the database name replaced by axion_e2e27, I ran `npx vitest run test/evolve15-steps.test.ts -t racing` 5 times.
- Each run: 2 passed, 30 skipped.

**Server test files on axion_e2e27** (the same URL, my extra evidence): `npx vitest run test/evolve16-step-cli.test.ts test/evolve16-steps.test.ts test/evolve15-steps.test.ts test/contracts/coverage.test.ts`. Result: 4 files, 92 of 92.

**End to end**
- How it was run: from web/, with E2E_DATABASE_URL set to the same axion_e2e27 URL, E2E_API_PORT=5872, E2E_WEB_PORT=5873 and DATA_MODE=api, I ran `./scripts/api-e2e.sh api-evolve-step-rehearsal.mjs api-evolve-steps.mjs`. api-e2e.sh needs a server/.env in the worktree. I used a symlink to the main checkout's file, and the exported variables win over it.
- api-evolve-step-rehearsal.mjs: 39 of 39 PASS, ALL PASS, on the final run after the commit.
- api-evolve-steps.mjs: 103 of 103 PASS.
- **One failure in 6 runs of the final script (2ecedb85). The cause is not established.** The failing checks are in the admin section, after Mira is promoted to administrator, and before the line I changed:
  - "the Steps tab shows the list and the plan card" timed out after 15 s;
  - then the click on step 16 timed out after 30 s.

  The page seemed to stay without the list after the role change. The API and vite logs show nothing. The other 5 runs passed, and so did the 2 runs of the a70c8198 version. I did not run the base script often enough to say whether this is pre-existing. It may be a stale role after the promotion, which is for the controller to judge. I did not change it.

Ports 5872 and 5873 are free after every run. No server was left running.

## Server DB tests the controller must run (axion_test)

1. server/test/evolve15-steps.test.ts: the two race tests (`-t racing`), run 5 times each, plus the whole file once.
2. server/test/evolve16-step-cli.test.ts: the new `step-pin` separation test, plus the whole file.
3. server/test/evolve16-steps.test.ts: the PUT bad-rules list, plus the whole file.
4. server/test/contracts/coverage.test.ts: a comment-only change, run once.

## Fix round 1

Commit cf34cd44 (by path, on s16-t10).

### Important

**I1: Retry now recovers (web/scripts/api-evolve-step-rehearsal.mjs)**
- Step B (942, no report phase):
  1. The first unit dies. The build fails at attempt 1 with its fixed reason, and the left container is removed before the failed mark.
  2. The outside-plan request is refused.
  3. `unit ok`, then Retry. Through the DTO: the build is done at attempt 2 and screening A has started (running or done). Attempt 2 was seen running first.
  4. The page shows the build node done with `data-attempt="2"` and "attempt 2", and the screening A node running or done.
  5. The plan then reaches ready by itself.
- The marks are exactly:
  - build 1 start and build 1 failed;
  - build 2 start and build 2 done;
  - batchA, batchB and select start and done once each at attempt 1;
  - no report mark, and ready once.
- The pin is version 2 with A's pool count.
- Close; the trial root is checked to exist first, then gone.
- Step C (943) is new. Its held build runs, and the page shows Close off and Stop build and Abandon on. The trial root exists. The first Abandon asks to stop first, files the stop, and the build fails "stopped by the owner". The second Abandon ends the step, every owner button is off, and the trial root goes.
- Step A is unchanged apart from M1, M2 and M5.

**I2: the root refusal (evolve/runner/steps/rehearse.ts)**
- `rehearsalRefusal` checks the root both as written and as its real path. `realOf` resolves the nearest existing ancestor through every symlink, then appends the rest of the path. A dangling link in the path is refused.
- The real path is checked against the forbidden roots, both as written and as their real paths.
- A root that exists and is not an empty directory is refused with a new fixed text, `REHEARSE_REFUSALS.used`. That covers state.json, secrets/, guard/, repo.git, any other file, and a file instead of a directory. A stat error other than ENOENT is refused too.
- `forbidden` is an optional parameter, for the tests only.
- Two new tests in rehearse.test.ts. Each uses a temp stand-in for the live root and never touches /srv:
  - links (a link, a link to a link, a link to a parent, a dangling link) into the stand-in live or trial root are refused, while a link to a fresh directory, or a path under it, passes;
  - used roots, directly and through a link, are refused, and an empty one passes.

### Folded in

**M1.** The clause now reads "the (fake) build unit's F2 end event is served", with no value check. Two new checks:
- the build's done mark carries the pin's `poolCount` (the runner reads it from the pool file);
- the page's build count matches that number as a whole number (`(^|\D)n(\D|$)`), not `/40/`.

**M2.** Each step checks that its trial root exists before Close or Abandon (A, B and C).

**M3.** Header comments:
- The mjs header says the script sends `file outside-plan` on purpose (step B only, after A), so the runner side files a phased request through step-file. The site cannot file one.
- The rehearse.ts header says F4 and F5, if ever requested, run in process with their own read-only `git` and `tmux ls`, and that this rehearsal requests neither.

**M4 (note only).** The fresh `{...fx}` per tick bypasses the tick's quiet memo, so the memo and the live cadence are not rehearsed. tick.test.ts's quiet-memo tests cover them. This is also written in the rehearse.ts header.

**M5.** rehearse.ts records who filed each request it moved, from the mission CLI's own step-request answer: `runner`, a user (an account id, `u-` and 12 hex), or other. The summary prints counts by class and function only.
- The hands-off checks run at the end, over A, B and C:
  - no event by the controller;
  - no request by "other";
  - the requests moved equal the requests the three steps hold (13 = 13);
  - exactly: runner {F2 3, F3 2, F6 2} and owner {F1 3, F2 1 (the retry), F6 1, stop 1}.
- The first run of this check failed only because I had assumed user ids were UUIDs. I fixed the class (the ids are `u-` plus hex) and made the expected counts exact.

**M6 (server/test/evolve15-steps.test.ts).**
- The second race test sets `second.catch(() => {})` before `blockedOnLock`.
- Both race tests roll back a, then b, in `finally` before release. a holds the lock that b waits on, so a failure cannot leave b hanging. After the commits these rollbacks do nothing.

**M7 (separation (3)).**
- Attempt 1's reserve child fails after build-tasks has written the qualified file, so runF2 exits 1 with not-ok pool and end events. The plan marks the build failed with a fixed reason.
- The test emulates the owner's Retry the way server retryPhase files it (F2 at attempt 2). Attempt 2 builds the pool and the plan reaches ready.
- New asserts:
  - the not-ok end at attempt 1;
  - the failed mark's reason is one of `PLAN_REASONS`;
  - build done at attempt 2.

  The existing no-id sweep over every stored event, reason, log and shown line now also covers the failed mark, the pool and end events of the failed attempt, and the child's failure log line (which names a 9xx id).

**Item 1.** tick.ts line 1 now reads "ruling R6 of S15, rulings R9 and T10 I2" and line 12 "(ruling R6 of S15)". This is a comment-only edit; nothing else in tick.ts changed.

**The flake (web/scripts/api-evolve-steps.mjs, admin section).**
- Before the page opens, a new check waits up to 10 s until `/me` reports role `admin`.
- Every `/me` response status (or `failed`) seen during the navigation is kept.
- If the list does not appear, the check line carries:
  - main's text (compacted, 300 characters);
  - the `/me` statuses of the navigation;
  - a fresh `/me` status and role;
  - a screenshot path in OUT (`evolve-steps-admin-failure.png`).
- The click on step 16 happens only when the list is there, so a failure no longer aborts the rest of the script.
- No app code is changed. See the tally below for what the 6 runs showed.

### Server tests changed in this round (for the controller; not run by me on axion_test)
- server/test/evolve15-steps.test.ts: both race tests (`-t racing`). The change is a rejection handler and rollbacks in finally.

### The 6-run tally (and 6 more)

**First 6 runs** (runs 1 and 2 on cf34cd44; runs 3 to 6 already had 079767f4's diagnostic on disk, which changes no check) (from web/, the e2e env as above; `./scripts/api-e2e.sh api-evolve-steps.mjs` once per run):

| Run | Result |
|---|---|
| 1 | 104 of 104 PASS |
| 2 | **FAIL** |
| 3 | 104 of 104 |
| 4 | 104 of 104 |
| 5 | 104 of 104 |
| 6 | 104 of 104 |

Run 2 did not fail in the admin section. It failed on the owner's page: after the Draft 14 check, `pickStep(16)` re-navigates and waits for `[data-step="16"]`, and that timed out after 15 s, which stopped the script. The admin wait for `/me` passed in all 5 runs that reached it.

This looks like the same kind of failure as the admin one: after a fresh navigation the page sometimes never shows the Steps list. The 6a2 checks from my first commit add two navigations (step 13 and step 14), which gives the fault more chances to appear.

**Diagnostic, commit 079767f4.** `pickStep` keeps every `/me` and Steps-list answer of the owner's page. On a timeout it prints a `DIAG` line with:
- main's text;
- those answers;
- a fresh `/me` status;
- a screenshot path in OUT.

It then fails as before. It does not retry, because a retry would hide an app fault.

**6 more runs, on the final script (079767f4):**

| Run | Result |
|---|---|
| 7 | 104 of 104 |
| 8 | 104 of 104 |
| 9 | 104 of 104 |
| 10 | 104 of 104 |
| 11 | 104 of 104 |
| 12 | 104 of 104 |

**Tally:** 1 failure in 12 runs of the fixed script, and none in the 6 runs of the final one. Its cause is not established: the diagnostic never fired, so it has no line to show. A boot that goes offline after one transient `/me` failure (`apiBoot`, web/src/store/auth.ts:146-147, which sets `offline` and never retries) is still the likeliest cause. If the fault comes back, the next failing run's `DIAG` line will show whether `/me` failed. I changed no app code.

### Commands and counts (fix round 1)

**Rehearsal.** `./scripts/api-e2e.sh api-evolve-step-rehearsal.mjs` on axion_e2e27, ports 5872 and 5873: **54 of 54 PASS, ALL PASS**. Runner summary:
- 83 ticks, 35 requests served, 3 designs published;
- 4 unit starts and 1 unit stop;
- mission CLI calls: step-state 138, step-publish 3, step-request 25, step-freeze 3, step-events 60, step-file 7, step-event 37, step-pin 2;
- 0 units active, 0 containers left, 0 failures.

A grep of the output for `t9\d\d` finds 0. The run before it was 53 PASS and 1 FAIL, the requester-class mistake described under M5.

**Runner suite** (evolve/runner, `node --test --experimental-strip-types *.test.ts steps/*.test.ts`): 1159 tests, 1158 pass, 1 skipped, 0 fail.

**Type checks**
- `npx tsc --noEmit` in server/: exit 0, no output. Same in web/.
- rehearse.ts, rehearse.test.ts and separation.test.ts are also checked under the server tsconfig: 0 errors.

**Steps script:** see the tally above.

**Server tests:** none run by me this round. The controller should run server/test/evolve15-steps.test.ts, the race tests 5 times (`-t racing`), on axion_test.

Ports 5872 and 5873 are free, and no server is left running.
