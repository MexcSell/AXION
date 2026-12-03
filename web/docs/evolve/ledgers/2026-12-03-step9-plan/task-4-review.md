# Task 4 review: evolve/golive.sh (4b1cd026..38fda931, worktree /home/luca/AXION-s9g, branch evolve-step9-golive)

Line numbers: `evolve/golive.sh` and `evolve/guard/golive.test.ts` are new files, so their line numbers are the same in the
diff and in the worktree. I read both in the worktree with line numbers, in full. I also read code outside the diff, one
focused check per named risk (listed under "Checks run").

### Spec Compliance

- ❌ Issues found:
  - **Resume is not limited to golive's own pause** (design §4 steps 5 and 9; binding constraint "resume only a pause this
    script made"). `resume_if_ours` (golive.sh:80-84, called at :120, :126 and :165) decides only by `WE_PAUSED`, which is
    set once at step 3. During the wait (up to 90 min) the PAUSED file can be overwritten by the runner's own safety pause,
    or by an owner who pauses again, and `axion-evolve resume` then removes it. See Critical C1.
  - **Step 3 fails open** (golive.sh:98-99). If the status cannot be read, the runner counts as "not paused", so golive can
    take over and later resume the owner's pause. See Important I1.
- ✅ Step 1 (golive.sh:49-58): root; `cat-file -e <sha>^{commit}` in `<git-dir>`; the agent repo's `refs/heads/<ref>` must
  equal `<sha>`, else exit 2. The extra rule that `<sha>` be 40 hex characters (:50) is acceptable: the ref compare needs a
  full sha.
- ✅ Step 2 (:88-94): live = the `commit:` line under `active slot:` (awk at :63 stops at the next unindented line, so
  `previous:` is never read). Checked against the real `axion-guard status` output (below). Not an ancestor → exit 3 with
  "merge evolve/main first".
- ✅ Step 3 (:97-104): the reason `golive <sha12>` is passed as two words. The CLI joins them (`cli.ts:174`
  `rest.join(' ')`), so PAUSED reads `paused by the owner at …: golive <sha12>`.
- ✅ Step 4 (:107-115): polls `GOLIVE_POLL_S`, at most `GOLIVE_WAIT_S`; checks `^runner lock: free`, `^guard: idle` and no
  `^pending (deploy in progress)`. On timeout: exit 4, still paused, nothing stopped (test.ts:226-242).
- ✅ Step 5 (:118-129): live is read again. If it moved and is no longer an ancestor: resume (but see C1), then exit 3. If it
  moved and is still an ancestor, the run continues with the new live as `--approve-base` and as the exit-7 re-install
  target (test.ts:210-216). That is the right choice.
- ✅ Step 6 (:132-136): a failed `systemctl stop` → exit 5, still paused, runner reported as "state unknown".
- ✅ Step 7 (:139-144): a failed install → exit 6; the runner stays stopped and paused; the message says to send the output to
  Claude Code.
- ✅ Step 8 (:147-158): `deploy <ref> --approve <sha> --approve-base <live>`, matching the guard CLI (`cli.ts:4`,
  `:142-143`). On failure: `install.sh <git-dir> <live>`, then daemon-reload and start, the pause kept, never resumed, exit
  7. GL-1 holds: the runner is never started with the new install while live is old.
- ✅ Step 9 (:162-168): daemon-reload, start, resume only if `WE_PAUSED`, exit 0, last line
  `installed = <sha12>; live = <sha12>`.
- ✅ Usage, environment defaults (:26-30) and one `golive: <n>: …` line per step plus a final host-state line (:35-39).
- ✅ Tests: one per exit path. The brief's list is all there: 0; 2 (not root, missing commit, ref mismatch, plus pause
  failure); 3 before and after the wait; 4; 5; 6; 7 with the re-install; already paused → not resumed. `bash -n` passes.
  shellcheck is not installed, as the report says.
- ⚠️ Cannot verify from this diff:
  - The design premise behind the wait (S9-R7) does not match the runner's code. See I3; the controller should decide it.
  - Whether the real host's `axion-guard deploy` gives a non-zero exit in any case where live has ended up as the new sha.
    Only `install.sh`'s own refusal keeps exit 7 safe there (M2).

### Strengths

- `set -e` and pipefail handling is right throughout. The script has no pipelines. Every status read is captured into a
  variable before `grep`/`awk` (:62-63, :68-70, :74-77). Every command substitution that may fail is guarded (`|| true` at
  :54, :88, :98, :118; `|| return 1` inside functions). Commands that may fail appear only in `if`/`until`/`||` contexts,
  so no step can end the script silently. I found no `set -e` hole on the normal paths; the one exception is an invalid
  environment value (M5).
