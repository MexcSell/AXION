# Go-live 3, bars: the runner tests follow the install bars (a) and the 8-run calibration on B13

Worktree /home/luca/AXION-s13, branch evolve-step13 (HEAD 7464bff8). Work only in this worktree. Commit on this branch.

## Context

Evolution step 13 (design web/docs/evolve/2026-12-05-step13-design.md; read S13-R5, especially "After 8 complete train runs on
B13"). Go-live 2 installed set (b) of `BAR_SETS` (index 1), chosen on a provisional calibration. The controller has now rewritten
`evolve/bench/calibration.json` from v4's first 8 complete train runs on B13 and run the chooser: no set meets the power bound on
both shapes, and the first set meeting every error bound (`boundsMet`) is (a), `BAR_SETS[0]`. S13-R5: a different set → a third
go-live with that set.

The controller has already made these changes, uncommitted, in the working tree. Do not change them:

- `evolve/runner/calibrate.ts`: `SEQUENTIAL` is set (a): `{ go: 1, pass2: 5 / 2, continue2: 3 / 2, pass3: 5 / 3 }`, and its doc
  comment says why.
- `shared/contracts/src/evolve-loop.ts`: `EVOLVE_SEQUENTIAL` mirrors it.
- `evolve/bench/calibration.json`: B13's file (its `benchBase` is now the current task set's base, so the `chosenBars` helper
  takes its current-base branch → `SEQUENTIAL`).

## The task

Run `cd evolve/runner && node --test --experimental-strip-types *.test.ts`. 10 tests fail (841 total). Make them pass without
weakening what they test.

1. **Constants / committed-file / chosenBars / exit-bounds tests** (calibrate.test.ts): update to (a) as the install bars and B13's
   file as the committed one.
   - The committed file's base is now the current set's (tasks.json's) base. Tests that pinned it to the previous set's base or to
     B12 must now pin the current base, read from the files as today; do not type a sha other than via the existing exported
     constants.
   - `chosenBars`' B12 previous-set branch (`B12_BASE` → `BAR_SETS[0]`) stays in the code and keeps its unit test with synthetic
     inputs; only what the real files resolve to changes.
   - The exit-bound tests must still assert step 12's bounds (`boundsMet` empty) at the bars the file was chosen under (now
     `SEQUENTIAL`), and `chooseBars` on the file must return index 0. Power (`powerMet`) stays reported by the controller, not
     asserted (S13-R5 "The tests"). Do not change `CALIBRATION_BOUNDS`, `BAR_SETS`, `chooseBars`, or `calibration.json`.
   - If the CLI (calibrate.ts ~320-350) prints a note for the previous-set case, leave it; it is simply not taken now.
2. **Scenario tests that encode (b)'s numbers** (sequentialStep run 3, sequentialDecision reasons, the step 8 and step 12 re-judge /
   cycle scenarios in selfimprove.test.ts, and any other): change the scenario numbers so each exercises the same path at (a):
   "passes at the run-2 bar exactly" lands exactly on `pass2` (+2.5), the run-3 float-sum cases sit exactly at `pass3` (5/3) and
   just under it, "a third run decides" still needs a third run, and so on. Exact rational boundaries (thirds, halves) stay exact.
   Bars in text are built with `barText(SEQUENTIAL.x)`, never typed. Where it stays readable, derive the numbers from `SEQUENTIAL`.
   Retitle tests whose titles state (b) or "+3"/"+2" as the install's.
3. **Comments** in the runner that name (b) or its numbers as the install's: update. `server/src/cli/e2e-strategy-fixture.ts`
   already says "the third-run bar, from the contract"; check its numbers still hold at pass3 5/3 (12 − 11 = 1 < 5/3) and do not
   edit it unless they don't. Do not edit any other server or web file.
4. `git grep -n -E "set \(b\)|\(b\) of" -- evolve shared server/src/cli` afterwards: no remaining text that calls (b) the install
   bars (texts that name (b) as go-live 2's or as a list entry are fine).

## Rules

- Never print, log or put in a test name, comment or commit message a task id, task text, check name, rate or per-task result from
  `evolve/bench/*.json` (anti-gaming rule). Tests use their own fixture ids. Do not print calibration.json's rates.
- Do not run server tests (vitest) and do not set any database env. Run only the runner suite,
  `cd web && npx tsc --noEmit -p .` and `cd server && npx tsc --noEmit -p .` (typecheck only).
- Do not dispatch subagents. Do not change product logic (no `.ts` outside tests except comments).
- Commit everything (the controller's uncommitted changes included) in one commit:
  `evolve(13): install bars (a) and the 8-run calibration on B13 (S13-R5, third go-live); tests follow the install bars`.
  Check `git status` first: the controller's changes are calibrate.ts, the contract and calibration.json.

## Report

Write the full report to `/home/luca/AXION-s13/.superpowers/sdd/2026-12-05-step13-plan/gl3-bars-report.md`: per failing test, what
you changed and why the path it tests is unchanged; the final runner count; both tsc results; the commit sha. Return only: status
(DONE / DONE_WITH_CONCERNS / BLOCKED), the commit, a one-line test summary, and any concerns.
