# Task 9 review: F2, the build on a trial Guard (S15-R4)

Reviewed: 02b8b22b..b193b3fd (branch s15-t9, worktree /home/luca/AXION-s15-t9), files `evolve/runner/steps/f2-build.ts`, `evolve/runner/steps/f2-build.test.ts`.
Read against: the task-9 brief, wave3-common, global-constraints, design S15-R4 / S15-R9 / §8 I1, I7, exit check 7, and `evolve/bench/build-tasks.ts` (parseArgs, selectCandidates, buildTasks, main), `evolve/guard/config.ts`, `effects-docker.ts`, `steps/scrub.ts`, `effects.ts` (wentLive, readHistory, secrets).

Test run: `node --test --experimental-strip-types steps/f2-build.test.ts`: 12 tests, 11 pass, 1 skipped (the real `run()` non-root test skips because this host runs as root), 0 fail.
Also ran `steps/command.test.ts` read-only to confirm concern 2: 1 fail (the stub loop at command.test.ts:63), as reported.

## Verdict 1: spec compliance: ❌ (2 deviations, both small to fix)

| Item | Result |
|---|---|
| Stub replaced; `run(fx,args,out,err)` signature kept; only own files touched | ✅ |
| `scanTexts(texts, secrets)` returns `{secretHits, emailHits}` only, never text | ✅ |
| `trialPaths(n)` = `/var/lib/axion-trial/<n>`, `axion-t<n>t`, `/srv/axion-evolve/steps/<n>` | ✅ |
| `cleanupTrial(fx, prefix)` removes only names starting with the prefix; a non-trial prefix throws | ✅ (robustness gaps: I3) |
| Child = `process.execPath build-tasks.ts ...`, argv array, no shell; env carries `AXION_GUARD_ROOT` and `AXION_GUARD_PREFIX` | ✅ |
| Every argv value is a validated value or a path F2 builds (base 40-hex, missions `M-\d{1,6}`, old-sets absolute, controller CLI only); no request text reaches argv | ✅ |
| Uses `stepRequestsText`, `stepEvent` | ✅ |
| Refuses: not root, step not frozen, any scan hit (exit 1, event with counts) | ✅ |
| Never takes `runner.lock` (I7, CLI only, outside ticks) | ✅ |
| Output dir mode 700; events at start, after build (candidates, qualified, hard, skipped by reason), after cleanup | ✅ (hard is always 0 without `--version`: M3) |
| Trial root outside `/srv/axion-evolve` (I1); trial repo required, never created; build-tasks refuses a live root and prefix again | ✅ |
| Outputs only in `<stepsDir>/<n>/`, never committed | ✅ (child-written files are 0644 inside the 0700 dir: M2) |
| No task id, task text, check name or per-task result in out/err/events/test names/commit message; 9xx fixtures | ✅ |
| Design S15-R4: "Candidates come from the CLI arguments" | ❌ partial, only with `--version`: the tasks built stay inside the range, the counts do not (I1) |
| Design S15-R4: "A secret **and email** scan of the request texts **and outputs**" | ❌ outputs are scanned for secrets only (I2) |
| Design S15-R4: outputs include "the reserve transform's output" | ⚠️ F2 does not run the reserve transform. The brief does not ask for it, so I can't tell whether that is the controller's job. |
| Brief tests (scanTexts, trialPaths(15), root refusal, scan hit builds nothing, prefix-only cleanup, env values) | ✅ all present |
| Full runner suite green before commit | ⚠️ `command.test.ts:63` fails on this branch (concern 2, merge-handled) |

## Verdict 2: task quality: Needs fixes

Counts: Critical 0, Important 3, Minor 9.

### Critical
None. Isolation holds: the trial root is fixed and outside `/srv/axion-evolve`, and build-tasks re-checks it. The prefix regex `^axion-t\d{1,4}t$` keeps live `axion-...` names out of the cleanup. Nothing goes through a shell. Event texts and summaries are fixed words and numbers that pass `stepScrubber` and `scrubSummary`. No id reaches out/err.

### Important

