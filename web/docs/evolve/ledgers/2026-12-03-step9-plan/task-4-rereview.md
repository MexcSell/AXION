# Task 4 re-review, fix round 1 (38fda931..5459f76a, worktree /home/luca/AXION-s9g)

Line numbers refer to /home/luca/AXION-s9g/evolve/golive.sh at 5459f76a.

### Finding Verdicts

- **C1: resume lifted pauses golive did not make**: ADDRESSED.
  - Every resume now goes through `resume_checked` (golive.sh:135-154), used at :208, :241, :248 and :304. It re-reads `axion-evolve status` and leaves the pause alone if the status is unreadable, if the pause is already gone, or if the paused line does not end with `": golive $SHA12)"` (:145). It also leaves it alone unless `^quota pause: no` (:148).
  - The match fits the real CLI:
    - cli.ts:174 joins the args and collapses whitespace (limit 200), so `pause golive <sha12>` gives the reason `golive <sha12>`.
    - cli.ts:529 stores `paused by the owner at <iso>: golive <sha12>`; effects.ts:1199-1200 writes it trimmed, and effects.ts:1190-1193 reads it back trimmed.
    - cli.ts:272 prints `paused: YES (<that>)`, so the line ends with `: golive <sha12>)`.
    - Runner safety pauses, owner pauses, and an unreadable PAUSED (`YES (PAUSED exists but cannot be read …)`) do not match.
  - The header documents the streak reset (:28-32).
  - Tests: the five C1 tests, including the exit-3-after-wait path. The fake now uses the real pause-line shape.
- **I1: unreadable status counted as "not paused"**: ADDRESSED at step 3. golive.sh:171-173 refuses with exit 2 before pausing if the status cannot be read or has no `^paused: ` line. Test: "I1: …". The same defect comes back on the new re-pause path; see N2.
- **I2: no signal handling**: ADDRESSED.
  - Before step 6, a trap (:72-78) prints the final line and exits 130. From :255 the trap only counts signals.
  - install.sh, axion-guard deploy and the re-install run through `run_critical` under `setsid --wait` with output to $LOG (:259-266, :278, :287, :290).
  - Exit codes are captured correctly. `setsid --wait "$@" … || rc=$?` and `return "$rc"` mean `if ! run_critical …` still sees a failing deploy or install. Two reasons:
    - The script's children are not process-group leaders, so setsid (util-linux 2.39.3 on the host) execs in place.
    - `--wait` covers the fork case.
  - `say` and `finish` tolerate EIO. The header and usage say to run it in tmux or screen (:22-26, usage line).
  - Tests: SIGHUP and SIGINT to the process group, and SIGTERM during the wait.
  - Not covered: `systemctl stop` at step 6 and the step-9 systemctl calls run in the foreground. A terminal signal there makes golive report exit 5, which is a safe end state; see minors.
- **I3: outcome wait (controller ruling)**: ADDRESSED.
  - After the idle wait, `outcome_pending` (:120-131) finds the newest `event:"end"` with `outcome:"live"`, then looks for a later `event:"outcome"` with the same `mission`.
  - If none: own pause → `resume_checked`, poll up to GOLIVE_OUTCOME_WAIT_S (default 600, :68), pause again, wait for idle again (:200-232). Overall GOLIVE_WAIT_S used up → exit 4 (:228-231). Not golive's pause → a warning (:203-205).
  - Checked read-only against /srv/axion-evolve/runner-history.jsonl (775 lines):
    - The field names match the real lines. End example: `{"mission":"M-240","event":"end",…,"outcome":"live"}`. Outcome example: `{"event":"outcome","mission":"M-240",…}`.
    - Since M-203 (2026-12-01), every live end has a later same-mission outcome line. The old ones (M-138..M-202) have none, but only the newest counts.
    - Running the exact node snippet on the real file returns `M-241`: it went live at 05:46:37 and its outcome is not yet written, which is correct now. The ordering rule matches outcome-tick.ts (history line first).
  - The wait never reaches the real case, though, because of N1 below.
- **Minors folded in**:
  - **UNFINISHED DEPLOY → exit 4**: implemented (:160-164, :187-190), but it over-matches. This line also prints during every healthy deploy (N1).
  - **Env validation**: ADDRESSED (:88, :96-98; `1e3`, `0`, `-5` and `abc` are refused).
  - **Live `unknown` → exit 3 "cannot read the live commit"**: ADDRESSED (:96-99 `live_commit` accepts only 40 hex).
  - **Fake comment**: ADDRESSED, and the no-op `st.live = st.live` is removed.

### New Breakage in the Fix Diff

- **N1 (Important): `UNFINISHED DEPLOY` is treated as a stale marker, but it prints during every Guard deploy in progress.** (golive.sh:100-106, :160-164, :187-190)
  - Why it prints:
    - deploy.ts:272 saves `deploying: {sha, step}` to state.json at the start of every step after `lock`.
    - guard cli.ts:300 prints `UNFINISHED DEPLOY of … : run axion-guard rollback` whenever `deploying` is set.
    - cli.test.ts:469 shows it printed together with the pending line during a deploy.
    - reboot.ts:10 says it plainly: "A deploy writes `deploying` only under the lock".
  - So `guard_state` returns `unfinished` for practically the whole ~11-minute deploy, which is exactly what step 4 exists to wait through:
    - step 2 refuses with exit 4 if the runner is deploying;
    - `wait_idle` exits 4 on its first busy poll once the runner's change enters build;
    - the I3 re-wait has the same problem.
  - The message also tells the owner to run `axion-guard rollback` on a healthy deploy. The rollback is locked (cli.ts:522-523), so it would be refused as busy rather than do harm.
  - The end state is safe: paused, nothing stopped. But golive cannot wait through a deploy any more, and after the exit 4 its pause keeps the just-live change unmeasured until the owner resumes.
  - The tests miss it because the fake prints UNFINISHED *instead of* the pending/busy state (golive.test.ts fake `axion-guard status`), never alongside it.
  - Fix:
    - Treat UNFINISHED as "busy, keep waiting" while `axion-evolve status` shows `guard: deploying (its lock is held)` (guardBusy, effects.ts:1053-1061: the Guard lock with a live pid).
    - Treat it as stale only when it shows with `guard: idle`, ideally on two polls in a row; only then exit 4. Apply the same rule at step 2.
    - Make the fake print pending + UNFINISHED while `busyKind: 'guard'`, and add a test that golive waits through a deploy.
