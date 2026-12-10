# Go-live 2 review brief (step 14)

You review the go-live 2 commit of AXION evolution step 14 in /home/luca/AXION-s14 (branch evolve-step14), range 97d372f4..03443fdb.
Read first: web/docs/evolve/2026-12-06-step14-design.md, rulings S14-R4, S14-R5, S14-R6, S14-R8, S14-R9 (go-live 2).
Diff summary and the non-data diff: .superpowers/sdd/2026-12-06-step14-plan/gl2-review-package.txt.

## What go-live 2 contains
- evolve/bench/tasks.json = task set v5, written by `node evolve/bench/reselect.ts --next` (selectNext) from:
  --prev = v4 (now evolve/bench/tasks-v4.json, `git mv`, blob unchanged), --qualified = the step 14 build's qualifying file,
  --reserve = evolve/bench/reserve.json (version 4, base R14), --old = tasks-v1,v2,v3 and reserve-v1.json, --counts = per-task
  {solved, of}: v4's train tasks over all complete 16-task train runs on B13 (0619ffed...), the reserve's from its screening runs on R14.
- B14 = ca2daf17a6d26f04f34d58266b97684eb49727a1, a commit with T14's tree and parent T14 (d429e464...), merged `-s ours`.
  R14 = fe690691e47a46f085c5f129039c7b0c88e3ada4 (also T14's tree and parent; must be a different commit).
- One test edit in evolve/runner/calibrate.test.ts (GOOD.benchBase reads tasks-v4.json).
- No bar change: the provisional chooser (S14-R6) picked set (a), the installed SEQUENTIAL.

## Inputs you may read (controller scratch; never copy ids, task text or rates from them into your report)
- /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/t14/qualified.json (the build's qualifying file)
- /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/s14/counts.json (the counts)
- .../scratchpad/s14/select.out (the CLI's output)

## Check
1. v5 follows S14-R4 exactly: version 5, benchBase B14, dropTests = the qualified file's; train = the first 16 by step 13's
   order (observed-varying first by p̃(1−p̃), p̃=(s+1)/(n+2), then the rest; ties by the seeded shuffle) over the candidates
   (v4's train tasks that requalified, with their B13 counts; the reserve's tasks with their screening counts); holdout = v4's
   holdout tasks as rebuilt, shortfall filled from reserve tasks not chosen for train in seeded order; no task holding a train
   mission of v1..v5 in holdout; no mission in two tasks; `skipped` per step 13's rule plus "left out: less informative".
   You may re-run the selection into a file under /tmp/claude-0/-home-luca-AXION/3e3a2711-79a3-4cc4-a181-c8f7d49d2c67/scratchpad/s14/review/
   and compare byte for byte with evolve/bench/tasks.json (except `built`).
2. The ship rule (nextShips): at least 14 of 16 train tasks observed varying, or more than v4 over B13's runs.
3. tasks-v4.json is byte-identical to v4 (the parent's tasks.json); reserve.json/reserve-v1.json unchanged.
4. B14: tree equal to T14's, sole parent T14, distinct from R14; the merge commit changes no file; B14 is an ancestor of HEAD.
5. The runner loads v5 with every old set (loadOldSets: v1..v4 plus reserve versions 3 and 4) and the calibration pin:
   chosenBarsOnDisk on the committed files gives set (a) via the B13 → (a) previous-base rule (S14-R5). Read
   evolve/runner/bench.ts, calibrate.ts as needed.
6. The test edit is right and nothing else in the suites pins v4 as the current set (the controller runs the suites; you
   don't run vitest; `node --test` on evolve/ files is fine).
7. Anti-gaming: no committed file in the range carries a rate, and no commit message or comment names a task id, task text,
   check name or per-task result.

## Report
Write the full report to .superpowers/sdd/2026-12-06-step14-plan/gl2-review.md: per check pass/fail with evidence (counts,
not ids), then findings as Critical / Important / Minor. Return only: verdict, counts of findings by severity, one line each
for Critical/Important. Do not commit, push, or change any file outside your report and the review/ scratch folder. Do not
dispatch subagents.
