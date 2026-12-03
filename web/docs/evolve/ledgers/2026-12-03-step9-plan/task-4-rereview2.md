# Task 4 re-review, fix round 2 (5459f76a..6de7d916)

### Finding Verdicts

- **N1: UNFINISHED DEPLOY printed during every healthy deploy made golive exit 4**: NOT ADDRESSED. The healthy-deploy half is fixed. The stale-marker half does not work on real Guard output.
  - **Healthy deploy: fixed.**
    - A running deploy prints both the pending line and the UNFINISHED DEPLOY line.
    - `guard_state` lets the pending line win (golive.sh:100-101), so the deploy reads as busy and is waited through, at step 2 and in `wait_idle`.
    - Test: "N1: a healthy Guard deploy …".
  - **Stale marker: never detected.**
    - The Guard CLI writes `pending: {frontPort, database}` to state.json on every deploy, before the core runs (guard cli.ts:651-652, "so `axion-guard rollback` after a kill knows them").
    - It clears `pending` only in `finish`, after the core returns (cli.ts:654-658, 669-671). The core's `step()` copies it into every `deploying` save (deploy.ts:270-272).
    - So a deploy that was killed or crashed leaves `pending` and `deploying` together, and the status prints `pending (deploy in progress) …` plus `UNFINISHED DEPLOY …`.
    - `guard_state` then returns `pending`, and `stale_marker` (:108-112) can never be true, at step 2 or in the wait.
    - The only shape `stale_marker` catches is UNFINISHED without a pending line. The current CLI does not produce that.
  - **Probe run** on a scratch copy of the head: fake with `unfinished: true, guardPending: true` (the real stale shape, Guard idle), `GOLIVE_WAIT_S=1`.
    - Step 2 says "ok". Step 3 pauses the runner. Step 4 says "timed out after 1s (deploy in progress or its state unreadable)", then exit 4 with the runner PAUSED by golive.
    - With the default GOLIVE_WAIT_S that is 90 minutes paused. The message is wrong, and nothing points the owner at `axion-guard rollback`.
    - Before this fix, the same state was refused at step 2 with nothing changed. So this is a regression, safe but wrong: Important.
  - **The tests miss it** because the fake models the stale marker as UNFINISHED without the pending line (`unfinished: true`, golive.test.ts:66-68). The two M1 tests therefore pass on a state the real Guard does not produce.
    - This is the same "fake differs from the real status" mechanism that let N1 through last round.
  - **Fix:**
    - Make `stale_marker` true when the `^UNFINISHED DEPLOY` line is present and `axion-evolve status` says `guard: idle`, whatever the pending line says. For example, grep the guard status for the marker directly instead of going through `guard_state`.
    - Keep the two-read rule.
    - Make the M1 tests use the real stale shape: `unfinished: true, guardPending: true` with the Guard idle.
- **N2: unreadable status right after the outcome wait was read as "not paused"**: ADDRESSED.
  - Code: `pn=0; paused_now || pn=$?` (golive.sh:228). On rc 2 golive neither pauses nor resumes. It exits 4 (:229-232) with `PAUSE="pause state unknown …"` in the last line, and `set -e` is not tripped.
  - Test: "N2: the status is unreadable right after the outcome wait …" checks exit 4, that the only side effects are pause and resume (no second pause), and that the last line says "pause state unknown".
- **End codes: golive's own pause kept (quota pause, or unreadable status at step 9) and a failed resume both exit 5**: ADDRESSED.
  - Code: `resume_checked` sets `RESUME_RESULT=left` on both "kept" paths (:151, :161). Step 9 exits 5 on `failed` (:322) and on `left` (:323). A foreign pause or one already lifted (`skipped` or `gone`) still exits 0.
  - The step-4 caller (:221) treats `left` like `skipped`, as before. Step 5 still exits 3. The header (:44-45) matches.
  - Tests: the quota test now expects exit 5, and "exit 5 for golive's own pause left in place when the status is unreadable at step 9" is new.

### New Breakage in the Fix Diff

- **Important: stale-marker detection is dead code on real Guard output.** See N1 above. The pending line always comes with a stale marker, and `guard_state` ranks pending first, so a stale marker leads to pause, a 90-minute wait and exit 4 where step 2 used to refuse.
- **Minor: the header's step-4 line is out of date.** It still says "-> exit 4 (still paused)" (:32), but the new N2 exit (:229-232) leaves the runner resumed or in an unknown pause state. The last line is accurate.
- **Minor: the step-9 exit-5 meaning is worded too firmly when the status is unreadable.** It says "golive's own pause was left in place" (:323), but golive cannot know whose pause it is. The host part ("pause state unknown") is accurate.
- **Minor: `paused_now` reads a status with no `paused:` line as "not paused".** (:166, used at :228)
  - A readable status that lacks the `paused:` line returns rc 1, and golive pauses.
  - `resume_checked` and step 3 require the line; `paused_now` could too. The real CLI always prints the line.

### Out-of-Scope Observations

- **I2 race** (golive.test.ts:408-417 and golive.sh:189-190, not in the fix diff).
  - The test sends SIGTERM as soon as the fake logs `axion-evolve pause`, but golive sets `PAUSE="PAUSED by golive"` only after the pause command returns.
  - Seen once in 3 full runs (39/40). Beyond the flaky test, it is a real last-line inaccuracy: a signal in that window prints "not paused by golive" while the pause is in place.
  - Fix: set PAUSE before calling pause (or to "pause state unknown"), and have the test wait for the `golive: 3: paused` line.

### Checks run

- `bash -n evolve/golive.sh`: ok.
- `node --test evolve/guard/golive.test.ts` in /home/luca/AXION-s9g: 40 pass, 0 fail.
- A probe test (real stale shape) on a scratch copy, results above.
- Mutation runs on scratch copies:
  - Removing the `guard: idle` check from `stale_marker`: 40/40 still pass. Consistent with the check never being reached on the real shape.
- `axion-guard status` and `axion-evolve status`, read-only:
  - A bench run holds the Guard lock: `guard: deploying (its lock is held)` with `no deploy in progress`.
  - golive reads that as busy and waits.
- Read guard cli.ts:290-313 and 630-671, and deploy.ts:255-300, to confirm `pending` is written on every deploy.

### Verdict

**Fix round:** Findings remain open: N1 (stale-marker half; Important regression on the real `pending` + `UNFINISHED` shape).
