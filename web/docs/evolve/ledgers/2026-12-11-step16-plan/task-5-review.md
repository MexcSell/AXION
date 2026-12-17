# Task 5 review: F2 as a unit, and the trial root (67653333..d55bcf8c)

Line numbers are source lines at d55bcf8c in /home/luca/AXION-s16-t5.

### Spec Compliance

The brief's file list, file by file:

- **`evolve/runner/steps/unit.ts`** (create): ✅
  - `unitName` gives `axion-step<n>-f2-<k>` (unit.ts:27).
  - `startBuildUnit` returns started, busy or failed.
    - The busy check is `systemctl list-units --state=active,activating,deactivating --plain --no-legend 'axion-step*-f2-*'` (unit.ts:49). The wider state list is accepted by the ruling, and the check is implemented correctly: a non-zero exit or truncated output gives failed, and any output line gives busy.
    - The systemd-run argv is exactly the brief's (unit.ts:52-53).
  - `unitActive`, `stopBuildUnit` (`systemctl stop <name>`), `trialLeftovers`, `removeTrialLeftovers` and `heartbeatAgeMs` all match the interface.
  - `<installed runner>` comes from `import.meta.url` (`installedCli`, unit.ts:36). `startBuildUnit` also checks `cli`: absolute, `…/evolve/runner/cli.ts`, no whitespace.
  - Focused check, that `node <cli>` actually runs inside the unit:
    - The live wrapper `evolve/bin/axion-evolve` is the same `exec node /srv/axion-evolve/guard/evolve/runner/cli.ts`, with no flags.
    - The host's node is `/usr/local/bin/node` v24, which is on the runner service's PATH; systemd is 255.
    - The `step` command installs no CLI signal handler that would pre-empt F2's (cli.ts:563 lists run, once, approve, bench and so on, not `step`).
- **`evolve/runner/steps/trial.ts`** (create): ✅
  - `ensureTrialRoot` makes `<base>/<n>` with mode 700. It clones `--bare --no-local` to `repo.git.tmp-<hex>`, copies `info/attributes`, then renames to `repo.git`.
  - On a failure it removes the temp and returns `'failed'`; it never throws.
  - `removeTrialRoot` removes `<base>/<n>` and guards n.
  - Every path comes from n (1..9999) alone.
- **`unit.test.ts`, `trial.test.ts`** (create): ✅
  - They cover the exact argv, busy, stop, leftovers counted and removed, temp-then-rename, a failed clone leaving no `repo.git`, and the attributes copied.
  - One real-git test runs on temp repos only.
  - proc, systemd-run, systemctl and docker are all faked.
- **`evolve/runner/steps/f2-build.ts`** (modify): ✅
  - The `--step <n> --attempt <k>` form reads everything else from the frozen rules: `parseStepRules(raw,'frozen')` (f2-build.ts:507), schema 2, `pool.source==='build'`, not pinned.
  - Candidates: went-live missions in `[missionFrom, missionTo]` that are ancestors of `build.base`, minus reverts and demos. The base's committed `tasks*.json` / `reserve*.json` are read with `git --git-dir <live> ls-tree` / `show` and their missions dropped. The lowest `maxCandidates` are kept.
  - Then `build-tasks.ts --version 3 --qualified-only --old-sets <base's v1>,<v2>`, then `reserve.ts --pool` writes pool.json.
  - Heartbeat every 60 s (f2-build.ts:549); actor `runner`.
  - The last event is `{stage:'end', ok, qualified, left}` (f2-build.ts:666) on every path after the lock, SIGTERM included. 0 qualified gives `ok:false`.
  - Step 15's form is unchanged: actor `controller`, the same cleanup through `sweepTrial`.
- **`f2-build.test.ts`** (modify): ✅
  - It covers derivation with excludeCommitted and maxCandidates, and the exact build-tasks and reserve argvs.
  - It covers the end event on success, on 0 qualified and on SIGTERM (during git, during the child, and with a torn file).
  - It also covers actor `runner` and the usage refusals.
- **Event acceptance** (focused check: `checkStepSummary` / `STEP_ACTOR_NAMES` in `evolve/runner/stepcli.ts`): ✅ on the runner side.
  - `'runner'` is in `STEP_ACTOR_NAMES` (stepcli.ts:66).
  - The step-16 summaries have at most 10 keys (the bound is 40). Their only strings are `stage` and `phase`, both in `STEP_SUMMARY_STRING_KEYS`. Everything else is a number or a boolean, so `checkStepSummary` accepts them.
