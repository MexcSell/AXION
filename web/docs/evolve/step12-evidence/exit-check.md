# Step 12 exit-check evidence

Collected by the controller by hand on 2026-12-04 (commands named per section; counts and reasons only, no task id, no task
text, no check name).

## Check 1: tests per ruling

Suites at `cfafa809` (the v3 task set committed; the go-live commit `78c7ca60` adds only web-only agent merges, web type check
exit 0 after each): runner 798/798, Guard 319/319, bench and outcomes 84/84, `server` and `web` type checks exit 0, server vitest
(test database, `--maxWorkers=4`) 246 files passed, 1 skipped; 5145 tests passed, 37 skipped, 0 failed. Browser script
`api-evolve-population.mjs` on the api-e2e lane: all checks passed. The tests named in design §5.1:

- S12-R1 `checkNamesOf` (`build-tasks.test.ts`): a name missing from the request and from the shaped reverted tree's product
  files is listed; one in either, or used only at run time, is not; a helper-only name is listed (only product files count); every
  kind (data names, a valued data name, `#id`, the text kinds, a regex prefix of at least 2 words, `.class` in a selector string,
  `aria-label`, `getByTestId`, a new value of an existing data attribute); a decimal or a file name in a locator string is not a
  class; an unsafe name skips the task; the line in the mission text (`bench.test.ts`).
- S12-R2 stability: a judge failing on B in any of 3 runs becomes hidden; a revert whose failing tests differ between its 2 runs,
  or that fails once, is skipped; a Guard error is retried once.
- S12-R3/R4 selection: no v1/v2 train mission in holdout; near-constant v2 tasks out by mission set; 16 + 8; the order (hard
  first, then the seeded shuffle); a short build tops train up from train-only leftovers.
- S12-R5: v3 accepted wherever v2 is; every old set forbidden (a valued data name also forbids its bare attribute); a missing or
  unusable old set fails closed with a fixed reason (`selfimprove.test.ts`, `bench.test.ts`, `cli.test.ts`).
- S12-R6: the seeding order, at most 3 seeds, the 180-minute cap (`oneoff`/`population` tests).
- S12-R7: the bars `go 1, continue2 3/2, pass2 5/2, pass3 5/3`, the children labelled by shift, the bounds, `pickBars` and
  `chooseBars` (`calibrate.test.ts`); the bars from one source on the page and in the help (`api-evolve-population.mjs`).

## Check 2: the build (pass)

Built on a trial Guard only (root in the controller's scratch directory, docker prefix `axion-t12t`; the builder refuses the live
root), base B12 = `363189c6` (step 12 code + evolve/main `c35c8604`), 05:04Z to 09:25Z (4 h 21 min). Request texts read from the
live database read-only (125 missions; 0 secret values, 0 email addresses). Afterwards: 0 trial containers, networks or volumes;
the two trial image tags removed.

- **24 tasks: 16 train, 8 holdout** (target met; at least 12 + 6 required); 11 contain a hard mission.
- 58 tasks qualified; 1 left out as near-constant on v2; 34 left over (no room); every holdout task free of v1/v2 train missions.
- Stability: every judge check passed 3 of 3 runs on the base (0 hidden tests); every kept check failed in both reverted runs; no
  Guard error needed a retry.
- Skipped missions, with reasons (62): 48 no room in train or holdout, 7 the revert does not apply, 6 the reverted tree fails the
  build or type check, 1 near-constant.
- Names (S12-R1): 15 of 24 tasks have listed names, 33 names in all (13 texts, 9 valued data names, 8 data names, 3 `#id`);
  0 with a backtick or line break, 0 over 120 characters. 7 tasks also use names made at run time (not listable; recorded, not a
  gate). 6 tasks use a `.class` after a tag or class in a selector (unlisted by design).
- The 8 bare data attributes forbidden because of valued names are all feature-specific (none generic such as `data-testid`; each
  in at most 2 product files on B12): no exclusion needed.
