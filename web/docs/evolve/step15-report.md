# Evolution step 15 (the parts of a step move into AXION): report

Date: 2026-12-11. Written for the owner.

- **Design:** `2026-12-10-step15-design.md` (rulings S15-R1..R11). **Plan:** `2026-12-10-step15-plan.md`. **Branch:** `evolve-step15`.
- **Live:** one go-live by the `evolve/golive.sh` line you ran: `b321fbc8`, 2026-12-10 22:08Z, exit 0 at the first try.
  - The same line first restored the live slot after the half-finished deploy of 05:29Z (blue restarted, then a rollback).
  - The batches showed that no task set v6 ships, so there was no go-live 2.
- **Ledger:** `ledgers/2026-12-10-step15-plan/progress.md`.

## Result

**Step 15 is done. All ten exit checks pass. Check 9 passes with a limit (see the table).**

AXION now carries the six parts of a step itself. The runner runs them, the mission CLI records them, and the Steps tab under
Evolution shows them. They are:

| Part | What it does |
|---|---|
| F1 | Writes a design, then fixes its rules before any data comes in |
| F2 | Builds benchmark tasks on a trial Guard and screens them |
| F3 | Does the calibration math |
| F4 | Writes the scope report of a range and asks a model reviewer about it |
| F5 | Prepares the go-live line you run as root, and flags it stale while it cannot go live as is |
| F6 | Writes the release texts |

Step 15 ran on these parts, from its freeze to these notes.

The power problem from step 14 is **not** solved. The pool had too few tasks with a mid-range solve rate, so no v6 was built.

| Exit check (design §5) | Result |
|---|---|
| 1 Tests per ruling | **Pass.** At go-live 1: runner 1037/1038 (one skip that needs root), bench 81/81, Guard 319/319, outcomes and egress 65/65, server 5239 passed (0 failed), both type checks clean, five Evolution browser scripts pass (Steps tab 46/46). The Guard's checks on the live commit: 5240 passed. At the close: see the evidence file |
| 2 The freeze on live | **Pass.** Rules version 1 frozen 22:08:42Z; the first stamped run started 22:35:26Z. All seven step triggers exist (catalog read) |
| 3 F3 reproduces step 14 | **Pass.** F3 on B14's first 16 runs writes a `calibration.json` equal to step 14's once parsed. Same chooser index (a), same four failed bounds |
| 4 F5 reproduces the hand checks | **Pass.** On a dry staging of the close commit, F5's four checks and its line equal the controller's. The stale flag was seen many times while agent changes landed after go-live 1 |
| 5 F6 reproduces 1.11.0 | **Pass.** From the fixture: 18/18 tests, scrubber-clean. These notes' release texts are F6's |
| 6 F4 | **Pass.** Agent range b321fbc8..665fb51c: 21 commits, 27 files, all web, 0 protected paths, 0 risky lines; this matches the controller's read. Model review of go-live 1's diff: 3 parts stored, scrubbed, 23 sections withheld from the model |
| 7 F2 | **Pass.** Batches A and B finished under the frozen rules: 21 stamped runs, 154 of 600 engineer-minutes, within the 240 daily cap. One trial build ran from `axion-evolve step run F2 build`: 54 candidates, counts reported, no trial image left |
| 8 Measured (not a gate) | See below |
| 9 The site | **Pass, with a limit.** On live (665fb51c): the Steps tab is in the served bundle, the API refuses without a session (401), and none of the 461 forbidden strings appears in the 67k characters the tab shows (steps, rules, events). The admin view itself was checked by the browser script on the test stack, not on live: the controller has no admin login for the live site |
| 10 The loop kept shipping | **Pass.** 21 agent changes went live after go-live 1. All 21 were measured kept, and none was rolled back |

## What the numbers say

- **The pool had no headroom.** Batch A ran the 26 pool tasks: 23 stopped early, after 6 equal results, and 3 ran to 9 results.
  - 18 tasks were always solved, 5 were never solved, and 3 had a mid-range rate.
  - Batch B gave those 3 tasks 6 fresh results each. Only 1 stayed in the mid range.
- **v6 does not ship.** The best 16-task candidate (15 of v5's train tasks and 1 new one) still has 9 tasks that are always or
  never solved.
  - At bars (a), a child 0.15 better per task passes 19.8% / 17.7% of the time (A/A / re-judged), against the 50% target.
  - The shortage is mid-range tasks: 3 were found where about 12 are needed.
- **The trial build:** 54 candidates (60 missions asked for, 54 went live).
  - 25 qualifying tasks.
  - 21 skipped: 17 whose revert no longer applies to the base, and 4 for other reasons.
  - 0 hard tasks.
  - The first attempt stopped at a setup check: the trial repository lacked the attributes file that `install.sh` writes for
    the live one. The rerun passed.
- **What this means:** the benchmark measures safety well, and it still cannot see a modestly better strategy. Recent agent
  changes are small web fixes. Tasks built from them are solved almost every time, so more of the same will not add headroom.

## Rulings I made on your behalf (each: what it costs if wrong)

- S15-R1..R11, as in the design, and the code rulings in the ledger (caps, F4's withholding, F5's checks, the tick split).
- The F2 build used the live commit as its base and the missions since step 14's build, in plain mode. Cost if wrong: one rebuild, trial only.
- No go-live 2, because the batches did not support a v6 (S15-R10). Cost if wrong: none; v6 can be built from a better pool later.
- The site check on live used the route, the bundle and the data, not an admin browser session. Cost if wrong: a display fault on live that you would see first.

## For step 16

- **Autonomous steps on the website:** the site files F6 with typed parameters, refuses requests on a closed step, and improves the freeze help.
- **F2's setup check** also checks the trial repository's attributes file, or sets the trial root up itself.
- **Headroom:** tasks must vary. That needs harder candidates (larger or multi-part changes) or a different source than small web fixes.