**I1. `--version` mode: the `--missions` range bounds the tasks but not the counts. Missions below [task] drop out silently, and the fixed CANDIDATES add to the skip counts.** f2-build.ts:244-251, 150-160.
This settles implementer concern 1. With `--from-went-live`, build-tasks runs `selectCandidates`, which drops every went-live entry below [task] without logging it (build-tasks.ts:432) and always adds `CANDIDATES` (17 fixed missions [task]..[task], build-tasks.ts:442).
Tasks cannot come from outside the range. `requests.json` holds only `have`, and `buildTasks` skips a mission with no request text (build-tasks.ts:602) before preparing, stacking or judging it.
So this is a counting and reporting violation, not an isolation one:
- `skipped` and `skipNoRequest` grow by up to 17;
- an asked-for mission below [task] appears in the start event's `candidates` but is neither a task nor a skip;
- the build event's `candidates` (`have.length`) is not what build-tasks considered.
"The build's counts" is a measured item of exit check 7/8, so the counts matter.
Smallest correct fix, all in F2 and no build-tasks change:
1. In `runF2`, when `p.version !== undefined` and any mission in `p.missions` is below 161, refuse with usage exit 2 and a fixed text ("with --version the missions start at [task]").
2. In `countsOf`, bucket only the `skipped` entries whose `mission` is in `have` (pass `have` in). Optionally report the rest as one number, `skipOutsideCandidates`.
3. Add a test: a v3 fake child whose `tasks.json` skipped list includes a non-candidate 9xx mission. Assert that it is not counted, and that `--version 3 --missions [task]..M-x` exits 2.

Refusing `--version` entirely would also bind the range. It would drop a flag the brief lists, so I prefer the filter. The comment at f2-build.ts:9-11 should then say that the range binds through requests.json plus the floor check.

**I2. Outputs are not scanned for emails, but the design requires it.** f2-build.ts:266-268. Design S15-R4 line 181 reads: "A secret and email scan of the request texts and outputs runs before anything else reads them. A hit stops the build with a count and no text". The code ignores `outScan.emailHits`.
The implementer says revert patches may hold addresses. In this repo, no test file under server/src has an email-shaped string, and only 3 source files under server/src and web/src do, so a design-conformant scan would rarely stop a build.
The real false-positive risk is the regex itself. `EMAIL` (f2-build.ts:29) matches version pins: `react@18.2.0` and `vite@5.1` both test true, and that already applies to request texts.
Fix:
- require an alphabetic TLD (`/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/`);
- then treat `outScan.emailHits > 0` like a secret hit (count-only event `outputEmailHits`, exit 1);
- add a test for both: a version pin is not a hit, and an email in `tasks.json` stops the build.
If the controller wants the current behaviour, amend S15-R4 and record the decision. Don't leave a silent deviation.

**I3. A cleanup failure leaves no trace in the exit code or the events, so exit check 7 ("no trial image left") has no evidence.** f2-build.ts:83-96, 278-281.
- A failed `docker ps`/`images` list returns 0 removals.
- A failed `rm`/`rmi` is not counted.
- An exception is reduced to an err line, while `ok` can still return 0 with a cleanup event of `images: 0, containers: 0`. That looks the same as "nothing to remove".
- Containers are removed with `rm -f` without `-v`. The Guard's own sweep uses `-v` (effects-docker.ts:793), and its `-pg` containers leave anonymous volumes.
- Names containing `<none>` are skipped.
- A Ctrl-C in tmux kills the parent with the child, so the `finally` never runs. A later F2 run cleans the leftovers only at its end.
Fix:
- after removal, list again and report `containersLeft` / `imagesLeft` (and `cleanupOk: boolean`) in the cleanup event, and return 1 when anything with the prefix is left or the list failed;
- use `rm -f -v`;
- call `cleanupTrial` once before the spawn as well, to pre-clean a killed earlier run;
- optionally trap SIGINT/SIGTERM to run the cleanup;
- for `<prefix>-repo:<none>` entries, list `{{.Repository}} {{.ID}}` and `rmi` by ID when the repository starts with the prefix;
- extend the cleanup test with a failing `docker` and a leftover after removal.

### Minor

