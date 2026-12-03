# Evolution step 10 (make the 20 cycles count): report

Date: 2026-12-03. Written for the owner.

- **Design:** `2026-12-03-step10-design.md` (rulings S10-R1..R8). **Plan:** `2026-12-03-step10-plan.md`. **Branch:** `evolve-step10`.
- **Live since 2026-12-03 14:45:48Z:** commit `40a76223`, switched by `evolve/golive.sh` in one command you ran (the second
  attempt; the first was rejected at the Guard's checks by a test bug, see D1).
- **Evidence:** `step10-evidence/exit-check.md`.
- **Ledger:** `ledgers/2026-12-03-step10-plan/progress.md` (every ruling, parked finding and review).

## Result

**Step 10 is done.** You asked to make the 20 cycles a day count. On live now, a child that clearly beats the weakest young
pool member replaces it, and a child within half a task of the active gets its second run. In the first hour on step 10:

- The first cycle (15:06–15:46Z) did both new things it could: child v13 solved 6 of 14, **replaced member v4** (5 of 14) in the
  pool, the first turnover since the pool filled, and its refusal states the new bar ("+0.5 needed to continue").
- The first real change on step 10 (M-250) went live and was kept before it.
- In the next cycle (16:08–17:08Z) child v14 solved 8 of 14 on its first run (+0.67 over the active): refused under step 9, it
  now **got its repeat run**, then was refused at the unchanged +1 bar after run 2 (mean 7.5); it replaced v2 in the pool (one
  task fitter). A third cycle (17:52Z) turned the pool over once more (v15 for v13). Added after the close at 17:55Z.
- That cycle ran even though today already had two stopped bench runs (one for a real change, one for the go-live pause); under
  step 9 that would have ended cycles for the day (S10-R7).

| Exit check (design §4) | Result |
|---|---|
| 1 Calibration: both tables from the committed module, bounds met, pinned by tests | **Pass.** Worse child 1.7% / 0.9% (≤ 2%), 2 better 74.1% / 76.4% (≥ 60%), train part at most 38.1 / 37.8 minutes (≤ 40) |
| 2 Turnover rules (tests) | **Pass.** 9 step 10 tests; runner 742/742 |
| 3 One `golive.sh` command; a run-1 reason states the new bar | **Pass, on the second attempt.** Attempt 1 was rejected at the Guard's checks by a test bug (D1); attempt 2 exit 0. The first cycle's reason says "+0.5 needed to continue" |
| 4 A repeat run after a run-1 lead of 1/2 to 1, and/or a turnover | **Pass, both.** Turnover at 15:46Z (v13 replaced v4 by exactly one task); at 17:08Z child v14 got the repeat run (run 1: 8 of 14, +0.67, refused under step 9) |
| 5 Overlap seen on live (S10-R5) | **Pass.** M-248 met a bench run at 11:43Z; S10-R7 and S10-R8 came out of it and are pinned by tests |
| 6 The loop kept shipping | **Pass, on the first hour.** M-250 live and kept 15:05Z, then the cycle |

## What step 10 changes (in plain terms)

- **The pool can turn over (S10-R1).** Before, a member under 3 days old never left, so with all 5 members young every new
  child was turned away ("pool full") until 2026-12-05. Now the weakest young member (not the active) leaves when a child
  solves at least one train task more on average *and* scores higher with novelty. A member at least 3 days old still leaves
  first, by the old rule; the active never leaves this way; the pool stays at 5. The member stays in the archive.
- **A near-miss gets its second run (S10-R2).** After its first run a child needed a lead of 1 task over the active's mean to
  earn a repeat run; now half a task. Against the live active's 7.33 a child solving 8 of 14 now gets its repeat run (it was
  refused, like child v8 this morning). The bars after runs 2 and 3 are unchanged, so passing is not easier for a child that
  is not better.
- **The calibration knows the live active (S10-R2b).** The simulation now also models the active as it is on live (one full
  run and two repeat runs), beside the old two-run model. Both meet the bounds: a child one task worse passes at most 1.7% of
  the time (bound 2%), a child two tasks better at least 74.1% (bound 60%), and the train part costs at most 38.1
  engineer-minutes a cycle on average (bound 40).
- **A stop for a real change is not a fault (S10-R7).** When a real change arrives during a bench run, the run stops between
  tasks and the change goes first (seen on live, S10-R5). Such a stop no longer counts toward "2 stopped runs hold the day's
  cycles", which is meant for faults; at 20 cycles a day two real changes would otherwise end cycles for the day.
- **No task names in reasons (S10-R8).** Bench stop, pause and error reasons say "task i of n" instead of the task's name (the
  anti-gaming rule; `axion-evolve status` prints these reasons).
- Every text that states the run-1 bar (reasons, `axion-evolve population`, the Population help) is built from the one constant.

## The day (2026-12-03, UTC)

