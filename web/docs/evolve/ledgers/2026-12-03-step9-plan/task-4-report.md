# Task 4 report: evolve/golive.sh

Worktree /home/luca/AXION-s9g, branch evolve-step9-golive, commit 38fda931 "evolve(9/T4): golive.sh ...".
Files: evolve/golive.sh (new, mode 755), evolve/guard/golive.test.ts (new).

## Built
`evolve/golive.sh <git-dir> <full-sha> <incoming-ref>`, bash, `set -euo pipefail`, header with usage and the step/exit table.
Env: EVOLVE_ROOT, AGENT_REPO (default $EVOLVE_ROOT/repo.git), INSTALL_SH, GOLIVE_POLL_S (10), GOLIVE_WAIT_S (5400; fractions ok).
Steps 1-9 and exits 0/2/3/4/5/6/7 exactly as design §4; each step prints `golive: <n>: <result>`; the last line is
`golive: <meaning> (exit N). Host: runner ...; <pause state>; installed = ...; live = ....`
- Live commit = `commit:` line under `active slot:` (awk; the `previous:` line is never read).
- Idle = `runner lock: free` + `guard: idle` (axion-evolve status) and no line starting `pending (deploy in progress)` (axion-guard status).
- Already paused = `paused: YES`; pause reason `golive <sha12>`; WE_PAUSED decides every resume (steps 5 and 9); exit 7 never resumes.
- Step 5: live moved but still an ancestor -> continues and uses the NEW live as --approve-base and for the exit-7 re-install.
- Statuses are captured into variables before grep/awk (pipefail + early-exit pipes would give false failures).

## Decisions where the spec was silent (please check)
1. A sha that is not 40 hex chars -> exit 2 (the agent-repo ref check compares full shas).
2. Unreadable live commit -> exit 3 (before the wait: nothing changed; after the wait: resume own pause first).
3. `axion-evolve pause` itself failing -> exit 2, nothing stopped.
4. Step 9 failures after a SUCCESSFUL deploy (daemon-reload, start, or resume failing) -> exit 5, with a last line saying installed = live = sha12,
   runner state and pause state. This extends exit 5 beyond "stop failed"; the header says so. No other free exit code fit (7 means rolled back).
5. Exit 7 where the re-install of the old live ALSO fails: still exit 7, runner left stopped and paused (a mixed tree must not run), last line says so.
6. On exit 5 from `stop` the runner state is reported as "unknown" (a failed stop may have killed it).

## Tests (node --test evolve/guard/golive.test.ts): 19 tests, 19 pass, 0 fail (~6 s)
One fake node script invoked as axion-evolve, axion-guard, systemctl, git, id, install.sh (JSON state, call log, failOnce by call prefix;
status outputs copied from the real shapes in the brief).
- exit 0 full sequence in order; asserts the stop happened only after the pause and while idle (busy polls first); one line per step 1..9; last line.
- exit 0 with the owner's pause: no pause call, no resume, still paused.
- exit 2: not root; commit missing in git-dir (+ short sha refused); agent ref other commit and missing; pause call failing.
- exit 3 before the wait (nothing paused); exit 3 after the wait (own pause resumed, nothing stopped); same with owner's pause (not resumed).
- live moved while waiting but still an ancestor: continues, --approve-base is the new live.
- wait covers a deploying guard + the pending line (stop only after both clear).
- exit 4 on timeout (runner lock held) and on a pending deploy alone: still paused, no systemctl call.
- exit 5: stop fails (paused, nothing installed); start fails after a good deploy.
- exit 6: install fails (stopped, paused, no deploy, no start).
- exit 7: deploy fails -> install.sh OLD, daemon-reload, start, left paused, installed = live; and the double-failure variant (never started).
- real git: a test without the fake git, using real repos (cat-file, rev-parse of the ref in a bare agent repo, merge-base --is-ancestor; also a
  non-ancestor orphan commit -> exit 3, and ref mismatch -> exit 2).
Full guard dir: `node --test evolve/guard/*.test.ts` 274 tests, 274 pass, 0 fail.
`bash -n evolve/golive.sh` ok. shellcheck is NOT installed on this host, so not run.

## Concerns
- Decision 4 (exit 5 reused for post-deploy start/resume failures) and decision 1-3 above go beyond the written spec.
- The real `axion-evolve status`/`axion-guard status` were never run (brief forbids); parsing is verified only against the shapes in the brief.
- The wait reads the clock via `date +%s%N` (GNU date; fine on this host).
- Not run for real (no root service access); the first real use is the step 9 go-live.

