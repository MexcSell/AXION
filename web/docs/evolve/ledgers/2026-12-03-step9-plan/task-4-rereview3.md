# Task 4 re-review, fix round 3 (6de7d916..999fed03)

### Finding Verdicts

- **N1: a killed Guard deploy shows the pending line and `UNFINISHED DEPLOY` with the lock free, so the stale check never fired**: ADDRESSED.
  - Code: `stale_marker` (golive.sh:118-124) no longer goes through `guard_state`. It greps `^UNFINISHED DEPLOY` in `axion-guard status` directly, then needs `^guard: idle` in `axion-evolve status`. The pending line no longer matters.
  - The two-read rule is unchanged. Step 2 reads twice, a poll apart (:178-181). The wait needs two consecutive stale polls (:208-209).
  - Checked against the real code paths:
    - Guard cli.ts:651-652 writes `pending` under the lock, before the core runs. deploy.ts:272 adds `deploying` at every step.
    - `finish` (cli.ts:654-658) clears both before `locked` releases the lock (cli.ts:473-480).
    - A killed or thrown deploy leaves pending + deploying. The status then prints both lines (cli.ts:296-300).
    - `guard: idle` comes from runner effects.ts:1053-1061 `guardBusy`: the lock file's pid must be alive and from this boot. A killed Guard's pid is dead, so the status says `guard: idle` and `stale_marker` is true.
    - A running deploy holds the lock with a live pid, so the status says `deploying (its lock is held)`. `stale_marker` is false and `idle_now` is false (guard_state = pending), so golive waits it through.
  - Fakes:
    - Killed is `unfinished + guardPending` with nothing busy, so the guard status prints both lines and the runner status says `guard: idle` (golive.test.ts:63-68). `unfinishedAfterWait` now also sets `guardPending` (:40).
    - Running is `busyKind: 'guard'` while busy: both lines, plus `guard: deploying` (:47, :63, :67-68).
    - The real output format matches. A read-only `axion-evolve status` shows `paused:`, `quota pause:`, `runner lock:` and `guard: idle` lines with the same prefixes.
  - Tests:
    - "M1: a KILLED deploy … at step 2" and "M1: a deploy killed during the wait …" cover the killed shape.
    - "N1: a healthy Guard deploy … waited through" covers the running shape.
    - Mutation check: I put round 2's `stale_marker` (through `guard_state`) back on a scratch copy. Both KILLED tests fail; the rest pass. The tests now catch the round-2 defect.
- **I2 race: the SIGTERM test was flaky and the last line could be wrong under the race**: ADDRESSED.
  - Code: `PAUSE="pause state unknown (golive was pausing it …)"` is set before `axion-evolve pause` at step 3 (golive.sh:197-198) and before the re-pause at step 4 (:248). Bash runs the trap only after the foreground command returns, so a signal in the window now reports "pause state unknown", not "not paused by golive". The failure path resets PAUSE (:198).
  - Test: it waits for the `golive: 3: paused` stdout line before sending SIGTERM (golive.test.ts:412). By then PAUSE is "PAUSED by golive", so the expected last line is deterministic.
  - Check: 10 runs of `--test-name-pattern=I2` gave 10 x (pass 2, fail 0), and 3 full-file runs gave 42/42.
- **`paused_now`: a status with no `paused:` line must count as unreadable (rc 2)**: ADDRESSED.
  - Code: golive.sh:172 adds `grep -q '^paused: ' … || return 2`. Its only caller (:239) exits 4 on rc 2 with "pause state unknown".
  - Test: "paused_now: a readable status without a paused: line …" (the fake's `noPausedLineAfterResume` prints a status without that line and then exits). It checks exit 4, the message, and that the only side effects are pause and resume.
- **Header step-4 wording and step-9 exit-5 wording**: ADDRESSED.
  - The header at :19 now says "exit 4 (paused by golive; see the last line)". This fits the N2 exit, where the last line carries the exact pause state.
  - The header at :28-29 and the step-9 message at :331 now say "golive did not resume (a quota pause is active, or the pause state could not be read …)". They no longer claim the pause is golive's own. The tests at golive.test.ts:363 and :502 were updated to match.

### New Breakage in the Fix Diff

None Critical or Important.

- **Minor: a misleading comment (golive.sh:178).** It says "a deploy that is just ending clears its marker a moment after its lock".
  - The real Guard clears `pending` and `deploying` before it releases the lock (cli.ts:654-658, then cli.ts:477).
  - The two reads are still needed for a different reason: `stale_marker` reads two commands that are not atomic. A deploy can finish between the guard read and the runner read.
  - Behaviour is right; only the reason in the comment is wrong.
- **Minor: rc 2 message wording (golive.sh:241-242).** It says "axion-evolve status unreadable" even when the status was readable but had no `paused:` line. The real CLI always prints the line, so this is cosmetic.
- **Minor: the I2 SIGTERM test no longer exercises the race window (golive.test.ts:412).** It now signals only after `golive: 3: paused`, so it never hits the window. No deterministic test of the window exists. The code fix is correct by bash trap semantics.

### Out-of-Scope Observations

None.

### Checks run

- `bash -n evolve/golive.sh`: ok.
- `node --test evolve/guard/golive.test.ts` in /home/luca/AXION-s9g, run 3 times: 42 pass, 0 fail each time.
- I2 tests (`--test-name-pattern=I2`) run 10 times: 2 pass, 0 fail each time.
- Mutation run on a scratch copy (round 2's `stale_marker`): both KILLED-shape M1 tests fail; the N1, healthy-deploy and marker-alone tests pass.
- Read-only `axion-guard status`: "no deploy in progress".
- Read-only `axion-evolve status`: `paused: no`, `quota pause: no`, `runner lock: held by pid 1552179`, `guard: idle`. The formats match the fake.
- Read Guard cli.ts:282-312, 473-480 and 628-671; deploy.ts deploying lifecycle; runner effects.ts:1053-1061 (`guardBusy`); guard effects.ts:68-111 (`acquireLock`).
- Nothing written under /srv (`ls /srv/axion-evolve | grep -c golive` = 0).

### Verdict

**Fix round:** All findings addressed, no new Critical/Important breakage.
