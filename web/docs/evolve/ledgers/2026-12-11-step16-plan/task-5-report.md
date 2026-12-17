# Task 5 report: F2 as a unit, and the trial root (S16-R3, R4; S16-R10 item 13)

**Status:** DONE_WITH_CONCERNS
**Branch / commits:** s16-t5 on base 67653333 (worktree /home/luca/AXION-s16-t5): `9c6ced7f` (the task), `d55bcf8c` (follow-up: torn outputs; `unitActive` rejects)
**Commit message:** `evolve(16): F2 from the frozen rules as its own unit; the runner sets up and clears the trial root (S16-R3, R4)`

## Implemented

### `evolve/runner/steps/unit.ts` (new; Proc injectable throughout)
- `unitName(n, k)` gives `axion-step<n>-f2-<k>`. `trialPrefix(n)` gives `axion-t<n>t` and throws unless n is 1..9999. `installedCli()` gives the runner's own `<tree>/evolve/runner/cli.ts`, for Task 8.
- `startBuildUnit(p, {n, attempt, cli})`:
  - It returns `'failed'` without running anything when n is not 1..9999, the attempt is not 1..3, or `cli` is not an absolute `…/evolve/runner/cli.ts` with no whitespace.
  - The busy check is `systemctl list-units --state=active,activating,deactivating --plain --no-legend 'axion-step*-f2-*'`. Any output line means `'busy'`; a non-zero exit or truncated output means `'failed'`.
  - It then runs exactly this argv:
    `systemd-run --unit axion-step<n>-f2-<k> --collect --property=KillMode=mixed --property=TimeoutStopSec=300 node <cli> step run F2 build --step <n> --attempt <k>`.
  - Exit 0 is `'started'`. Anything else, or a throw, is `'failed'`.