- v2 moved unchanged to `tasks-v2.json` (same blob as B12's `tasks.json`).

## Check 3: go-live and the one-off

Before the line (17:50Z): evolve/main `80188a38` merged (live an ancestor of `78c7ca60`), the last live change (M-278) measured
(kept 17:17Z), not paused; the old tmux session closed by the line. golive (`/srv/axion-evolve/golive-78c7ca601151.log`): paused
17:51:39Z; idle after 1 s; live unchanged; stopped; installed `78c7ca60`; deployed (image `78c7ca601151-20261204T175144Z`);
started; resumed its own pause 18:03:03Z; "done … (exit 0)".

The one-off (pass; runner history, `axion-evolve population`), each run in an idle tick after the missions:

| Run | Purpose | Strategy | Result | Engineer seconds |
|---|---|---|---|---|
| 18:23–19:05Z | A/A, train | v1 (active) | 12/16 | 1425 |
| 19:07–19:49Z | A/A, train | v1 | 10/16 | 1390 |
| 19:51–20:37Z | seed, train | v23 | 12/16 | 1691 |
| 21:01–21:45Z | seed, train | v18 | 12/16 | 1526 |
| 22:12–22:58Z | seed, train | v14 | 14/16 | 1591 |
| 23:00–23:23Z | holdout | v1 | 6/8 | 829 |

Margin M = 4 (6 of 16 train tasks flipped between the A/A runs). The seeds were the v2 base's three best non-active pool members
(S12-R6). 23:23:18Z "the one-off work is done: the margin is 4, the pool holds 4 strategies". One-off engineer time 8452 s =
**141 min, under the 180 cap**.

After it: the re-judge took seed v14 (14 vs 11) through the repeat subset (4/7, 3/7) and refused it at 00:06Z (mean 12.3 over 3 vs
11.0, +1.67 needed); it then ended at its budget (25.6 of 60 engineer-minutes used; a member reserves 45), so v18 and v23 were
not re-judged (see Notes, M5).

## Check 4: the calibration (pass, the install bars stay)

`evolve/bench/calibration.json` rewritten by the controller from the **8 complete train runs on B12** (the one-off's 5 and the
first 3 cycles' full runs: v27 9/16, v28 12/16, v29 10/16; repeat and re-judge runs on a subset are not complete runs): sorted
rates `0, .125, .25, .375, .5, .75, .75, .75, .875, 1 ×7`, 1.64 engineer-minutes per task, no ids. `node
evolve/runner/calibrate.ts` (100 000 draws, seed 20261203), install bars go +1, continue2 +1.5, pass2 +2.5, pass3 +1.67:

| Child | Bound | Active A/A | Active re-judged |
|---|---|---|---|
| −0.15 per task | passes ≤ 2% | 0.6% | 0.2% |
| the same | passes ≤ 15% | 6.8% | 4.7% |
| the same | train minutes ≤ 45 | 31.6 | 30.8 |
| +0.15 per task | (information) | 32.6% | 30.2% |
| +0.30 per task | passes ≥ 60% | 66.0% | 67.7% |

`chooseBars`: set (a), the install's; every bound met. No second go-live. The one-task view beside it (each of the 8 varying rates
moves by k/8, whatever the set's size): one task worse passes 0.8% / 0.4%, the same 6.8% / 4.7%, one task better 26.8% / 24.2%,
two tasks better 58.2% / 59.5%. The test pins were re-derived from the module's output (runner 798/798).

Measured train minutes of the first 3 cycles: 28.7 (v27, refused after run 1), 40.6 (v28, run 1 and the repeat subset, refused
after run 2: 11.5 vs 11.0), 26.3 (v29, refused after run 1).

## Check 5: measured and reported (not gates)

Over the same 8 complete train runs (the controller's script over runner history; aggregates only):

- **Disagreement:** same strategy 37.5% (1 pair: the two A/A runs), different strategies 20.1% (27 pairs). v2: 32.0% / 31.5%. On v3 the
  one same-strategy pair disagrees more than different strategies do: no separation of strategies is shown; one pair is too few
  to conclude either way.
- **Constant tasks:** 8 of 16 train tasks gave the same result in all 8 runs (7 always solved, 1 never). 8 vary.
- **Spread of run totals:** 12, 10, 12, 12, 14, 9, 12, 10; variance 2.23 against 1.45 predicted by luck alone (each task at its own
  rate, every run alike); with 8 runs that ratio is within luck (about p = 0.15, 7 degrees of freedom).

## Check 6: the loop kept shipping (pass)

Live and kept after the go-live, during the one-off and the first cycles: M-280 (18:22Z), M-281 (20:59Z), M-282 (22:11Z, second
attempt), M-283 (00:41Z, after a retry), M-284 (01:54Z). The 3 cycles refused their children; the pool is full (5).

## Notes

- M5 (parked, seen live): the re-judge budget (60 engineer-minutes, a member reserves 45) was not re-sized for 16 train tasks: one
  re-judge (26 min) used it up and two seeds stay un-re-judged on B12.
- The runner trims `runner-history.jsonl` (by design); the controller kept its own copy of the lines after go-live for this file.
- The e2e lane needed one row reset (an earlier e2e run left 20 cycles a day in the throw-away database, which the step 9 down
  migration refuses to narrow by design); parked.
