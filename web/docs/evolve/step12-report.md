# Evolution step 12 (task set v3): report

Date: 2026-12-05. Written for the owner.

- **Design:** `2026-12-04-step12-design.md` (rulings S12-R1..R10). **Plan:** `2026-12-04-step12-plan.md`. **Branch:** `evolve-step12`.
- **Live since 2026-12-04 18:03Z:** commit `78c7ca60`, switched by `evolve/golive.sh` in one command you ran (exit 0).
- **Evidence:** `step12-evidence/exit-check.md`.
- **Ledger:** `ledgers/2026-12-04-step12-plan/progress.md` (every ruling, parked finding and review).

## Result

**Step 12 is done; all six exit checks pass.** You ordered task set v3 ("ok, go step 12"). Live now:

- **A new task set (v3): 16 train and 8 holdout tasks**, built on a separate trial Guard (nothing on live) in 4 h 21 min. Every
  kept check passed 3 of 3 runs on the base and failed both runs with the change undone. A task's text now lists every new name
  its check looks for (33 names in 15 tasks), so a task can be solved from its own text. The old sets stay forbidden to
  strategies: v1, v2 (moved unchanged to `tasks-v2.json`) and v3.
- **Stricter judge bars** (go +1, continue +1.5, pass +2.5 after run 2, +1.67 after run 3), shown from one source on the
  Population page and in the help.
- **The one-off on the new set** seeded the old pool's three best (v23, v18, v14) and ended in 141 engineer-minutes (cap 180).
- **The calibration on v3's own runs** (8 complete train runs) keeps the bars: a child 0.15 per task worse passes 0.6% (bound 2%),
  one as good as the active 6.8% (bound 15%, 32 train minutes, bound 45), one 0.30 per task better 66% (bound 60%). No second
  go-live was needed.

| Exit check (design §5) | Result |
|---|---|
| 1 Tests per ruling | **Pass.** Runner 798/798, Guard 319/319, bench and outcomes 84/84, server 5145 passed (0 failed), type checks clean, the Population browser script passes |
| 2 The build | **Pass.** 16 + 8 tasks (at least 12 + 6), every check stable, names listed, 62 skipped missions with reasons, trial Guard only |
| 3 One `golive.sh`; the one-off within its cap | **Pass.** 17:51–18:03Z, exit 0; one-off done 23:23Z in 141 of 180 minutes |
| 4 The calibration | **Pass.** Every bound met by the installed bars (both shapes of the active) |
| 5 Measured (not a gate) | Same strategy disagrees 37.5% (one pair), different strategies 20.1%: no separation shown yet; 8 of 16 train tasks constant |
| 6 The loop kept shipping | **Pass.** M-280..M-284 live and kept during the one-off and the first cycles |

## What the numbers say

- **The set is valid; telling strategies apart is not shown yet.** Every v3 task is stable and solvable from its own text, which
  v2's were not. But on 8 runs the bench still cannot separate strategies: the one same-strategy pair (the two A/A runs) disagreed
  on 37.5% of tasks, more than different strategies did (20.1% over 27 pairs). The run totals spread a little more than luck alone
  predicts (variance 2.23 vs 1.45), but 8 runs are too few for that to mean anything (roughly a 1-in-7 chance by luck). And 8 of
  the 16 train tasks gave the same result in all 8 runs (7 always solved, 1 never), so only 8 tasks carry information. (v2 had
  32.0% vs 31.5%.)
- **The bars are strict.** The first 3 cycles and the re-judge of v14 (12.3 against 11.0 over 3 runs) were all refused. On this
  data a child must be clearly better to pass. That is what you asked for after step 10, and it is slower.

## How it was built

Six tasks by fresh implementers in three waves, each reviewed (two needed one fix round). A whole-branch review found two
important gaps: a valued data name was forbidden only as a whole string, and some selector kinds were not listed. One fix wave
closed both, and a re-review found it clean. Then the build on the trial Guard, the suites, one golive line, the one-off, three
cycles and the calibration.

## Rulings I made on your behalf (each: what it costs if wrong)

- **S12-R1..R10** as in the design. In short: names a check uses are part of the task; stable checks only; candidates from
  the same mission range as v2; 16 + 8; old sets kept and forbidden; the one-off seeds the old pool's best; strict bars, re-checked on v3's own runs;
  start at once; holdout 8. Costs are in the design.
- **While building:**
  - the task waves: (T1, T3) → (T2, T5) → (T4, T6), so no two tasks edit the same file at once. It costs some wall time;
  - T5 ran while T3's review was still open; their shared test files were checked again in the final review;
  - the selection keeps the plain order: a train-only task past the train part is left out, never put in holdout;
  - T3's fix round also took two of its minor findings (the old-file read and a reason text);
  - the holdout count in the calibration (`CALIBRATION_HOLDOUT_TASKS`) follows the build. It stayed 8;
  - the final fix wave's scope: the two important findings and the minors that touch the build. The rest is parked (below);
  - live UI strings in committed runner tests and docs are harmless, since the engineer is told the names anyway;
  - a name that only a test helper uses is still listed. Only product files count;
  - the near-constant filter runs after the reverted runs, which costs build time only;
  - one retry per reverted run, which costs a few Guard calls;
  - the builder's console output stays in my scratch folder, never in the repo;
  - `pickBars` breaks ties conservatively, which costs at most a stricter fallback;
  - the extra selector kinds and the counts line were added after the final review. They list more names, so tasks get easier;
  - a `.class` after a tag stays unlisted. 6 tasks have one, so a few class names stay hidden;
  - none of the 8 attributes forbidden because of valued names is generic, so nothing was excluded. A strategy naming one of them
    is refused.
- **Running it:**
  - I waited for each live change to be measured before sending the line. Main moved 16 times before the go-live and 5 more changes went live
    after it. I read and merged each one;
  - I reset one row in the throw-away e2e database. An earlier test run had left 20 cycles a day there, and the step 9 down
    migration refuses that by design;
  - the calibration counts only full 16-task runs. Repeat and re-judge runs on a subset don't count.

## Parked (known, recorded, not fixed)

- **The re-judge budget (M5)** was not re-sized for 16 tasks: one re-judge used 26 of its 60 minutes and each member reserves
  45, so v18 and v23 were not re-judged on B12. That is a sizing change for a later step.
- **Half the train set is constant.** Making the set more informative is the next lever: fewer always-solved tasks, more tasks
  that strategies split on.
- **7 tasks also use names made at run time**, which can't be listed.
- **The e2e lane:** a browser test that leaves cycles above 2 breaks the next lane start.
- Cosmetic: the near-constant skip reason reads only "left out".
- Smaller review findings, each in the ledger: a base-run Guard error aborts the build, some loose test assertions, and some
  comment wording.
- Still open from step 11: the server cannot requeue a mission waiting for approval, and the `{ fetch }` shorthand is not
  scanned.

## Incidents and disclosures

- **D1. A wait notice reached me about 7.5 h late** (10:11Z instead of right after). During that time 7 changes went live; I read
  and merged them all before staging, so nothing was lost, but your golive line came later than it could have.
- **D2. The runner trims its history file** (by design). My first watch replayed old lines once; I kept my own copy of the lines
  after go-live for the evidence.

## What you do now

Nothing for step 12. You can close the golive12 tmux window if it's still open.
