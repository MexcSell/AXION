# Step 12 final fix wave (from the whole-branch review of 0b738505..34ef8770)

Fix all of these in one pass. Synthetic fixtures only (never ids or texts from evolve/bench/*.json). Commit by path, one or a few commits titled `evolve(12): final fix wave: …`.

## Important
I1. selfimprove.ts `forbiddenOf` (~331) / `forbiddenPatterns` (~359): a valued check name `data-x="v"` is forbidden only as the whole string. For each name matching `^(data-[a-z0-9-]+)=`, also forbid the bare attribute `data-x`. Tests: guidance with "a data-x attribute" refused; `data-x='v'` refused; a tree line `data-x={…}` scrubbed.

I2. Controller ruling: add the missing kinds to `checkNamesOf` (build-tasks.ts, S12-R1), each listed when absent from the shaped reverted tree's product files and from the request:
  - `.class` names inside selector strings of `locator(`, `querySelector(`, `querySelectorAll(`, `waitForSelector(`, `$(`, `$$(` (pattern `\.([A-Za-z_][\w-]*)` within the string; not when preceded by a word character or digit, e.g. `1.5`, `file.mjs`); listed as `.class`; the tree/request search uses the bare class name (product code writes `className="foo-bar"`).
  - `[aria-label="…"]` / `[aria-label='…']` in selector strings: listed as the label text (searched as that text).
  - `getByTestId('x')`: listed as `data-testid="x"` (searched as the plain string `x`).
  - `[data-x="v"]` where `data-x` EXISTS in the tree but none of `data-x="v"`, `data-x='v'`, or the quoted value `"v"` / `'v'` occurs in the product files → list `data-x="v"`.
  - A builder count line (counts only, stdout and the returned summary): tasks with names, tasks with dynamic names.
  Tests for each kind (listed when new; not listed when in the tree or the request; a decimal or a file name inside a locator string is not a class).

## Minor, fix now
M1. cli.ts ~373: `axion-evolve population` calls `parseTaskSet` unguarded; catch and print the fixed `TASK_SET_UNUSABLE` text (exit code as other CLI read failures). Test with a planted id that never appears in stdout/stderr.
M2. evolve/runner/bench.test.ts (~540-593) and web/docs/evolve/2026-12-04-step12-plan.md (~47, ~75) use a real UI phrase ("[a real UI phrase]"): replace it with a synthetic phrase (e.g. "Feed not synced") in both.
M3. build-tasks.ts selectV3 (~79-84) and the skip reason (~434): on a short build (fewer than train+holdout qualify), top train up from train-only leftovers to at most `train`; give the short case its own reason ("left out: no room in train or holdout"); add an optional CLI `--qualified-out <file>` (with `--version 3`) that writes every qualifying task (full objects, before selection) so a re-selection needs no new Guard runs (a controller scratch file, never committed). Tests.
M4. calibrate.test.ts ~37: drop the hard pin of CALIBRATION_HOLDOUT_TASKS = 8 (the file pin ~131 stays).
T5-1. selfimprove.test.ts `active_changed` test (~2718): restore the "resume a re-judge with a run against the changed active" path with numbers that reach a run under the new bars (suggestion: v1's seed solves 5 tasks, run 2 → 4.5 over 2 passes against 2.0; against the new active's 3.0 that is d 1.5 = continue2, so run 3 follows).
T5-2. The anti-gaming sweep (selfimprove.test.ts ~2349/2368): include a re-judge that promotes after run 2.
T5-4. calibrate.test.ts ~241: the fallback test asserts which index chooseBars picked.
T6. web/src/help/pages/evolve-loop.ts: "by at least +1 task" reads awkwardly; use natural wording built from the constant (no typed value), e.g. "lead the active's mean by at least ${BAR.go}".

## Verify
Runner suite, bench suite, `cd web && npx tsc --noEmit -p .`, `cd server && npx tsc --noEmit -p .` (link node_modules temporarily from /home/luca/AXION/<pkg>/node_modules if missing, unlink after). No server vitest. Write a fix report with commands and outputs.