- **N2 (Important, small): the re-pause after the outcome wait treats an unreadable status as "not paused".** (golive.sh:155, :220-227)
  - `paused_now` returns 2 when `axion-evolve status` fails, and `if paused_now` takes that as "not paused". golive then runs `axion-evolve pause golive …` (:224), which overwrites whatever PAUSED holds (effects.ts:1200).
  - If the owner or the runner had paused meanwhile, that pause is replaced by golive's, `WE_PAUSED` stays 1, and step 9's `resume_checked` then sees golive's reason and resumes. This is I1's defect again on the new path.
  - Fix: on rc 2, do not pause. End with exit 4 ("cannot tell whether the runner is paused"); the runner is running and unpaused, nothing is stopped, and the last line says so.
  - Add a test with `failOnce` on the status call after the outcome appears.
- **Minor**:
  - **Re-run after exit 4 or 130:** golive's own leftover pause is treated as "already paused (not by golive)" at step 3 (:174-176). So a re-run, which the exit-130 text suggests (:76), ends with exit 0 and the runner still paused. That is safe and stated, but the advice could say to resume first.
  - **Exit-130 text after an outcome-wait resume:** after `resume_checked 4` resumed, a signal still prints "lift golive's pause". The host part of the line (`$PAUSE`) is accurate.
  - **`outcome_pending` failures go unwarned:** rc 1 (node missing or the history unreadable, :122, :129) is swallowed by `|| true` at :202 and :214, and read as "nothing pending" with no warning.
  - **Ended quota pause:** `quota pause: ended at … (removed at the next tick)` (cli.ts:273) is not `no`, so golive leaves its own pause and reports "a quota pause is active". That is conservative, but the wording is wrong.
  - **Trap set before `LOG` is assigned:** `trap on_signal_critical` (:256) comes before `LOG=` (:257), and the handler reads `$LOG` under `set -u`. The window is microseconds.
  - **Unprotected systemctl calls:** `systemctl stop` (step 6) and the step-9 systemctl calls are not under setsid. A terminal signal there kills systemctl, and golive reports exit 5. That end state is safe and honest, but the header says "from step 6 on this script survives …".
  - **SIGPIPE (unverified):** it is not ignored. With stdout piped (`| tee`) and the reader gone, a `say` could end the script. The tmux advice makes this unlikely.
  - **Fix report:** it gives test counts (36/36, 291/291) but not the output.

### Implementer's concerns

1. **Decimals in the env numbers:** fine. The regex refuses exponents and signs, awk rejects 0, `sleep` takes decimals, and `printf %d` converts to ms.
2. **A skipped resume still exits 0, with the pause state in the last line:** safe, because it fails closed: the runner is left paused, never resumed wrongly. It is clear for a foreign pause or a pause already lifted. One inconsistency: golive's *own* pause left behind (quota pause active, or status unreadable at step 9) ends with exit 0, while "resume failed", the same end state, ends with exit 5. Acceptable because the last line says what to do; consider exit 5 for "own pause left" for consistency.

### Out-of-Scope Observations

- **For the controller (not verified to the end):** golive waits for the outcome line but ignores its value. If it is `reverted`:
  - The runner files a revert and claims it in the same tick.
  - golive's re-pause stops that revert at its next step, and golive then deploys `<sha>` on top of the change that was measured bad.
  - Whether the pending revert survives depends on `inLiveCode` (outcome-tick.ts), which walks the runner's `deploy` history lines. A golive deploy writes none, so the revert may be dropped as "not in the live code".
- M2 and M3 from the first review are still open (not asked in this round).

### Checks run

- Read cli.ts:165-180, :262-283, :520-533, :700-720 and effects.ts:1190-1204 (how the pause is stored and printed).
- Read guard cli.ts:282-301 and deploy.ts:255-300, and grepped `deploying` in reboot.ts and cli.test.ts (the UNFINISHED line during a deploy: N1).
- Read effects.ts:1053-1061 (guardBusy) and outcome-tick.ts:1-40, :334-350.
- Read the real /srv/axion-evolve/runner-history.jsonl (read-only): event counts, every live end paired with its outcome, and the golive parser run as-is (output `M-241`).
- Read-only `axion-guard status` (`no deploy in progress`, live de4f9607) and `axion-evolve status` (`paused: no`, `quota pause: no`, runner lock held, `guard: idle`).
- `bash -n evolve/golive.sh`: ok. `setsid --version`: util-linux 2.39.3.
- I did not re-run the test suite. golive.sh, install.sh, systemctl, axion-guard deploy and axion-evolve pause/resume were NOT run.

### Verdict

**Fix round:** Findings remain open.
- C1, I1, I2 and I3 are addressed.
- N1 (new, Important): every in-progress Guard deploy is now treated as an UNFINISHED DEPLOY, so golive exits 4 instead of waiting.
- N2 (new, Important): the re-pause overwrites a pause when the status cannot be read.