| Time | What happened |
|---|---|
| 11:27 | Step 9 closed; you asked for the next plan, then "ok, go step 10" |
| 11:40 | The overlap test (S10-R5): M-248 filed during child v11's train run; 11:43 the bench stopped for it, M-248 live 12:02, kept |
| 11:42–11:50 | Design and plan; Task 1 (run-1 bar, calibration) and Task 2 (turnover, S10-R7/R8) built and reviewed, overlapping |
| 12:06–12:11 | Whole-branch review (one important finding: a task name in the quota pause reason), one fix wave, re-review clean |
| 12:25 | Your golive line, attempt 1 (`cc811fec`) |
| 12:39 | Rejected at the Guard's checks; golive put the old commit back, runner paused (D1) |
| 13:13–13:27 | Cause found (a test script, D1); fixed `40a76223`; the failing order passes |
| 14:34–14:45 | Your golive line, attempt 2: live 14:45:48Z, runner resumed, exit 0 |
| 14:46 | First real change on step 10 (M-250) filed a minute after the resume |

## How it was built

Two tasks by fresh implementers (Task 2 started while Task 1 was under review: different files), each reviewed clean. The
whole-branch review found one important problem (the quota pause reason, since step 4, named the bench task) and asked that the
turnover margin count tasks, not novelty; one fix wave addressed both and four smaller points; the re-review was clean.

- **Suites at the go-live commit:** runner 742/742, Guard 304/304, bench and outcomes 57/57, type checks clean in server and
  web. The Guard's own check on the deploy passed (approved deploy, protected files changed).

## Rulings I made on your behalf (each: what it costs if wrong)

- **S10-R1** A young member leaves for a child that beats it by at least one task (and scores higher with novelty). Cost: a
  member that would have been a good parent in its third day leaves earlier.
- **S10-R2** Run-1 bar 1/2, one rule whatever the weekly setting. Cost: slightly more churn (a child equal to the live active
  passes the train part 9.8% instead of 9.1% of the time).
- **S10-R2b** The calibration's one source models both active shapes; both must meet the bounds. Cost: none.
- **S10-R3** The re-judge's qualification follows the same constant (no member newly qualifies on live). Cost: none.
- **S10-R4** Every text with the run-1 bar comes from the constant; the help gained one sentence for S10-R1. Cost: none.
- **S10-R5** I filed one small real change during a bench run to see the overlap on live (M-248). Cost: that cycle's run.
- **S10-R6** A new task set moves to its own step (it resets the pool and the bench base and needs recorded runs to
  calibrate). Cost: the current set stays for now.
- **S10-R7** A bench run stopped for a claimable mission does not count toward the 2-a-day hold of cycles (it still counts
  toward the week's minutes). Cost: none; faults still stop with other reasons, which still count.
- **S10-R8** "task i of n" instead of a task name in every bench reason. Cost: none.
- **Ledger rulings while building:** Task 2 started while Task 1 was under review; S10-R7 covers cycles and repeat runs, the
  re-judge keeps its own count (a claimable stop during a re-judge, rare, still counts); the turnover margin is on fitness alone
  (a task, not novelty) plus a higher score with novelty (final review); the root-only host journal still names a task in its
  bench lines (parked, not readable by the agent); the test script fix in place of a migration change (D1); your attempt 2
  line began with `axion-evolve resume` (D2).

## Parked (known, recorded, not fixed)

- **golive after its own exit 7.** A re-run leaves the earlier attempt's pause alone (it names another commit), so it would
  end live but paused; attempt 2's line began with `axion-evolve resume` for that. golive's final lines also go only to the
  terminal, not to its log file. A later step can let golive treat its own earlier pause as its own and log its last lines.
- **`axion-guard test` stops at 30 minutes**, so the whole browser list (68 scripts, one at a time) does not fit; split it.
- Final-review minors (a duplicated score formula, two untested edges, an unanchored phrase match with no agent-controlled
  source, no literal 7⅓ test), each in the ledger.

## Incidents and disclosures

- **D1. Go-live attempt 1 was rejected (12:39Z); nothing on live changed.** The cause was a test script from step 9's last
  commit, deployed for the first time here: it saved 20 cycles a day into its lane's test database, and the next script's test
  server could not reset that database (migration 0072's down step deliberately refuses more than 2 cycles, to protect a
  rollback to step 8). I reproduced it with the Guard's test command (deploys nothing), fixed the script (it now puts the
  numbers back at its end) and left the migration as it is. The runner was paused by golive from 12:25 to 14:45 (about 2 h 20
  min of no changes and no cycles).
- **D2. Your first attempt 2 paste did not run** (no session, no log); most likely it was pasted inside one of the two old
  tmux sessions. The line I sent next closed those sessions first and runs outside tmux.
- **D3. My own `axion-evolve resume` was refused** by my permission guard (owner-only), so the resume went into your line.
- **TOKEN1 capacity** (carried from step 9): cycles and live chat share one account; with step 10 more children get a second
  run, so bench work rises a little. If chat hits usage limits, lower **Benchmark cycles per day**.

## What you do now

Nothing for step 10. Turnovers and repeat runs show on Settings › Evolution and in `axion-evolve population`.