# Fix round 1 (commit 5459f76a "evolve(9/T4): fix round 1: ...")

Finding -> change (evolve/golive.sh) -> covering test (evolve/guard/golive.test.ts)
- C1 resume lifts foreign pauses -> `resume_checked`: re-reads `axion-evolve status`; resumes only if the `paused:` line ends with
  `: golive <sha12>)` (the CLI stores `paused by the owner at <iso>: <reason>`, cli.ts:529) AND `quota pause: no`; otherwise no resume and the last
  line says why (someone else's pause / quota pause / status unreadable / pause already lifted). Used at steps 4, 5 and 9. Header documents that
  `resume` also resets the rollback streak.
  Tests: "C1: the runner paused itself (rolled back in a row)...", "C1: an owner pause that replaced golive's...", "C1: a quota pause ... not cleared",
  "C1 on the exit-3-after-wait path", "C1: the pause was lifted by someone else". Mutation check: disabling the ownership test fails 3 of them.
- I1 unreadable status = "not paused" -> step 3 refuses with exit 2 unless `axion-evolve status` is readable and has a `paused:` line.
  Test: "I1: an unreadable axion-evolve status at step 3 refuses".
- I2 signals -> trap INT/TERM/HUP from the start; before step 6 it prints a final line and exits 130 (pause stays, how to lift it is in the line);
  from step 6 the trap only counts and reports the signal, install.sh and axion-guard deploy run under `setsid --wait` with output in $GOLIVE_LOG
  (default $EVOLVE_ROOT/golive-<sha12>.log, shown live via tail -f), every echo tolerates a dead terminal. Header and usage say: run inside tmux/screen.
  Tests: "I2: SIGHUP during the install and SIGINT during the deploy (sent to the whole process group)": the fake install/deploy sleep 700 ms, signals go to
  the whole group; golive still exits 0, installed = live = NEW, last line reports 2 signals ignored; "I2: SIGTERM during the wait": exit 130, nothing stopped.
  Mutation check: removing `setsid` makes the first fail.
- I3 outcome check (spec amended) -> after the idle wait: node reads $EVOLVE_ROOT/runner-history.jsonl; newest `end`+`live` line with no later `outcome` line
  of the same mission = pending. Own pause: resume (checked), poll until the line exists (GOLIVE_OUTCOME_WAIT_S, default 600), pause again (not over a pause
  someone else made meanwhile), idle-wait again; overall GOLIVE_WAIT_S exhausted -> exit 4 (paused again). Outcome wait timeout -> warn and go on (the same mission
  is not waited for twice). Not golive's pause -> warning, no resume, continue. Header fixed (golive.sh:3-4 claim).
  Tests: "I3: a live change without an outcome line, golive's own pause" (exact call sequence pause, resume, pause, stop, install, deploy, reload, start, resume;
  an outcome of another mission does not count), "I3: an outcome line already there", "I3: the owner had paused", "I3: the outcome line never comes",
  "I3: the overall GOLIVE_WAIT_S runs out while waiting for the outcome".
- M1 UNFINISHED DEPLOY -> exit 4 at once, at step 2 (nothing changed) and inside the wait (nothing stopped). Idle now also requires the literal `no deploy in progress`.
  Tests: both "M1: ..." tests.
- M5 env validation -> POLL/WAIT/OUTCOME_WAIT must be positive numbers, else exit 2. Test: "M5 ..." (abc, 0, -5, 1e3).
- M6 live `unknown` -> `live_commit` accepts only 40 hex; otherwise "cannot read the live commit", exit 3. Test: "M6 ...".
- M7 fake comment fixed (only `axion-evolve status` counts polls); the no-op `st.live = st.live` removed. The fake's pause line now has the real
  shape `YES (paused by the owner at <iso>: <reason>)`; it models quota pause, UNFINISHED DEPLOY, history and a background outcome writer.
Not done (not asked): M2 (deploy failure causes other than a rollback), M3 (pause call failing after writing PAUSED).

Commands and results
- `bash -n evolve/golive.sh`: ok
- `node --test evolve/guard/golive.test.ts`: tests 36, pass 36, fail 0 (run I2 tests 6 more times: 2/2 each time, stable)
- `node --test evolve/guard/*.test.ts`: tests 291, pass 291, fail 0
Notes: the env numbers accept decimals (positive, non-zero) not only integers, so the tests can poll every 20 ms; "positive integers" in the ask is a subset.
An earlier test run wrote an empty-ish log to /srv/axion-evolve (the real-git test lacked GOLIVE_LOG); I removed that file and the test now sets EVOLVE_ROOT/GOLIVE_LOG.

# Fix round 2 (commit 6de7d916 "evolve(9/T4): fix round 2: ...")

- N1 (UNFINISHED DEPLOY printed by every healthy deploy) -> `guard_state`: the pending line wins over UNFINISHED; new `stale_marker` = marker shown AND
  `axion-evolve status` says `guard: idle`. Step 2 refuses (exit 4, nothing changed) only if stale on two reads a poll apart; `wait_idle` exits 4 only after
  two consecutive stale polls; a running deploy (guard: deploying / pending line) is simply waited through. The fake now prints the pending line AND the
  UNFINISHED DEPLOY line (real order and text) while `busyKind: 'guard'` is busy.
  Tests: "N1: a healthy Guard deploy ... is waited through at step 2 and in the wait" (exit 0, no UNFINISHED message, stop only after it ends),
  "N1: a marker that shows for one read only ... step 2 reads twice" (exit 0), the existing "wait covers a Guard deploy" test (now with both lines), and the two M1 tests
  (stale marker + idle guard: exit 4 at step 2 and in the wait; messages updated). Mutation check (marker not gated on `guard: idle` and UNFINISHED first): 2 tests fail.
- N2 (paused_now rc 2 read as "not paused") -> `pn=0; paused_now || pn=$?`; rc 2: no pause, no resume, exit 4 with "pause state unknown" in the last line.
  Test: "N2: the status is unreadable right after the outcome wait ..." (calls: pause, resume only; exit 4).
- Consistent end codes -> `resume_checked` sets RESUME_RESULT=left when golive's own pause is kept (quota pause active, or status unreadable); step 9 exits 5 for `left`
  and `failed` (a foreign pause or a pause already lifted still exit 0). Header updated.
  Tests: the quota test now expects exit 5; new "exit 5 for golive's own pause left in place when the status is unreadable at step 9".
Commands: `bash -n evolve/golive.sh` ok; `node --test evolve/guard/golive.test.ts` tests 40, pass 40, fail 0 (run twice); `node --test evolve/guard/*.test.ts`
tests 295, pass 295, fail 0. No test writes under /srv (every world sets EVOLVE_ROOT and GOLIVE_LOG to its temp dir; `ls /srv/axion-evolve | grep golive` is empty).

# Fix round 3 (this commit: "evolve(9/T4): fix round 3: ...")

- N1 (a killed deploy prints pending AND UNFINISHED with the Guard lock free) -> `stale_marker` no longer goes through `guard_state`: stale = `^UNFINISHED DEPLOY`
  line (pending line or not) AND `axion-evolve status` shows `guard: idle`. Still two reads a poll apart at step 2 and two consecutive polls in the wait.
  A running deploy (guard: deploying, lock held) is still waited through. The fake models the real Guard: killed = unfinished + pending + guard idle;
  running = unfinished + pending + guard deploying.
  Tests: "M1: a KILLED deploy (pending + UNFINISHED, lock free) at step 2" (exit 4, nothing changed), "M1: the marker alone ... at step 2", "M1: a deploy killed during the wait
  (pending + UNFINISHED, Guard idle)" (exit 4 after two polls, paused, nothing stopped); kept: the two healthy-deploy-waited-through tests and the one-read marker test.
  Mutation check (stale_marker without the `guard: idle` test): 2 tests fail (the healthy-deploy ones).
- I2 SIGTERM race -> PAUSE is set to "pause state unknown (golive was pausing it ...)" BEFORE the pause command (step 3 and the re-pause at step 4), so a trap handled right
  after the command returns reports an accurate last line; on failure it is reset. The test now waits for the `golive: 3: paused` output line (streamed from the child) before
  sending SIGTERM and expects "PAUSED by golive". 10 runs of the I2 tests: 10 x (pass 2, fail 0).
- paused_now: a readable status without a `paused:` line returns 2 (cannot tell) -> exit 4 like an unreadable status. Test: "paused_now: a readable status without a paused: line ...".
- Header: step 4 now says "exit 4 (paused by golive; see the last line)"; step-9 exit 5 message says "golive did not resume (a quota pause is active, or the pause state could not be read)"
  (not "own pause left").
Commands: `bash -n evolve/golive.sh` ok; `node --test evolve/guard/golive.test.ts` tests 42, pass 42, fail 0; `node --test evolve/guard/*.test.ts` tests 297, pass 297, fail 0;
nothing under /srv (`ls /srv/axion-evolve | grep -c golive` = 0).