- The host-state variables (`RUNNER`, `PAUSE`, `INSTALLED`, `LIVE`) are updated at each side effect, so every exit's last
  line describes the host at that moment, including the double-failure exit 7 (:149-153) and the "stop failed → state
  unknown" exit 5 (:133).
- The exit-7 path runs `daemon-reload` before `start` (:155), which matters because install.sh may rewrite the unit file. It
  never resumes. The test checks that the runner was started while still paused (test.ts:297 `startedPaused`).
- When live moves to a commit that is still an ancestor, the new live is used as `--approve-base` and as the re-install
  target (:122-128). This avoids a stale-base refusal.
- Tests: the fake's `axion-guard status` text is the real format. I diffed it against the live host: same line set and
  indentation. The order check (test.ts:124-135) also asserts the stop happened while idle and after the pause. The test
  at test.ts:312-340 runs against real git repos (including a bare agent repo and an orphan non-ancestor), so the
  rev-parse, cat-file and merge-base arguments are checked for real, not only through the fake.

### Issues

#### Critical (Must Fix)

**C1. golive.sh:80-84, :120, :126, :165-166: the resume removes pauses golive did not make.**
`WE_PAUSED=1` is decided at step 3. Every later resume trusts it without checking who owns PAUSED now. Since
`axion-evolve resume` (cli.ts:708-718) deletes PAUSED whatever it holds, the following can happen:
- **Runner safety pause written during the wait.** Golive waits on exactly the case where a change is in its Guard deploy.
  That change's result path still runs after golive's pause, and it can overwrite PAUSED with `writePaused` (effects.ts:1199-1200, a plain
  overwrite):
  - `pauseOnStreak` after a rollback (loop.ts:745-751, called at :844, :1493, :2029);
  - `pauseUnclear` after an unclear Guard outcome (loop.ts:734-739, called at :1206, :1250, :2030; its text says "Check
    axion-guard status … then: axion-evolve resume").

  Golive then goes idle → stops → installs → deploys → `axion-evolve resume`. The runner's "N rolled back in a row" or
  "unclear Guard outcome" pause is lifted, and nobody ever looked at it.
- **Owner pauses during the 90-minute wait.** `axion-evolve pause …` overwrites PAUSED, and golive resumes it at step 9 (or
  at step 5 on exit 3). That is the owner's pause, resumed.
- **Side effects of every golive resume, even with no overwrite.** `resume` also deletes an active `QUOTA-PAUSE.json`
  (cli.ts:713-714): if the usage limit was hit during the wait, the runner goes straight back to calling Claude. It also
  appends a `resume` event, which sets the rollback streak to 0 (loop.ts:550). So every go-live clears a streak of 1 toward
  "pause after 2 rolled back".

Fix:
1. In `resume_if_ours`, read `axion-evolve status` again.
2. Resume only if the `paused:` line still ends with `: golive <sha12>)` and `quota pause:` is `no`.
3. Otherwise do not resume, set `PAUSE` to say why (for example "paused by someone else during golive; not resumed" or "a
   quota pause is active; not resumed"), and exit with the matching code. The deploy still succeeded, so a 0 with that host
   state is fine, or the overloaded 5.
4. Add tests:
   - the fake writes a different PAUSED reason (or a quota pause) while `busyPolls` counts down → no `axion-evolve resume`
     in the log;
   - the same on the exit-3-after-wait path.

The streak reset cannot be avoided without a CLI change. Mention it in the header so the owner knows.

#### Important (Should Fix)

**I1. golive.sh:98-99: step 3 treats an unreadable status as "not paused".**
`es0=$(axion-evolve status 2>/dev/null || true)`. When the status command exits non-zero (`status` throws if
`readHistory`, `paused`, `quotaPause` or `readChurn` throws; cli.ts:262-283), `es0` is empty and grep says "not paused".
Golive then runs `axion-evolve pause golive …`, which overwrites the owner's PAUSED text (effects.ts:1200), sets
`WE_PAUSED=1`, and at exit 0 (or exit 3 after the wait) resumes. The owner's pause is lost, which breaks the binding
constraint.

Fix: if the status cannot be read, or has no `^paused: ` line, refuse with exit 2 ("cannot tell whether the runner is
paused; nothing changed"). Add a test with `failOnce: ['axion-evolve status']`.

**I2. golive.sh (no trap anywhere); :139, :147, :149: install and deploy run in the foreground of the owner's terminal with
no signal handling.**
- **Deploy killed mid-way.** The Guard deploy takes about 11 minutes on this host (history: deploy 05:03:27 → end
  05:14:38). It runs as a child in the terminal's foreground process group. An SSH drop (SIGHUP) or a Ctrl-C (SIGINT) kills
  `node …/guard/cli.ts` mid-deploy: the guard has no signal handlers (grep of evolve/guard/*.ts: none). That leaves an
  unfinished deploy, which is exactly the failure family this script exists to prevent. The runner deliberately starts the
  Guard detached so a stop cannot kill it halfway (effects.ts:105 spawnGuard `detached: true`; comment at effects.ts:1676).
- **No last line, undefined end state.** An interrupt during the 90-minute wait exits with no last line, leaving the runner
  paused by golive and nobody told. During steps 6-8 it leaves the runner stopped, possibly mid-install, also with no
  report. That conflicts with goal 4 ("a defined end state for every failure").

Fix:
- `trap` INT, TERM and HUP to print the `finish` host-state line with a distinct code;
- run the deploy (and ideally install.sh) under `setsid` with output to a log and `wait` (or `trap '' INT HUP` from step 6
  onward);
- add a usage note: run it inside tmux, screen or `systemd-run --scope`.

**I3 (plan-mandated / design-level, for the controller): the S9-R7 premise is false. Golive's pause stops the outcome check
of a change that has just gone live; golive.sh:3-4 claims the opposite.**
S9-R7 says "a change's outcome check runs in the same tick as its end". In loop.ts that is not so:
- The only `outcomeTick` call is at loop.ts:1707, at the *start* of a tick, after the PAUSED check at :1629-1630 (`if (p
  !== null) return { kind: 'paused' … }`).
- Its comment says so: "a change that went live is measured before new work is claimed" (:1703).

So when a change ends live while golive's pause is in place (the case golive waits on), the next tick returns `paused` before
measuring. Golive then deploys `<sha>` on top, and after the resume the outcome check records "skipped … not live any more".
That is the same pattern as M-239 in today's real history: resume 04:54:50.185 → end 04:54:50.362 → outcome skipped 04:54:53.

This is not an implementer defect: the script does what §4 says. But the header's "the change's outcome is measured"
(:3-4) is untrue, and the step does not achieve S9-R7's stated purpose. Options for the controller:
- wait for the newest `end … live` entry to have its `outcome` line *before* pausing; or
- have the runner run the outcome check while PAUSED; or
- withdraw the S9-R7 claim.

#### Minor (Nice to Have)

- **M1. golive.sh:70, :77: an unfinished deploy is not treated as busy (the parse the brief mandated).**
  - `axion-guard status` prints `UNFINISHED DEPLOY of <sha> at step … run axion-guard rollback` whenever state.json has
    `deploying` (cli.ts:300). `revert` (cli.ts:403, :425) and a deploy killed after the CLI settled `pending` (cli.ts:656)
    leave `deploying` with no `pending`.
  - With a stale marker and no Guard running, `guard: idle` and no pending line both pass. Golive stops the runner, then
    install.sh refuses (`guard_deploying`, install.sh:31), and the run ends with exit 6 saying "the tree may be mixed",
    although nothing was installed.
  - The end state is safe (stopped and paused), but the stop was needless and the report is wrong. The spec's wording ("shows
    no deploy in progress") matches the real line: require `^no deploy in progress$` as well.
- **M2. golive.sh:147-157: every non-zero deploy exit is taken as "the Guard rolled back to live".**
  - Exit 3 (needs approval), 4 (busy: another Guard operation holds the lock) and a failed rollback (deploy.ts:453-459
    throws and keeps `deploying`) all print "rolled back … by itself", which is untrue.
  - In those cases install.sh refuses the re-install (guard busy or unfinished), so the run ends with exit 7, runner
    stopped, and "installed = UNKNOWN (tree may be mixed)", while in fact `<sha>` is fully installed. The state is safe,
    thanks to install.sh's own refusal, but the report is wrong.
  - Re-read live from `axion-guard status` after the failure: if it is not `$LIVE_FULL`, or an UNFINISHED or pending line is
    present, keep the runner stopped and say so; re-install only the live that was actually read.
- **M3. golive.sh:102: a failed pause reports "refused, nothing changed".** `cli.ts:529-531` writes PAUSED *before* the
  history append. If the append throws, the runner is paused but the last line says "not paused by golive; nothing changed".
  Re-read `paused:` after the failure and report it.
- **M4. golive.sh:162-166 (decision 4): exit 5 now means two opposite things,** "stop failed, nothing installed" and
  "deployed, but not started or not resumed". The last line makes clear which one, and no free code fits, so this is
  acceptable. Say so in the usage header's exit table (the header line at :20 already does).
- **M5. golive.sh:29-30, :107, :113: environment values are not validated.**
  - A non-numeric `GOLIVE_POLL_S` makes `sleep` fail under `set -e`: the script ends with no last line and the runner paused.
  - A non-numeric `GOLIVE_WAIT_S` becomes 0 through awk, so the run times out at once.
  - Validate both at the top and exit 2.
- **M6. golive.sh:63, :89-92: a status of `commit:   unknown` (cli.ts:287, when activeSha is null)** gives "live unknown
  is not an ancestor …; merge evolve/main first", which is the wrong advice. Check for a 40-hex value and report "cannot read
  the live commit".
- **M7. Tests (golive.test.ts):**
  - Missing cases: step-3 status failure (I1), PAUSED replaced or quota pause during the wait (C1), an UNFINISHED DEPLOY
    line (M1), failures of `daemon-reload` and `resume` at step 9, unreadable live before and after the wait.
  - The fake's comment at test.ts:35 says the status calls of the guard count as polls too, but only `axion-evolve status`
    calls `tick()` (test.ts:44 vs :53-57).
  - test.ts:60 `st.live = st.live` is a no-op.
  - The fake's `axion-evolve status` lacks the real `limits in force`, `rolled back in a row` and history lines. That is
    harmless for the parser, which anchors on `^`.

#### Implementer's self-made exit choices (as asked)

1. Non-40-hex sha → exit 2: safe, nothing changed, clearly reported. OK.
2. Unreadable live → exit 3; after the wait, golive's own pause is resumed first: safe and clearly reported. OK, subject to
   C1 (the resume must check who owns PAUSED).
3. `axion-evolve pause` fails → exit 2: safe (nothing stopped), but it can misreport the pause state (M3).
4. Step 9 failures → exit 5: safe (installed = live = `<sha>`, runner stopped or started, paused), and the last line is
   accurate. The overloaded code is acceptable (M4).
5. Exit 7 with the re-install also failing → runner left stopped and paused: the right choice (a mixed tree must not run).
   The "may be mixed" wording overstates the risk when install.sh refused at its preflight (M2).
6. (also reported) A failed stop → "state unknown": correct and honest.

### Checks run

- `axion-guard status` (read-only) on the host: `active slot: blue` / `  commit:   324ffa4d…` / `previous:   … (commit
  4b1cd026…)` / `no deploy in progress`. The awk at golive.sh:63 picks the right line. The fake's text (test.ts:54-56)
  matches. Also read `formatStatus` (cli.ts:283-302) for the `pending (deploy in progress):`, `UNFINISHED DEPLOY` and
  `commit:   unknown` variants.
- `axion-evolve status` (read-only): `paused: no`, `quota pause: no`, `runner lock: held by pid 1263716` (a change, M-241,
  is in progress), `guard: idle`. The `^` anchors match. Risk checked: is the runner lock held for the life of the service?
  If it were, the wait would never end. It is not: it is taken per tick (loop.ts:1874-1890), so a paused runner shows
  `free` between ticks.
- Risk "resume removes more than golive's pause": cli.ts:522-533, :708-718; effects.ts:1199-1204; loop.ts:546-556,
  :728-751 and the callers at :844, :1206, :1250, :1493, :2029-2030 → C1.
- Risk "the outcome is measured before the stop" (S9-R7): loop.ts:1603-1707 → I3.
- Risk "install.sh refuses, and golive misreports why": install.sh:1-31 (refuses while the runner runs, a Guard deploy runs
  or one was left unfinished) → M1, M2.
- Risk "a foreground deploy is killed by the terminal": grep for SIGHUP/SIGINT/SIGTERM in evolve/guard → no handlers; the
  runner spawns the guard detached → I2.
- `bash -n evolve/golive.sh`: ok. Mode 755. shellcheck: not installed.
- `node --test evolve/guard/golive.test.ts` (in /home/luca/AXION-s9g): 19 pass, 0 fail, no warnings. Run once, to confirm
  the fake's behaviour I rely on above.
- golive.sh itself was NOT run against the host, nor install.sh, systemctl, axion-guard deploy, or axion-evolve
  pause/resume.

### Assessment

**Task quality:** Needs fixes

**Reasoning:** The script is carefully built: `set -e` and pipefail are handled correctly, every exit has an honest host-state
line, GL-1 holds on the deploy-failure path, and the tests cover every listed exit against real output shapes. But it
resumes whatever pause is present at the end, so it can lift a runner safety pause, a pause the owner made during the wait,
or a quota pause (C1). It can also take over an owner's pause when the status is unreadable (I1), and it runs an 11-minute
Guard deploy in the foreground with no signal handling (I2). Separately, the S9-R7 premise the wait relies on does not hold
in loop.ts (I3, for the controller).
