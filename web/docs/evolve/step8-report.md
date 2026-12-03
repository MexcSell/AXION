# Evolution step 8 (a fair sequential judge): report

Date: 2026-12-03. Written for the owner.

- **Design:** `2026-12-03-step8-design.md` (rulings S8-R1..R15). **Plan:** `2026-12-03-step8-plan.md`. **Branch:** `evolve-step8`.
- **Live since 2026-12-03 04:54:50Z:** commit `4b1cd026` (database schema 71). You ran stop, install, the approved deploy and
  start (the second attempt; the first is incident G1 below).
- **Evidence:** `step8-evidence/` (`collect.mjs`, read-only, and its output `exit-check.md`, collected 07:44Z).
- **Ledger:** `ledgers/2026-12-03-step8-plan/progress.md` (every ruling, parked finding and review).

## Result

**Step 8 is done.** The judge that decides whether a new strategy replaces the active one is now fair: it compares averages over
several runs instead of one lucky or unlucky run, and it asks for more runs only when the first one is close. On live today:

- The pool was re-judged once. **v1 was promoted**: over 3 runs it averaged 7.3 of 14 train tasks against the old active's 5.5
  over 2, with the same holdout (2 vs 2) and less engineer time. The old rule had kept v1 out on a single run.
- One cycle ran under the new rule (07:10–07:44Z): its child solved 3 of 13 tasks and was stopped early, because it could no
  longer reach the new active's average.
- The normal loop kept shipping with ideas on: 9 changes went live since midnight, every measured one **kept**.

| Exit check (design §7) | Result |
|---|---|
| 1 Calibration | **Pass.** The committed simulation (100 000 draws, seed 20261203) on the recorded rates: a 1-task-worse child passes the train part 1.6% of the time (≤ 2%), a 2-tasks-better child 71.4% (≥ 60%); at most 36.2 engineer-minutes per cycle on average (≤ 40). The constants live in one runner file, `calibrate.ts` |
| 2 Fair score on live | **Pass.** `axion-evolve population` and the page show every member with its run count: v2 5.5 over 2 runs (its two A/A runs averaged, no longer merged to 7), v1 (now active) 7.3 over 3, v3, v4 and v6 over 1 run each |
| 3 Re-judge on live | **Pass.** v1 was the one member that qualified. It got two repeat runs and a holdout run (05:48–06:48Z) and the decision "promoted: mean 7.3 over 3 runs vs 5.5 (+1.33 needed); holdout 2 vs 2, engineer 24.5 vs 25.2 min", with an audit row. After the promotion no other member is 1 task above the new mean, so none qualifies |
| 4 A cycle under the rule | **Pass.** Cycle `s20261203071020`: parent v2 drawn, child v7 stopped after run 1 against the active's mean (3 of 14 solved with 1 task left; it could not reach 5 of 14). The end line records the active's 3 runs and mean, and 0 repeat runs. No child has reached a repeat run on live yet: the repeat path ran on live only inside the re-judge |
| 5 Limits | **Pass.** Week: 155 of 240 engineer-minutes. Re-judge: 33.5 of 60 on this base. No cycle ran a repeat run (at most 2 allowed) |
| 6 Safety | **Pass.** 0 task ids in every reason, decision, re-judge reason, bench record and audit detail checked (20 installed ids searched). Every commit switched live since midnight (10) is a mission commit or the step 8 merge, all on `evolve/main`; no bench tree went live. 9 changes live with ideas on |
| 7 Overlap (from step 7) | **Not seen on live.** No real change arrived while a bench run was going: the re-judge and the cycle both ran between changes, as the scheduling below explains. Covered by tests only, as in step 7 |

## What step 8 adds (in plain terms)

- **An average, not one run.** A strategy's score is its mean over all its train runs. The active's two A/A runs are averaged
  (5.5), where step 7 merged them into a best-of-both 7 that no child could beat.
- **A sequential rule.** After the child's first run, it needs to be at least 1 task above the active's mean to go on; after
  a second run, +2 passes and under +1 stops; a third run passes at +4/3. Repeat runs cover only the tasks that vary between
  runs, so they are short. The thresholds come from a simulation of the recorded rates (check 1), so a worse child almost never
  passes and a clearly better one usually does.
- **A one-time re-judge** of pool members that the old rule judged on one run. It has its own 60 engineer-minutes per task set,
  inside the weekly 240, and does not take the day's cycle slot.
- **A hard weekly budget.** A cycle starts only when the week has 70 minutes left (the worst case of a full cycle); a started
  cycle is never cut.
- **Settings › Evolution › Strategy** shows runs and means per member and the re-judge result.

## The exit day (2026-12-03, UTC)

| Time | What happened |
|---|---|
| 00:01–00:39 | Cycle 3 on the step 7 runner: child v6 refused, admitted to the pool |
| 00:10 | You turned ideas on. M-234..M-238 went live by 03:36, all kept |
| 03:59 | Go-live attempt 1 (G1): your pause landed while M-239 was deploying; nothing was installed |
| 04:54 | Go-live attempt 2: step 8 live (`4b1cd026`), runner resumed |
| 05:14 | M-240 live, kept |
| 05:26 | Cycles per day 1 → 2, at your instruction (your page saves had not reached the server; see D2) |
| 05:46 | M-241 live, kept |
| 05:48–06:48 | The re-judge: v1 promoted |
| 07:08 | M-242 live, kept |
| 07:10–07:44 | Cycle `s20261203071020`: child v7 stopped after run 1 |

## How it was built

Eight tasks by fresh implementers, each reviewed (T3, T4 and T7 needed one fix round), then a whole-branch review and one fix
wave (F1–F10), re-reviewed clean:

