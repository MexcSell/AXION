# Go-live 2, bars: make the runner tests follow the install bars (b)

Worktree /home/luca/AXION-s13, branch evolve-step13. Work only in this worktree. Commit on this branch.

## Context

Evolution step 13, go-live 2 (design web/docs/evolve/2026-12-05-step13-design.md, rulings S13-R5 and S13-R8; read S13-R5).
The controller has already made these changes, uncommitted, in the working tree. Do not change them:

- `evolve/bench/tasks.json` is the new task set v4 (base B13 = 0619ffed3662…). v3 moved unchanged to `evolve/bench/tasks-v3.json` (staged `git mv`).
- `evolve/runner/calibrate.ts`: `SEQUENTIAL` is now set (b) of `BAR_SETS`: `{ go: 1, pass2: 3, continue2: 3 / 2, pass3: 2 }` (was (a): pass2 5/2, pass3 5/3).
- `shared/contracts/src/evolve-loop.ts`: `EVOLVE_SEQUENTIAL` mirrors it.
- `evolve/runner/calibrate.test.ts`: the constants test is updated for (b).

`evolve/bench/calibration.json` stays B12's file (the previous set's base; S13-R5 says it is rewritten only after 8 complete train runs
on B13). It was chosen under set (a), `BAR_SETS[0]`.

## The task

Run `cd evolve/runner && node --test --experimental-strip-types *.test.ts`. 15 tests fail. Make them pass without weakening what they test.

1. **Tests that evaluate the committed `calibration.json` at the install bars** (`boundsMet: every bound met at the install bars on
   calibration.json`, `chooseBars on calibration.json: …`, `the exit bounds hold at the install bars, active aa` / `active rejudged`).
   Ruling (controller): the committed file is checked at the bars it was chosen under. When the file's `benchBase` is the current
   set's (`tasks.json`'s) base, that is `SEQUENTIAL`; when it is the previous set's (`tasks-v<n-1>.json`), it is `BAR_SETS[0]` (set (a),
   which step 12 chose on B12). Implement this as one small helper in the test file (read both files, as the existing
   "the calibration is for the current task set or the previous one" test does), use it in these tests, and say so in each test's
   title or a comment. `chooseBars` on the file must then return the set the helper names. Do not loosen a bound, do not change
   `CALIBRATION_BOUNDS`, do not touch `calibration.json`.
2. **Scenario tests that encode the old bars' numbers** (sequentialStep run 2 / run 3, sequentialDecision reasons, the step 8 / step 12
   re-judge and cycle scenarios in selfimprove.test.ts, …). Change the scenario numbers so each test exercises the same path it
   did before at the new bars: "passes at the run-2 bar exactly" must still land exactly on `pass2` (now +3), the run-3 float-sum
   cases must still sit at `pass3` (now +2) and just under it, "a third run decides" must still need a third run, and so on. Where a
   test states a bar in text, build it with `barText(SEQUENTIAL.x)` (S12-R7: never typed). Where you can, derive scenario numbers
   from `SEQUENTIAL` so a later bar change breaks fewer tests, but only if the test stays easy to read; exact rational boundaries
   (thirds, halves) must stay exact.
3. Comments that name the old bars as the install's (e.g. "+2.5", "5/3" as the current bar) in the runner and in
   `server/src/cli/e2e-strategy-fixture.ts` (lines ~15 and ~34: say "the third-run bar, from the contract" instead of 5/3; its
   numbers still hold: 12 − 11 = 1 is under pass3 = 2). Do not edit any other server file.

## Rules

- Never print, log or put in a test name, comment or commit message a task id, task text, check name or per-task result from
  `evolve/bench/*.json` (anti-gaming rule). The tests use their own fixture ids; keep it that way.
- Do not run server tests (vitest) and do not set any database env. Run only the runner suite, and `cd web && npx tsc --noEmit -p .`
  and `cd server && npx tsc --noEmit -p .` (typecheck only).
- Do not dispatch subagents. Do not change product logic (no `.ts` outside tests except the comments in point 3).
- Do not stage or commit `evolve/bench/*` or `calibrate.ts`/contract changes separately: commit everything (the controller's
  uncommitted changes included) in one commit with the message
  `evolve(13): task set v4 on B13 and install bars (b) (S13-R3, S13-R5); tests follow the install bars`.
  Check `git status` first: the controller's changes are the v3 `git mv`, the new `evolve/bench/tasks.json`, calibrate.ts,
  calibrate.test.ts and the contract.

## Report

Write the full report to `/home/luca/AXION-s13/.superpowers/sdd/2026-12-05-step13-plan/gl2-bars-report.md`: per failing test, what you
changed and why the path it tests is unchanged; the final runner count; the tsc results; the commit sha. Return only: status
(DONE / DONE_WITH_CONCERNS / BLOCKED), the commit, a one-line test summary, and any concerns.