- `unitActive(p, n, k)` runs `systemctl is-active <unit>`. It is true for stdout `active`, `activating`, `deactivating` or `reloading`, and false for `inactive` or `failed`.
  - **It rejects when systemctl throws or prints nothing**, so no answer is never read as "gone" (which would end a healthy build's phase and sweep its prefix).
- `stopBuildUnit(p, n, k)` runs `systemctl stop <unit>` with a 330 s timeout and never throws.
- The docker core now lives here: `Docker`, `dockerOf(p)` (a truncated answer or a throw becomes a failure), `listTrial`, `sweepTrial` and `CleanupResult`. It was moved out of f2-build.ts unchanged, and `cleanupTrial` in f2-build.ts now wraps `sweepTrial`, so step 15's behaviour is the same.
- `trialLeftovers(p, n)` counts the containers plus images with the prefix. `removeTrialLeftovers(p, n)` sweeps, then answers `trialLeftovers`.
  - **Both reject on a failed docker list** (a fixed text), so a failure is never read as 0 left.
- `heartbeatAgeMs(stepDir, now)` is now − the mtime of `<stepDir>/f2.heartbeat`, or null when the file is missing. `HEARTBEAT_FILE` and `HEARTBEAT_MS` (60 000) are exported.

### `evolve/runner/steps/trial.ts` (new)
- `ensureTrialRoot(p, n, liveRepo, base = '/var/lib/axion-trial')`:
  - Creates `<base>/<n>` with mode 700.
  - If `repo.git/info/attributes` exists, returns `'ok'` with no git call.
  - Otherwise it removes any `repo.git.tmp-*` and any unfinished `repo.git` (one without attributes; without this the rename fails with ENOTEMPTY). It then runs `git clone --bare --no-local <liveRepo> <root>/repo.git.tmp-<hex>`, copies the live `info/attributes`, and renames the temp to `repo.git`.
  - On any failure it removes the temp and returns `'failed'`. It never throws.
  - A live repo without `info/attributes` also gives `'failed'` (the copy fails).
- `removeTrialRoot(n, base = TRIAL_BASE)` runs `rm -rf <base>/<n>` and throws on an n that is not 1..9999.

### `evolve/runner/steps/f2-build.ts`: the new form `build --step <n> --attempt <k>`
- **Parsing:** `--step` (1..9999, no leading zero) and `--attempt` (1..3), each once and nothing else; anything else is usage (exit 2). Step 15's form is unchanged.
- **Refusals before anything is written:**
  - Not root: exit 1.
  - Exit 2 when the step is not the frozen step `n`, has no rules, the rules do not parse with `parseStepRules(x, 'frozen')`, are not schema 2 with `pool.source: 'build'`, or are already pinned. "Already pinned" is detected by the `'pinned'` parse and gets its own message.
- **Lock:** `<step dir>/f2.lock` is taken with the same helper step 15 uses (now `takeLock`). If a live run holds it: exit 1 and **no event**, because that run is still going.
- **Right after the lock:** an earlier attempt's `pool.json`, `qualified.json`, `qualified.json.tmp` and `tasks.json` are removed. A torn one of them would make `stepScrubber` throw and drop every event.
- **From the lock on:** SIGTERM and SIGINT handlers go on first, then the heartbeat (`f2.heartbeat`, 0600, an ISO time, every `heartbeatMs`, default 60 s, timer unref'd). Everything else, including the preflight, runs inside try/finally.
- **Preflight:** build-tasks.ts, reserve.ts and the Guard CLI exist in the installed tree; the trial `repo.git/info/attributes` exists; the secrets are non-empty.
- **Candidates** (`deriveCandidates`; git only as `git --git-dir <live repo.git> …`, read-only, fixed error texts, never stderr). Each mission is counted under the first reason that removes it:
  - The went-live file (`runnerPaths().wentLive`, injectable) is read once. A line inside `[missionFrom, missionTo]` counts, the last record of a mission wins, and torn lines are skipped.
  - Missions below build-tasks' `VERSION_FLOOR` are dropped (`belowFloor`), then reverts and injected demos (`excluded`, the same rule as step 15).
  - Missions that fail `merge-base --is-ancestor <commit> <base>` are dropped (`notAncestor`). Exit 1 means no; any other code is a failure.
  - `ls-tree --name-only <base> evolve/bench/` and `show <base>:<path>` read every `tasks*.json` and `reserve*.json`; their `tasks[].missions` are dropped (`committed`). A truncated, unparsable or task-less set is a failure.
  - The base's `tasks-v1.json` and `tasks-v2.json` are taken from the same reads and written to `<step dir>/old-tasks-v1.json` and `old-tasks-v2.json` (0600). They are passed to build-tasks as absolute paths.
  - Sorted by number, the first `maxCandidates` are kept; the rest are `leftOut`.
  - `stop()` is checked before every git call.
- **Build:** the request-text scan, the files (`requests.json`, `went-live.jsonl`, `history.jsonl`, `candidates.json`, `build.log`, all 0600) and the pre-clean are as in step 15. Then build-tasks runs:
  `build-tasks.ts --repo <trial>/repo.git --base <base> --requests … --out <dir>/tasks.json --guard-cli … --from-went-live … --history … --version 3 --old-sets <v1>,<v2> --qualified-out <dir>/qualified.json --qualified-only`
  with `AXION_GUARD_ROOT=<trial root>` and `AXION_GUARD_PREFIX=axion-t<n>t`.
- **After the build:**
  - The outputs are scanned for secrets and emails, as in step 15.
  - **`qualified.json` is rewritten** (tmp file, then rename) to keep only the entries whose missions are all candidates. The number dropped is `notCandidate` in the build event (see concern 1).
  - 0 qualified: reserve.ts is not run, and the end event has `ok: false`.
  - Otherwise `reserve.ts --pool --qualified <q> --base <base> --out <dir>/pool.json` runs. `ok` is true only when `pool.json` re-reads as version 3, all train, with exactly `qualified` tasks. On a failure a `pool` event is written and `pool.json` is removed.
- **Finally** (on every path after the lock, SIGTERM included):
  1. `dropTorn()` removes any of `qualified.json`, `tasks.json` and `pool.json` that does not parse (a stop mid-write), so the step scrubber can still build and the events still go out;
  2. the cleanup of the trial images and containers and its `cleanup` event (phase after);
  3. the `end` event `{stage:'end', ok, qualified, left, cleanupOk, stopped}`;
  4. the heartbeat timer cleared, the signal handlers removed, the lock unlinked.
- **Exit code:** 143 or 130 after a signal; otherwise 0 when `ok` and the cleanup is ok, else 1.
- **Events:** all are actor `runner` and carry `attempt: k`, counts only. The stages are start, scan, build, pool (only on failure), cleanup and end. Step 15's form still writes `controller`.
- **Paths:**
  - The step dir is `<runnerPaths().root>/steps/<n>`, matching Task 4's `stepPool`.
  - The trial root is `/var/lib/axion-trial/<n>`.
  - The live repo is `runnerPaths().repo`.
  - All of these can be injected through `F2Deps` (`proc`, `liveRepo`, `wentLiveFile`, `heartbeatMs`, plus the existing `trialRoot`, `outDir`, `installedRoot`, `spawn`, `docker`, `signals`).
- **Refactor:** the shared `emitter()` (the actor is now a parameter), `takeLock()`, `excludedOf()` and `USAGE` are now used by both forms. The header comment documents the step 16 form.

## Tests and output
- New: `steps/unit.test.ts` (9 tests) and `steps/trial.test.ts` (7, one on real git over temp bare repos only), plus 11 new `--step` tests in `steps/f2-build.test.ts`. Together they cover:
  - the exact unit argv, `busy`, and the `failed` cases;
  - `is-active` states, a reject when there is no answer, and `stop` calling `systemctl stop <name>`;
  - leftovers counted and removed, and a failed list rejecting;
  - the heartbeat age;
  - the temp-then-rename clone, the attributes copied, a failed clone leaving no `repo.git` and no temp, an unfinished `repo.git` replaced, and bad n;
  - candidates from a fake went-live file and git (range, floor, revert, ancestry, excludeCommitted over tasks*/reserve* only, maxCandidates with left-out counted);
  - the exact build-tasks and reserve argvs, old sets from the base, 0600/0700 modes;
  - the actor `runner` and `attempt` on every event, and no id in events or output;
  - the end event on success, on 0 qualified (with an old `pool.json` removed), on a child failure, a git failure, no candidate and missing attributes, on SIGTERM during the build (cleanup, then end, exit 143, handlers removed), on SIGTERM while git is read, on SIGTERM while the child is writing a torn `qualified.json`, and after an earlier attempt left a torn `tasks.json`;
  - the heartbeat rewritten while running;
  - usage exit 2 for not frozen, another step, schema 1, a reserve pool, pinned, and bad flags;
  - a live lock giving exit 1 with no event.
- `cd evolve/runner && node --test --experimental-strip-types steps/f2-build.test.ts steps/unit.test.ts steps/trial.test.ts`: pass 46, fail 0, plus 1 skipped. The skipped test is step 15's non-root `run()` test, which skips because the session runs as root.
- Full runner suite (`node --test --experimental-strip-types *.test.ts steps/*.test.ts`): **tests 1073, pass 1072, fail 0, skipped 1.** The base had 1046 of these; 27 are new.
- Ad-hoc `tsc --noEmit` (server tsconfig extended to the 6 changed files): exit 0. The temp tsconfig was removed.
- `server: npx vitest run test/evolve15-runner-imports.test.ts test/evolve15-runner-copies.test.ts`: 13/13 pass. Nothing new imports a value from shared/.

## TDD evidence
- RED, before any implementation:
  - unit.test.ts and trial.test.ts failed with `ERR_MODULE_NOT_FOUND` (unit.ts and trial.ts missing).
  - f2-build.test.ts: pass 20, fail 9. All 9 new `--step` tests failed; the usage test passed already because the old parser rejected the flags.
- After the refactor of the shared helpers, step 15's 19 tests still passed and the 10 new ones failed. After the implementation: 29/29.
- For the follow-up commit:
  - RED: the torn-JSON SIGTERM test failed (the `end` event was lost because `stepScrubber` threw), and the `unitActive` no-answer test failed (it returned false).
  - GREEN after the fix: 46 pass across the three files.

## Self-review
- **Boundary:**
  - The unit argv comes only from integers checked for range, the fixed words, and a `cli` path that must be an absolute `…/evolve/runner/cli.ts`.
  - The trial root and prefix come from n alone.
  - Git arguments come from the frozen rules' 40-hex base, 40-hex commits from the runner's went-live record, and `ls-tree` paths matching `^evolve/bench/(tasks|reserve)[^/\s]*\.json$`.
  - There is no shell anywhere.
- **Anti-gaming:**
  - Events are counts and booleans only, plus `stage` and `phase` strings, with no ids. The no-id assertions over events, output and errors hold on success and on every failure path; git's stderr is never shown.
  - Build outputs and old-set copies stay in the step dir (0700, files 0600). The step scrubber also reads `old-tasks-v*.json` from there, so their ids join its union.
  - Test names and comments use only synthetic M-9xx and t9xx ids. The one exception is the existing test convention `M-${VERSION_FLOOR-1}` for the floor case.
- **Live safety:** no test runs systemd-run, systemctl or docker, and no test touches /srv, /var/lib/axion-trial or a live DB. The real-git test uses temp repos. PINNED is untouched (Ruling B).

## Concerns
1. **The busy check deviates from the given argv.** It uses `--state=active,activating,deactivating`, not `--state=active`. A unit in its stop window (up to `TimeoutStopSec=300`, the cleanup) is `deactivating` and would not match `active`, so a new attempt could start while the old one is still cleaning the same prefix. The superset only widens `busy`. `unitActive` likewise counts `activating`, `deactivating` and `reloading`.
2. **A backstop: the qualified file is filtered to the candidates.**
   - In `--from-went-live` mode, build-tasks adds its own fixed missions and applies its floor, without knowing about excludeCommitted or the cap.
   - Those fixed missions cannot qualify here: F2 hands over request texts only for its candidates, and build-tasks skips a mission with no request text in its git-only stage, before any judging (build-tasks.ts ~l.603). So they cost no build time.
   - F2 still drops below-floor missions itself (`belowFloor`) and rewrites `qualified.json` to keep only the candidates' tasks (`notCandidate`, expected 0). This is a backstop.
3. **Notes for Task 8:**
   - The heartbeat file stays after a run, so when attempt k starts, the file left by attempt k−1 is stale until k writes its first beat (immediately after the lock). Read `heartbeatAgeMs` only after the unit is active.
   - `stopBuildUnit` blocks for up to ~300 s while the build cleans up (its timeout is 330 s).
   - `trialLeftovers` and `removeTrialLeftovers` reject when docker cannot list; treat that as "not clean".
   - `unitActive` rejects when systemd gives no answer; treat that as "unknown, ask again", never as "gone".
   - The end event also carries `cleanupOk` and `stopped`, and every event carries `attempt`, so you can match the end event to its attempt.
   - When the lock is held by a live run, F2 exits 1 with no event (the unit ends without `end`).
4. **Interface additions beyond the brief:** an optional trailing `base` parameter on `ensureTrialRoot` and `removeTrialRoot` (the injectable trial base); exports `installedCli`, `trialPrefix`, `HEARTBEAT_FILE`, `HEARTBEAT_MS`, `dockerOf`, `listTrial`, `sweepTrial` and `TRIAL_BASE`; and new `F2Deps` fields. f2-build.ts now imports from `unit.ts`, `trial.ts`, `effects.ts` (`realProc`), `config.ts` and `stepcli.ts`.
5. **Cross-check with Task 4 (`bc95cc17`, s16-t4):** I ran Task 4's own `build-tasks.ts parseArgs` and `reserve.ts parsePoolArgs` on F2's exact argvs. Both parse (qualifiedOnly true, version 3, the old sets, qualifiedOut; pool qualified, base, out).
6. **Rebase notes for the merge with Task 3:**
   - My tree's `StepStateAnswer.rules.rules` is typed `StepRules`. I pass it through `unknown` into `parseStepRules`, so Task 3's widening to `AnyStepRules` needs no change here.
   - The test fake returns Task 3's fields (`claimed`, `ended`, `planRequests`, `frozenAt`).
7. **The pin input in the design is ambiguous.** The design names `poolFileSha256` both as "the SHA-256 of pool.json's bytes" (R3, "the build mode") and "of the qualified file's bytes" (R3, "the pool pin"). F2 writes both files; the pin is Task 8's.

## Fix round 1

**Commit:** `d4401d41` on s16-t5. It answers task-5-review.md: I-1, plus m2, m4 and m5 by controller ruling.

### I-1: a stop now reaches the build's grandchildren
- f2-build.ts has a new exported `groupSpawner({spawn, kill, graceMs, pollMs})`; `defaultSpawn` is built from it with a 15 s grace and polling every 250 ms. Both forms use it.
- **Start:** the child starts with `detached: true`, so it gets its own process group. That group holds build-tasks, the trial Guard CLI and their docker clients.
- **On a stop** (`onKill`): SIGTERM goes to the whole group (`kill(-pid, 'SIGTERM')`), and SIGKILL goes to the group `graceMs` later.
- **When the child closes:**
  - The spawn answers only once the group is gone, checked by polling `kill(-pid, 0)` until ESRCH (EPERM counts as alive).
  - If a member is still there, the same SIGTERM-then-SIGKILL sequence runs.
  - The wait is capped at the grace plus 5 s after the close. The final sweep therefore never races a docker client that is still at work.
- **Tests:** a fake spawn and a fake kill model the group.
  - A member that ignores SIGTERM gets SIGTERM, then SIGKILL on the group (never the bare pid), and the spawn answers only after the group is gone.
  - The child starts with `detached: true`.
  - A group that ends on SIGTERM gets no SIGKILL.
  - A normal exit that leaves a member behind has that member stopped.
  - A clean exit sends no signal at all.
- **Ad-hoc real-process check** (sh and sleep only; not committed): a grandchild that ignores TERM was SIGKILLed after a 500 ms grace. The spawn answered after about 800 ms, and the grandchild was gone (`{"code":1,"ms":807,"grandchildAlive":false}`).

### m2: a time budget for the sweep
- **Per call:** `defaultDocker` now times each call at 60 s, then SIGKILL and code 124.
- **unit.ts `withDeadline(docker, deadline, now)`:** the deadline is read at every call, so a stop can move it.
  - Past the deadline, no call is made (code 124).
  - A call still running when the deadline arrives answers 124.
  - An infinite deadline changes nothing.
- **In the `--step` form:**
  - The deadline is the stop time plus `sweepBudgetMs`, default 250 000 ms. It is infinite until a stop arrives.
  - It covers the pre-clean and the final sweep.
  - Past the deadline, the cleanup event is skipped (the time left goes to the end event), and the end event has `cleanupOk: false`.
- **Budget:** 15 s of grace plus a 250 s sweep fits inside `TimeoutStopSec=300`, which leaves about 35 s or more for the end event.
- **Tests:**
  - unit.test.ts: `withDeadline` and `sweepTrial` stop at the deadline, with no call started after it.
  - f2-build.test.ts: after SIGTERM, a docker that hangs on `rm`, with a 60 ms budget, still gives exit 143 and the end event with `cleanupOk: false` and `stopped: true`.

### m4
- `unitActive` now throws on an out-of-range step or attempt, so bad input is never read as "gone". Tested, with no systemctl call.

### m5
- The success test now asserts that `M-${VERSION_FLOOR - 1}` appears in no event, no output and no error.

### Commands and output
- `cd evolve/runner && node --test --experimental-strip-types steps/unit.test.ts steps/f2-build.test.ts`:
  - RED before the change: both files failed to load (missing exports `groupSpawner` and `withDeadline`).
  - GREEN after it, with steps/trial.test.ts added: pass 50, fail 0, plus 1 skipped (the step 15 non-root test, because the session runs as root).
- Full runner suite, `node --test --experimental-strip-types *.test.ts steps/*.test.ts`: **tests 1077, pass 1076, fail 0, skipped 1.**
- Ad-hoc `tsc --noEmit` (the server tsconfig extended to the 6 changed files): exit 0. The temp config was removed.

### Notes
- With `detached: true`, a Ctrl-C in step 15's tmux form no longer reaches the child straight from the terminal. F2's own SIGINT handler now signals the child's group instead, which gives the same result.
- If systemd's final SIGKILL comes anyway, it kills the unit's whole cgroup, detached groups included.