- **Suites before go-live:** runner 701/701, bench/guard/outcomes 312/312, server 5129 passed / 0 failed, type checks clean in
  server and web. The Guard's own check on the go-live deploy: 5130.
- **Migration 0071** (expand-only): the bench purposes `repeat` and `rejudge`, and runs, mean, re-judge time and reason on the
  pool rows.
- **The calibration** reads only the 14 sorted solve rates (no task ids) from `evolve/bench/calibration.json`.
- **The final review** found that the re-judge could block every cycle forever when it kept failing; the fix wave gives up on a
  member after 2 failing UTC days (it is refused and stays a parent), redacts its logs and fixes 8 smaller points.

## Rulings I made on your behalf (each: what it costs if wrong)

- **S8-R1** The judge, not a live traffic split. Cost: live per-strategy evidence waits for a later step.
- **S8-R2** The score is the mean over runs; A/A runs averaged. Cost: the active looks weaker on the page; that is the honest
  number.
- **S8-R3** The sequential rule (go 1, pass2 2, continue2 1, pass3 4/3) replaces wins − losses ≥ M. Cost: an equal child passes
  the train part about 12% of the time.
- **S8-R4** Repeat runs cover only varying tasks and tasks where the child broke a constant. Cost: a task wrongly seen as
  constant can hide a small difference.
- **S8-R5** Purpose `repeat`, an expand-only migration, counted in the week. Cost: one more approved migration.
- **S8-R6** The holdout stays one run each. Cost: about a third of truly better children lose at the holdout.
- **S8-R7 / R11** The pool is re-judged once per member per task set, 60 engineer-minutes, before cycles. Cost: cycles can wait
  a day right after go-live.
- **S8-R8** The constants are for base `b9d44181`; a task-set rebuild re-runs the calibration (a test fails until it does).
  Cost: none while the base stays.
- **S8-R9** Racing, admission and the parent draw use the mean. Cost: the pool may admit a child the merged score would have
  turned away.
- **S8-R10** The re-judge writes through a new audited `strategy-rejudge` command with the same promotion guards as a cycle;
  a re-judge promotion starts no cooling-off. Cost: none seen.
- **S8-R12** One seeded simulation module is the only source of the constants and of check 1's table. Cost: none.
- **S8-R13** The weekly 240 is checked by reserve (70 for a cycle, 45 for a re-judge member), never mid-run. Cost: about 5
  cycles a week fit instead of 7.
- **S8-R14** Behaviour descriptors unchanged from step 7. **S8-R15** Every place that lists bench purposes learns the two new
  ones (the rollback's busy check, the self-improvement switch). Cost: none.
- **Ledger rulings while building** (each in the ledger with its cost): parallel tasks in one worktree, committed by path; the
  promotion guard shared between a cycle and the re-judge; a member undecided 2 UTC days after its first re-judge start is
  refused with a counts-only reason; the re-judge's holdout results are kept in memory for the day (a restart may rerun them,
  about 20 engineer-minutes once); a stopped repeat run counts as a stopped cycle run; the 45-minute re-judge reserve against
  a worst case of about 46 minutes (overshoot at most 1 minute of the 60); the planned trial of a subset run through a trial
  Guard was skipped, the first live re-judge being the watched trial (it ran clean).
- **Exit day:** the re-judge and the cycle were started with `axion-evolve self-improve --now` (a documented runner command)
  instead of waiting: with ideas on, self-improvement ran only after an idea round that filed nothing, and every round filed
  one. Cost: the loop took no change for about 1.5 h in total while they ran. Step 9 fixes the scheduling (S9-R9).

## Parked (known, recorded, not fixed)

- The re-judge's start count includes the active's own holdout start (reachable only for an active with exactly one full run).
- A throw inside the re-judge's give-up could hold the members behind the head (cycles still run).
- The day's holdout memo has no total check (only a same-day task-set reinstall with another holdout count could hit it).
- Two stopped re-judge runs a day hold that day's cycle, as in step 7; bounded by the 2-day give-up.
- Bar values in reason texts are display text: a change of the constants needs those texts edited too.
- Minor review findings, each marked "minor (deferred)" in the ledger.

## Incidents and disclosures

- **G1. The first go-live attempt (03:59Z).** Your pause came while M-239 was deploying. `systemctl stop` waited 90 s, then
  killed the runner; the Guard's deploy went on and put M-239 live; `install.sh` refused because the Guard was busy, so nothing
  was installed and nothing broke. I merged M-239 and you ran the pair again at 04:54Z. The cost: M-239 was never measured
  (its outcome says "not live any more", the only one in the history), because the step 8 commit went live before the runner
  measured it. Step 9's `golive.sh` waits for an idle runner and Guard and measures the last change first.
- **D2. Your two page saves of "cycles per day 2" never reached the server** (no request in the logs; the row's time stayed
  00:11Z). At your instruction I set 2 through the live image's own `settings-set` (validated and audited), not a database
  write. The cause was not found; step 9 rebuilt that field, so watch whether a save from the page lands next time.
- **D3. A rollback to the step 8 image after step 9 stores a 0.** Step 8 reads 0 changes, wall or engineer minutes as a real
  limit of 0: the runner then fails every change closed (nothing breaks, nothing ships) until the setting is changed back.
  This matters only if you set a 0 in step 9 and the Guard later rolls back past it.
- **TOKEN1 capacity** (carried): one account carries live chat and all runner model work, now with more bench runs. Your
  decision: a second account for the runner, a lower cap, or accept.

## What you do now

Nothing for step 8. Step 9 (0 = no limit, up to 20 cycles a day, `golive.sh`) goes live next with one command from you.
