# Evolution step 13 (an informative train set): report

Date: 2026-12-06. Written for the owner.

- **Design:** `2026-12-05-step13-design.md` (rulings S13-R1..R8). **Plan:** `2026-12-05-step13-plan.md`. **Branch:** `evolve-step13`.
- **Live:** three go-lives by `evolve/golive.sh` lines you ran: go-live 1 (screening) `455bba4a` 2026-12-05 09:18Z, go-live 2
  (task set v4) `faa3f88e` 19:47Z, go-live 3 (the bars from the 8-run check) `32c80e9d` 2026-12-06 15:23Z. Each exited 0. Two
  earlier tries exited 3 and changed nothing (D1, D4).
- **Evidence:** `step13-evidence/exit-check.md`.
- **Ledger:** `ledgers/2026-12-05-step13-plan/progress.md` (every ruling, parked finding and review).

## Result

**Step 13 is done. Six of the seven exit checks pass. Check 5 fails on power, and I am reporting that as a failure.** The
bench can now tell strategies apart better than before, but not as well as the target asked.

- **Screening:** the 34 reserve tasks each ran 3 times in idle time: 102 of 102 results in 168 of 200 engineer-minutes.
- **Task set v4:** all 16 train tasks were observed to vary, against 9 of 16 in v3. 11 came from the reserve and 5 from v3. v3's 8
  holdout tasks are unchanged. Nothing was rebuilt.
- **A bigger re-judge budget** for 16 tasks: each member reserves 80 engineer-minutes, and a base gets at most 320.
- **The bars, chosen twice.** Go-live 2 shipped bar set (b), picked on the screening data. On that data, a child 0.15 per task
  better passed about 58% of the time. On v4's own first 8 runs the tasks regressed toward the middle, as the design predicted.
  No bar set now reaches the 50% power target on both kinds of run. The fixed rule picks the first set that meets every error
  bound, which is (a), step 12's bars. Go-live 3 put (a) back.

| Exit check (design §5) | Result |
|---|---|
| 1 Tests per ruling | **Pass.** Runner 841/841, Guard 319/319, bench and outcomes 100/100, server 5158 passed (0 failed), type checks clean, both browser scripts pass |
| 2 Screening | **Pass.** 102 of 102 results (3 per task) in 168 of 200 engineer-minutes, 13 runs |
| 3 v4 | **Pass.** 16 train, 16 observed varying (at least 12); v3's 8 holdout byte-identical; no rebuild; the scrubber finds nothing |
| 4 Live | **Pass.** Each golive line was checked first. R was present before the first screening chunk. The one-off took 145.7 of its 180 engineer-minutes |
| 5 The calibration | **Fail (power).** The error bounds are met at (a): −0.15 per task passes 1.0% / 0.5% (bound 2%); the same passes 11.5% / 9.1% (bound 15%) at 34.6 / 33.9 train minutes (bound 45); +0.30 per task passes 84.3% / 86.1% (bound 60%). **+0.15 per task passes only 46.8% / 45.5% (bound 50%).** |
| 6 Measured (not a gate) | 5 of 16 train tasks constant (target 3 or fewer). Disagreement: same strategy 37.5% (one pair), different strategies 34.5%, luck alone 30.3% |
| 7 The loop kept shipping | **Pass.** From go-live 1 on, 16 agent changes (M-289..M-302, M-304, M-305) went live during screening, the one-off and the cycles, and all 16 were measured kept |

## What the numbers say

- **The new set carries more information. Not as much as hoped.** On v3, half the train tasks never varied. On v4's first 8 runs,
  5 of 16 are constant.
- **Power is still short of the target.** On v4's own data, the most sensitive bar set that still meets every error bound lets
  a child 0.15 per task better through about 46% of the time, against 36% for the same bars on v3. A child 0.30 per task better
  passes about 85%. Looser set (e) reaches 50.8% on one kind of run but 47.2% on the other. The rule was fixed before any data,
  so it doesn't pick (e).