- **Boundary:** ✅ No free text reaches a shell, a git ref or a path.
  - n and k are range-checked integers.
  - `build.base` is validated as 40-hex by `parseStepRules` (stepcli.ts:265; focused check). This matters because `git show` has `--output`.
  - The went-live commits are 40-hex.
  - The `show` paths come from `ls-tree` output filtered by `^evolve/bench/(tasks|reserve)[^/\s]*\.json$`.
  - No shell is used.
- **Import cycle** (focused check): ✅ This diff adds no import from `evolve/runner/**` into `evolve/bench/**`, nor the reverse.
  - f2-build.ts's `VERSION_FLOOR` import from `bench/build-tasks.ts` is a pre-existing context line.
  - The new edges (`config`, `effects`, `stepcli`, `unit`, `trial`) do not lead back to f2-build.ts. Only `steps/command.ts` imports it, and `steps/tick.ts` (reached through `selfimprove`) imports f3, f4 and f5 only.
  - `evolve/bench/` is untouched.
- **Anti-gaming:** ✅, with one Minor below.
  - Events carry counts and booleans only, and error texts are fixed.
  - Git stderr is never shown, and the no-id assertions cover events, output and errors.
- **Extra** (beyond the brief; all judged acceptable, none harmful):
  - An optional trailing `base` parameter on `ensureTrialRoot` / `removeTrialRoot`, so tests can inject the base.
  - Extra exports (`installedCli`, `trialPrefix`, `HEARTBEAT_*`, `dockerOf`, `listTrial`, `sweepTrial`, `TRIAL_BASE`).
  - Extra end-event fields `cleanupOk` and `stopped`, and `attempt` on every event.
  - The `belowFloor` drop (build-tasks drops those missions anyway).
  - The `qualified.json` rewrite to the candidates' tasks (`notCandidate`). This is a backstop against build-tasks' `--from-went-live` fixed missions.
- **Missing / Misunderstood:** none.

⚠️ Cannot verify from the diff (cross-task):
- **"The last event is always end" holds only after the lock.** These exits write no event at all:
  - usage, exit 2 (not frozen, wrong step, bad rules, pinned, bad flags);
  - not root, or the step state unreadable, exit 1;
  - a live `f2.lock` holder, exit 1.

  Task 8 must treat "the unit ended without an `end` event" as a failed attempt.
- The 2-build-starts-per-UTC-day limit is not in Task 5's brief; it is Task 8's.
- Task 8 also owns:
  - the runner-side "refuse on leftovers";
  - the 15-min stale threshold (no STALE constant is exported here);
  - the calls to `ensureTrialRoot`, `removeTrialRoot` and `startBuildUnit`.
