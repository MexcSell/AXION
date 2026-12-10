# Evolution step 14 (power with headroom): report

Date: 2026-12-10. Written for the owner.

- **Design:** `2026-12-06-step14-design.md` (rulings S14-R1..R9). **Plan:** `2026-12-06-step14-plan.md`. **Branch:** `evolve-step14`.
- **Live:** two go-lives by `evolve/golive.sh` lines you ran:
  - go-live 1 (budget fixes, reserve v2, screening): `97d372f4`, 2026-12-06 23:53Z;
  - go-live 2 (task set v5): `88cc7774`, 2026-12-07 12:36Z.

  Both exited 0 at the first try. The binding check kept the installed bars, so there was no third go-live.
- **Evidence:** `step14-evidence/exit-check.md`.
- **Ledger:** `ledgers/2026-12-06-step14-plan/progress.md`.

## Result

**Step 14 is done. Seven of the eight exit checks pass. Check 6 fails, and I am reporting that as a failure.**

- **Power:** at the installed bars, a child that is 0.15 better per task passes 13.4% / 11.0% of the time (A/A / re-judged), against the 50% target.
- **Step 12's "+0.30" bound now fails too:** that child passes 28.4% / 26.6%, against the 60% bound (v4 gave about 85%).
- **The error bounds hold, with room:** a worse child passes 0.2% / 0.1% (bound 2%), and an equal child passes 2.9% / 1.9% in about 23 minutes (bound 15% in 45 minutes).

On screening data, v5 was chosen to vary, and it did. On its own runs, 10 of its 16 train tasks are solved every time. The
benchmark has less headroom than v4, not more.

| Exit check (design §5) | Result |
|---|---|
| 1 Tests per ruling | **Pass.** At both go-lives: runner 850/850, Guard 319/319, bench and outcomes 122/122, server 5163 passed (0 failed), type checks clean, both browser scripts pass. At the close: all evolve tests 1291/1291, type checks clean, server 5163 passed (0 failed) |
| 2 The build | **Pass.** Trial Guard only. 55 qualifying tasks, 38 of them new (at least 10 required). 14 of v4's 24 tasks requalified on T14; the 10 that did not are reported. Trial images removed |
| 3 Screening | **Pass.** 114 of 114 results (3 per task) in 193.8 of 200 engineer-minutes, over 15 runs |
| 4 v5 | **Pass.** 16 train and 8 holdout tasks. All 16 train tasks observed varying (at least 14 required). Committed files carry no rate except `calibration.json`'s. The scrubber finds nothing |
| 5 Live | **Pass.** Both golive lines exited 0. R14 was present before the first screening chunk. The one-off used 116.4 of 180 engineer-minutes |
| 6 The calibration (16 runs) | **Fail.** At the installed (a): +0.15 passes 13.4% / 11.0% (50% required) and +0.30 passes 28.4% / 26.6% (60% required). No set of the fixed list meets every bound, and the chooser keeps (a) |
| 7 Measured (not a gate) | 10 of 16 train tasks constant, all always solved (target 3 or fewer; v4 had 5). Disagreement: same strategy 12.5% (1 pair), different strategies 11.7%, luck alone 11.0% |
| 8 The loop kept shipping | **Pass.** 45 agent changes went live during screening, the one-off and the cycles. All 45 measured kept |

## What the numbers say

- **Selecting on 3 screening runs picked lucky misses.** A task that is almost always solved still misses once in 3 runs
  fairly often. Selecting tasks "observed varying" on 3 runs therefore picked many such tasks, and on v5's own runs they are
  solved every time.
  - Screening and v5's runs use the same tree, so the cause is the selection itself, not a change in the code.
  - The new tasks, which varied in screening, are now solved almost every time.
  - Step 13 saw the same effect on a smaller scale.
- **v4's kept tasks also got easier on the new base.**
- **The fixed bars now pass too little.** Strategies score 13 to 15 of 16 in nearly every run, so a better child has almost no
  room to show it. More reruns cannot fix this; the tasks must vary.
- **The figures moved little with more runs.** +0.15 passed:
  - 10.0% / 7.9% at 8 runs;
  - 12.1% / 9.6% at 10 runs;
  - 13.4% / 11.0% at 16 runs.

  The provisional calibration from screening data had promised 61.8% / 62.0%.
- **What this means for the live loop:** while v5 stands, the loop rarely promotes a better strategy. It also almost never
  promotes a worse or an equal one. It is safe, but slow to learn.

## Rulings I made on your behalf (each: what it costs if wrong)

- S14-R1..R9, as in the design.
- The build ran as the build of record before the design check returned. Cost if wrong: a rebuild, had the check changed the build.
- The trial screening proof was skipped for go-live 1, because step 13's proof covers the same path. Cost if wrong: a failed chunk on live.
- Migration 0074 is a deliberate exception to C3 (it changes a check constraint). Cost: none seen.
- The provisional calibration used `calibration.json`'s minutes per task (B13's 8 runs). Cost if wrong: a slightly different
  time column. The binding check replaced it.
- The 10-run reading already showed the failure, but the decision still waited for the fixed 16 runs. Cost: about 6 hours.
- The go-live 2 review's two notes:
  - The holdout fill's "seeded order" took the reading fixed in git before any screening result existed.
  - The missions of the v4 tasks that did not requalify appear nowhere in v5. They stay forbidden through `tasks-v4.json`.
- **The binding rewrite records the failure; it does not hide it.** `calibration.json` is now B14's 16-run file. Its test
  asserts that the error bounds hold, and pins the failing "+0.30" bound and power figures, so any change to them shows. The
  alternative was keeping B13's file, which would describe a task set that is no longer live. Cost if wrong: none at run time,
  because `calibrate.ts` only produces evidence and the runner's bars are the literal `SEQUENTIAL`.

## Incidents and disclosures

- **D1. Claude 1 hit its usage limit during the one-off** (2026-12-07 18:16Z) and stayed blocked about 33 hours.
  - The runner stopped the holdout run cleanly, then held the bench under the 24-hour courtesy.
  - On 2026-12-09, at your request, I ended the courtesy (`axion-evolve self-improve --clear-courtesy`, 13:02Z).
  - The bench resumed at 13:04Z. No limit was hit after that.
- **D2. My finish estimates were wrong twice.** The first time was D1, which my watcher missed when the session restarted.
- **D3. A stray ref.** I pushed the new base B14 as a branch into the live agent repo instead of the trial root, and deleted
  it right away. Nothing read it.

## What comes next

You set the roadmap on 2026-12-10:

- **Step 15** (run over Remote Control) moves the six parts of a step into AXION itself:
  - a design whose rules are fixed before any data comes in;
  - building and screening new benchmark tasks on a trial Guard;
  - the calibration math;
  - code review;
  - preparing a go-live (the root command stays yours to run);
  - writing the release.
- **The steps after that** let steps continue on their own from the AXION website, and then have AXION plan and run its
  steps itself. When that is ready, you get a notification.

The power problem this step found becomes the first job for the new functions. The fix lies in screening:

- many more runs per task, so a task that is almost always solved can't look varying by luck;
- a selection that expects high solve rates until the data says otherwise;
- harder tasks, if too few are left after that.

## What you do now

Nothing for step 14. You can close the golive14b tmux window. To follow step 15 from a browser or the Claude app, type
`/remote-control` in this session's chat box in VS Code.