- **Separating strategies:** different strategies now disagree on 34.5% of tasks, above the 30.3% that luck alone predicts. The
  one same-strategy pair (two runs) disagreed on 37.5%, which says little with a single pair. Run totals spread less than luck
  predicts (variance 1.61 against 2.42), so most of the spread is per-task coin flips rather than strategy differences.
- **The provisional calibration was optimistic, as the design warned.** Screened rates were few and picked for spread, so they
  regressed on v4's own runs: the power of (b) fell from about 58% to about 39%. That regression is why the design kept the
  8-run check binding and planned the third go-live.

## How it was built

Go-live 1's code came from the plan's tasks, each implemented by a fresh implementer and reviewed. A whole-branch review and one
fix wave followed. Screening ran unattended in idle ticks. For go-live 2, I selected v4 by the fixed rule, ran the provisional
calibration, and proved the new base on a trial Guard. An implementer updated the tests to the new bars. A review found one
important gap (a budget test no longer exercised the cap), which a fix round closed. For go-live 3, an implementer moved the
tests to set (a). A scoped review found nothing blocking (0 Critical, 0 Important) and mutation-checked the bar boundaries.

## Rulings I made on your behalf (each: what it costs if wrong)

- **S13-R1..R8** as in the design. Costs are in the design.
- **Go-live 2:**
  - Install (b), the chooser's pick on the provisional data. Cost: one more go-live if the 8-run check disagrees, which it did.
  - Test the committed `calibration.json` at the bars it was chosen under. B12's file was tested at (a) until the 8-run rewrite,
    and no bound was loosened. Cost: a test that checks less than intended for one day.
  - Key that rule's previous-set case on B12 only, and fail for any other. Cost: none at run time; a later step must record its
    own case.
- **Go-live 3:**
  - Go back to (a), as S13-R5 requires when the chooser picks a different set. (a) meets every error bound and has more power
    than (b) on v4's data. Cost: one more go-live.
  - The three cycle decisions on B13 were made at (b) and are not reopened.
  - Check 5 is reported as failed, not re-argued. The power bound was new in this step and is not met.
  - A calibrate test keeps a typed copy of `calibration.json`'s sorted rates (no ids), as step 12 did. Cost: one test to make
    structural later.

## Parked (known, recorded, not fixed)

- **Power.** None of the five bar sets reaches 50% on both kinds of run. Next levers: more informative tasks (5 still
  constant), or more runs per decision. A new bar set would need its own ruling before data.
- **The weekly minimum (M2):** the Settings minimum of 60 minutes is below a re-judge member's 80-minute reserve, so a setting
  of 60–79 never starts a member. Live is set to 0 (no limit), so it doesn't bite today.
- **The cycle reserve (M6):** a cycle reserves 70 engineer-minutes. A full v4 cycle can take about 105. A started cycle is never
  cut, so a week can overrun by about half an hour.
- **Test fixture ids (M8)** share the real ids' shape. They are made up and reveal nothing.
- Still open from earlier steps: the server cannot requeue a mission waiting for approval, the `{ fetch }` shorthand is not
  scanned, and an e2e browser test that leaves cycles above 2 breaks the next lane start.

## Incidents and disclosures

- **D1. Go-live 1's first try exited 3.** An agent change went live while golive waited, so nothing was installed. I merged it
  and staged again, and your second line went live.
- **D2. A trial proof ran once without the trial root setting.** It stopped at its first read-only step against the live repo
  and changed nothing. The rerun with the setting passed.
- **D3. My finish estimate was wrong.** I told you the step would close around 06:00Z. The 8-run check then picked a different
  bar set, which needed the third go-live.
- **D4. Go-live 3's first try exited 3.** It ran about 10 hours after I staged it. In that time 7 agent changes (M-306..M-312)
  went live, so live was no longer an ancestor and golive refused at its second check, changing nothing. I read and merged them
  and staged again; the second line went live.

## What you do now

Nothing for step 13. You can close the golive13e tmux window if they're still open.