- The server side accepting `actor: 'runner'` on F2 events (only the runner's `checkStepSummary` / actor list was checked).
- `reserve.ts --pool` and build-tasks `--qualified-only` are Task 4's. The implementer reports cross-checking the argvs with Task 4's parsers; I did not verify that.
- `stepState()` fields (`frozenAt`, `ended`, `planRequests`) are Task 3's (intended, per the ruling).
- The pin (`poolFileSha256` = SHA-256 of pool.json's bytes) is Task 8's (per the ruling).

### Strengths

- **The end event is written in a `finally` covering every path after the lock.** That includes a stop in git or in the child, a torn output, a failed preflight and a thrown body.
  - `dropTorn()` (f2-build.ts:531) runs first, so a torn child output no longer kills the step scrubber and every event with it. This came in the follow-up commit, test-driven.
  - The signal handlers go in before anything long-running (f2-build.ts:545) and are removed in the finally.
- **Safe no-answer semantics.**
  - `unitActive` rejects on no answer, and `trialLeftovers` / `removeTrialLeftovers` reject on a failed docker list, so a failure is never read as "gone" or "clean".
  - `dockerOf` treats truncated output as a failure.
- **`deriveCandidates` counts each removal once, in fixed buckets.**
  - Git runs only as `--git-dir <live repo.git>`, with read-only commands.
  - Exit codes are told apart: `merge-base` exit 1 means "no", and any other code is a failure. This matches `realProc`, which resolves with the exit code rather than throwing (checked).
- **The docker core moved into unit.ts unchanged.** Step 15's cleanup and the runner's leftover check now share one implementation.
- **The tests exercise real behaviour:** temp dirs, real file modes, and a real-git clone test, not mocks of the code under test.

### Issues

**Important**

1. **A stop does not reach the build's grandchildren, so the after-cleanup races with a live Guard CLI.**
   - Where: f2-build.ts:607 → `defaultSpawn` f2-build.ts:102; the unit.ts:5 comment.
   - What happens:
     - KillMode=mixed sends SIGTERM to F2's main process only.
     - `onSignal` calls `killChild`, and `defaultSpawn` does `c.kill('SIGTERM')` on the direct child (build-tasks.ts) only.
     - build-tasks has no SIGTERM handler (grep: no `SIGTERM`, `process.on('SIG` or `detached` in `bench/build-tasks.ts`). It spawns the Guard CLI `test` as a plain, non-detached child (`bench/build-tasks.ts:809`), and that child in turn drives docker.
     - So build-tasks dies at once, while the Guard CLI and its docker clients keep running.
     - The child's promise resolves on build-tasks' exit. The `finally` then sweeps `axion-t<n>t*` (f2-build.ts:660) while those processes may still be creating images and containers.
     - They are SIGKILLed only after F2 exits, by KillMode=mixed's final kill. A container or image the daemon was already making can land after the sweep.
   - Why it matters:
     - The end event's `left: 0` / `cleanupOk: true` can be wrong on exactly the stop path this task was asked to get right.
     - The unit.ts header promises "its handler stops the child, cleans up". That is true for the direct child only.
   - Why it is new here, and only partly the implementer's:
     - Under step 15 an interactive Ctrl-C signalled the whole foreground process group, so every process got it.
     - Under the unit, KillMode=mixed signals only the main process, so the gap is newly exposed by this task's unit mode.
     - The brief prescribed "the existing cleanup", so this is partly a design gap.
   - Fix:
     - In the step-16 path, spawn the child with `detached: true`.
     - On a stop, signal its process group: `process.kill(-pid, 'SIGTERM')`, then SIGKILL to the group after the grace period.
     - Wait for the group to empty, or at least for the child to close, before the after-sweep.
     - Add a fake-spawn test that asserts the group kill.
   - Mitigation: Task 8's after-unit `trialLeftovers` / `removeTrialLeftovers` would catch what is left. So this is recoverable, which is why it is not rated Critical.

**Minor**

2. **The final cleanup has no time budget against TimeoutStopSec=300.**
   - Where: f2-build.ts:650 and 660; `defaultDocker` at f2-build.ts:87.
   - The sweep uses `defaultDocker`, which has no timeout, and it removes items one `docker rm` / `rmi` call at a time.
   - A hung daemon, or many trial images, can take more than 300 s after SIGTERM. systemd then SIGKILLs F2, and the end event is lost.
   - Fix: run the finally's sweep with a per-call timeout (`dockerOf(proc)` has 120 s) and an overall deadline under about 250 s. Write the end event with `cleanupOk:false` when the deadline passes.
3. **`left` reads 0 when the docker list failed.**
   - Where: f2-build.ts:661, through `sweepTrial`'s `after()`, which returns 0 on a failed list (unit.ts:124).
   - The end event then says `left: 0` with `cleanupOk: false`. A reader of the brief's `{ok, qualified, left}` alone would take that as clean.
   - Fix: document that Task 8 must read `cleanupOk`, or emit `left: -1` when a list failed.
4. **`unitActive` returns `false` for out-of-range inputs** (unit.ts:63). That contradicts its own rule that no answer is never read as "gone". Throw there as well.
5. **A non-9xx mission id in a fixture** (f2-build.test.ts:397, `M-${VERSION_FLOOR - 1}`).
   - It follows the existing step 15 convention, but the global constraint asks for 9xx ids.
   - The no-id regex (`M-9\d\d`) would not catch this id leaking.
   - Fix: add an explicit assertion that this id is absent from events and output.
6. **The left-out count is in the `start` event, not the `build` event** (f2-build.ts:567). The brief says "the build event counts the rest". This is harmless if "build event" means F2's events, but Task 8 or the page must read `start.leftOut`.
7. **The committed-set parse is strict even for unrelated files** (f2-build.ts:460-472).
   - Any `tasks*.json` / `reserve*.json` at the base without a `tasks[].missions` string array fails the whole build.
   - All 7 such files in today's tree are well-formed (I checked counts only), and the parser forces `excludeCommitted` to true. So this is a latent fragility only.

### Assessment

**Spec compliance:** ✅

**Task quality:** Needs fixes

**Reasoning:** Every brief item is implemented and tested: the exact unit argv, busy, stop, leftovers, the temp-then-rename trial root, candidates from the frozen rules only, the end event on every path after the lock, and actor `runner`. No free text reaches a shell, ref or path, and no runner↔bench import is added. One Important gap remains on the stop path that unit mode newly exposes: SIGTERM reaches build-tasks but not its Guard CLI and docker grandchildren, so the after-cleanup and the end event's `left` can be wrong. Fix it by killing the child's process group before the sweep.