- **M1. The step scrubber's union misses candidate ids after a failed build.** f2-build.ts:239, 247-248. Before the child writes `tasks.json`, the candidates' mission ids exist only as `requests.json` keys (read by `leniently` as an empty set) and in the two `.jsonl` files, which the union does not read.
  F2's own events carry no ids, so nothing leaks now. A later step text, though, could name a candidate of a failed build unscrubbed.
  Fix: before the spawn, write `<out>/candidates.json` in the lenient shape `{"tasks":[],"skipped":[{"mission":"M-n"},...]}` (0600). Otherwise F2 writes nothing that the union misses: `tasks.json` (tasks and skipped) and `qualified.json` are `.json` in the step dir; `build.log` is never emitted. The `qualifying` key is Task 3's fix.
- **M2. `tasks.json` and `qualified.json` are written by the child with the default mode** (0644 under umask 022, build-tasks.ts:964-966). They are private only because the dir is 0700. Fix: in the `finally`, `chmodSync(..., 0o600)` every existing output (tasks.json, qualified.json), and assert it in the build test (f2-build.test.ts:158).
- **M3. `hard` is always 0 without `--version`.** build-tasks prints `hard` only when history is given (build-tasks.ts:970-971). The test fixture's fake stdout `{"hard":2}` (f2-build.test.ts:40) is a line the real child never prints in `--missions` mode. Fix: omit `hard` from the build summary when `p.version === undefined` (or set it to -1), and make the fixture realistic for that mode.
- **M4. Without `--version`, candidates without request text drop out silently.** f2-build.ts:229, 243. Such candidates never reach build-tasks, so they are not counted as skipped. The build event's `candidates` then differs from the start event's, with no reason given. Fix: add `noText: candidates.length - have.length` to the start or build summary.
- **M5. The injected filter is narrower than build-tasks'.** f2-build.ts:220. `historyFacts` also treats `injected` as a non-empty string (build-tasks.ts:413); F2 accepts only `true`. Today's runner writes only `injected: true` (loop.ts:108), so the risk is legacy lines. Fix: use `h.injected === true || (typeof h.injected === 'string' && h.injected !== '')`.
  On concern 4: `readHistory` reads the whole history file (effects.ts:1367-1378), so the history-based revert and injected exclusion is complete. The missing went-live commit-subject check (`Revert...`/`injected`) matters only in `--missions` mode. It is acceptable because runner-filed reverts carry `origin: 'revert'`/`revertOf`. If the controller wants parity, add a fixed-argv `git --git-dir <trial>/repo.git log -1 --format=%s <40-hex> --` per candidate.
- **M6. The child inherits the whole `process.env`.** f2-build.ts:259. That includes any `AXION_GUARD_*` override in the controller's shell (e.g. `AXION_GUARD_LIVE_ENV`, `AXION_GUARD_LIVE_NETWORK`), and the trial Guard would use it. Its `test` path does not touch `liveEnvFile`/`liveNetwork` (only deploy, migrate and measure do), so this is defence in depth. Fix: drop every inherited `AXION_GUARD_*` key except the two F2 sets.
- **M7. No guard against two concurrent F2 runs on one step.** The second run's outputs would overwrite the first's, and its cleanup would `rm -f` the first's containers. Fix: create `<out>/f2.lock` with `wx` (O_EXCL), remove it in the `finally`, and refuse with exit 1 if it exists. This is not `runner.lock`, so I7 holds.
- **M8. Usage text and comment omit `--version 2`.** f2-build.ts:1, 174. The parser accepts `--version 2`, and with it build-tasks' default `--max 20` "left out" selection applies; the build event then reports `qualified = tasks`. Fix: list `--version 2|3` in the usage line and say in the comment that v2 caps at 20.
- **M9. Concern 2: `steps/command.test.ts:63` now fails on this branch.** It is merge-handled, so this is a note, not a code finding. At the merge, loop only over the still-stubbed functions and add one F2 dispatch assertion (`run F2 x` → 2 with F2's usage line).

### Notes (no action)
- **Output secret scan breadth.** F2 matches markers without regard to case and adds token shapes, while build-tasks' own skip (build-tasks.ts:702) is case-sensitive. Product code mentions `CLAUDE_CODE_OAUTH` (cloud/claude-cli.ts and others). build-tasks skips such a task before it reaches `tasks.json`, and no token shapes appear in server/src, web/src or shared. The fail-safe stop is unlikely to fire on legitimate content.
- **Event failure handling.** When the scrubber cannot be built, `emit` drops the event and goes on (f2-build.ts:203). That fails closed for the text, but a run can then finish without its events. An err line is printed, which is acceptable.
