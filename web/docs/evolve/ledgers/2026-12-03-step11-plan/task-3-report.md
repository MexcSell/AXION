# Task 3 report (S11-R4, S11-R5, S11-R6)

Commit: ab1713bc evolve(11): S11-R4/R5 golive lock, takes over its own earlier pause, logs every line; S11-R6 the test cap scales

## Implemented
- evolve/golive.sh
  - S11-R5: LOG chosen right after the arguments (GOLIVE_LOG, default $ROOT/golive-<sha12>.log, mktemp fallback). `say`/`finish` go through `emit`: terminal + append to LOG. While run_critical tails the log (TAILING=1) the terminal echo is skipped so a line is not shown twice.
  - S11-R4 lock: `exec 9>"$ROOT/golive.lock"; flock -n 9` before step 1; second golive: `golive: 0: refused: another golive is running ...` + exit 2, before any call. An unopenable lock file also exits 2. run_critical closes fd 9 for its children (`9>&-`) so a stray child never holds the lock.
  - Takeover at step 3: paused line matches `: golive [0-9a-f]{12})$` and `quota pause: no` -> `axion-evolve pause golive <sha12>`, WE_PAUSED=1, line "took over the pause of an earlier golive (<12hex>)". Pause command failing -> exit 2, earlier pause untouched. Everything else (other reason, quota pause) unchanged. Existing resume_checked matches the new reason as is (tested); failure paths never resume (exit 7 ends paused, tested).
  - Header comment updated (step 0 lock, takeover, log, GOLIVE_LOG fallback, resume rule).
- evolve/guard/config.ts: `testCapMs(scripts, serverTests)` = clamp(10 min + 60 s*scripts + 120 s*serverTests, 30 min, 120 min).
- evolve/guard/effects-docker.ts: checks run `timeoutMs: scriptsMode ? testCapMs(files.scripts.length, files.serverTests.length) : cfg.checksTimeoutMs`.

## Tests
- evolve/guard/effects.test.ts: new test: testCapMs(68,0)=78 min, (4,0)=(0,1)=30 min, (200,10)=120 min, (60,10)=90 min; the docker `run` call's timeoutMs through `testChecks` is 78 min for 68 scripts, 30 min for 4 scripts or 3+1 server file; a deploy's `checks` keeps cfg.checksTimeoutMs even with 68 scripts.
- evolve/guard/golive.test.ts: 10 new tests: lock held by another process (exit 2, empty call log, refusal in the log; released lock lets the next run go); lock released after a run; takeover (pause + resume, message, exit 0); takeover then a replaced pause not resumed; quota pause active -> left alone; other reasons (11/13 hex, uppercase, trailing text, no hex, runner reason, owner) left alone; exit 7 after takeover ends paused with golive's reason; takeover pause failure; every `golive:` line in the log equal to the terminal lines, in order, no duplicates, install output in log; early refusal logged, default log name with empty GOLIVE_LOG, unwritable log falls back.
- RED: before the implementation 7 new golive tests failed (lock, takeover x4, log x2) and effects.test.ts failed to import `testCapMs`. GREEN: after, golive.test.ts 60/60; whole Guard suite `cd evolve/guard && node --test --experimental-strip-types *.test.ts`: 316 tests, 316 pass, 0 fail.

## Self-review / concerns
- None blocking. Notes: the lock line uses step label `0` (before step 1). A second golive's refusal line is appended to the shared log file only if both use the same sha (default log name); otherwise to its own.
- Other implementers' evolve/runner changes were present in the tree; I committed only my 5 files by path.

## Fix round 1 (commit cfccaae3)
1. Important 1: the `tail -f` started by run_critical now has `9>&-` (the setsid child already had it). New test "run_critical's children ... do not hold the lock": INSTALL_SH is a wrapper that, after the tail started, lists /proc/<pid>/fd of itself and of every `tail -c ... golive.log` process; fd 9 must be absent from both. Verified RED: with `9>&-` removed from the tail the test fails; GREEN with it.
2. Minor 1: takeover regex anchored: `^paused: YES \(paused by the owner at [0-9TZ:.-]+: golive ([0-9a-f]{12})\)$`. Added "left alone" cases: `stop everything, golive 0123456789ab` and `paused by the owner at <ts>: stop for the day: golive 0123456789ab`.
3. Minor 2: `{ echo "$1" >>"$LOG"; } 2>/dev/null || true`. Not pinned by a test: an unwritable log never reaches emit (the start-up check falls back to a mktemp file), so no black-box test can reach that path; I tried one, found it vacuous and removed it.
Command: `cd evolve/guard && node --test --experimental-strip-types *.test.ts` -> tests 317, pass 317, fail 0 (golive.test.ts 61 of them).
