# Step 13 exit-check evidence

Collected by the controller by hand, 2026-12-05 and 2026-12-06. Commands are named per section. Only counts and reasons appear:
no task id, task text, check name or per-task rate.

## Check 1: tests per ruling (pass)

- **Go-live 1 (`455bba4a`):** the plan's suites, the whole-branch review and its fix wave are in the ledger.
- **Go-live 2 (`98ad1990`, then `faa3f88e`):**
  - At `98ad1990`: runner 838/838, Guard 319/319, bench and outcomes 100/100, `server` and `web` type checks exit 0, server
    vitest (test database, `--maxWorkers=4`) 5158 passed, 0 failed.
  - After the review's fix round (`923f9904`): runner 841/841.
  - `faa3f88e` adds only web-only agent merges: web type check exit 0.
  - Browser scripts: `api-evolve-population.mjs` all pass; `DATA_MODE=api node scripts/api-evolve-strategy.mjs` all pass.
- **Go-live 3 (`c7fea075`, then `32c80e9d`):**
  - At `c7fea075`: runner 841/841, Guard 319/319, bench and outcomes 100/100, `server` and `web` type checks exit 0, server
    vitest 5158 passed, 0 failed.
  - Browser scripts: both pass; the saturated note reads "+1.67".
  - Scoped review: spec met, 0 Critical, 0 Important; the bar boundaries were mutation-checked.
  - `32c80e9d` adds only web-only agent merges: web type check exit 0.
- **The tests named in design §5.1:**
  - the reserve transform and its fail-closed lifecycle;
  - the `screen` purpose and its exclusions, its order, chunking, the 200-minute cap and the population line;
  - the selection (shrinkage, varying first, ties, holdout byte-identical);
  - version 4 and the generalized old sets;
  - `runsPerRate`, the literal (a), set (e), `betterPass15` and the chooser's fallback order;
  - the re-judge constants 80 and 320, including a started member over the cap that is never cut.

  They live in `reserve.test.ts`, `reselect.test.ts`, `bench.test.ts`, `population.test.ts`, `selfimprove.test.ts`,
  `calibrate.test.ts` and `cli.test.ts`.

## Check 2: screening (pass)

- 13 screen runs, all `done`.
- 102 of 102 task results: 3 per reserve task, none under 3.
- 168 of 200 engineer-minutes.
- 11 of the 34 reserve tasks were observed varying.
- Source: `evolve_bench_runs` with purpose `screen` (read-only `psql`), and the runner's population line while screening was
  open.

## Check 3: v4 (pass)

- `reselect.ts` output: "16 train (16 observed varying; v3 had 9), 8 holdout".
- 11 train tasks came from the reserve and 5 from v3. 59 skipped entries, each with a reason.
- The holdout tasks and `dropTests` are byte-identical to v3's.
- `tasks-v3.json` has the same blob as v3's `tasks.json`.
- No rebuild: base B13 is B12's tree, merged with `-s ours`.
- Trial proof on a trial Guard (B13, a reserve task):
  - without the revert, Guard ok and the judge passes;
  - with it, Guard ok and the judge fails.
- The committed files carry no rate except `calibration.json`'s sorted rates. The runner's scrubber finds nothing in this
  step's committed docs: the report, this file, the design, the plan, the ledger archive and the new STATE section (0 lines;
  one ledger line naming two made-up test ids was reworded before commit).

## Check 4: live (pass)

| Go-live | Commit | Exit | Note |
|---|---|---|---|
| 1, first try | `4990d6d3` | 3 | Nothing installed: an agent change went live while it waited |
| 1 | `455bba4a` | 0 | 2026-12-05 09:18Z |
| 2 | `faa3f88e` | 0 | 19:47Z, blue slot, 5159 checks |
| 3, first try | `c7fea075` | 3 | Nothing changed: 7 agent changes had gone live since staging |
| 3 | `32c80e9d` | 0 | 2026-12-06 15:23Z, green slot, 5159 checks |

- Before each line, the controller checked four things:
  - the runner was idle or in a cycle;
  - evolve/main was read and merged, with live an ancestor;
  - the last live change had its outcome line;
  - the old tmux session was dealt with.
- R (`5630c7c9dd89`) was present in the live repo before the first screening chunk (09:19:51Z).
- The one-off on v4 (2 A/A runs, 3 seed train runs, 1 seed holdout run) used 145.7 engineer-minutes (A/A 50.6, seed 95.1),
  within the 180 cap.

## Check 5: the calibration (FAIL on power)

- **Data:** v4's first 8 complete 16-task train runs on B13: 2 A/A, 3 seed and 3 cycle runs, done between 2026-12-05 21:07 and
  2026-12-06 05:29 (local DB time).
- **Files:**
  - `calibration.json` is rewritten from those runs: base B13, 8 runs, 16 sorted rates, 1.644 minutes a task;
  - `calibrate.ts`'s chooser ran with 100 000 draws and the fixed seed.

Results, A/A shape / re-judged shape:

| Set | −0.15 (≤2%) | the same (≤15%, ≤45 min) | +0.15 (≥50%) | +0.30 (≥60%) |
|---|---|---|---|---|
| (a) go 1, continue 1.5, pass2 2.5, pass3 1.67 | 1.0 / 0.5 | 11.5 / 9.1 (34.6 / 33.9 min) | **46.8 / 45.5** | 84.3 / 86.1 |
| (b) go 1, continue 1.5, pass2 3, pass3 2 | 0.5 / 0.2 | 8.1 / 6.2 (35.1 / 34.3) | **39.8 / 38.7** | 79.6 / 83.3 |
| (c) go 1, continue 2, pass2 3, pass3 2.33 | 0.3 / 0.1 | 5.8 / 3.9 (34.1 / 33.3) | **32.3 / 29.9** | 73.1 / 75.6 |
| (d) go 1.5, continue 2, pass2 3, pass3 2.33 | 0.3 / 0.1 | 5.4 / 3.5 (32.3 / 30.9) | **31.0 / 28.1** | 71.4 / 73.1 |
| (e) go 1, continue 1.5, pass2 2, pass3 1.5 | 1.5 / 0.7 | 14.2 / 10.6 (33.7 / 33.2) | 50.8 / **47.2** | 86.1 / 86.8 |

- Every set meets step 12's error bounds. None meets the power bound on both shapes.
- Under S13-R5, the chooser takes the first set that meets every error bound: (a).
- The installed set was (b), so this was a different set, and go-live 3 installed (a). Check 5 still fails on power at (a).

## Check 6: measured (not a gate)

- Constant train tasks over the 8 runs: 5 of 16 (target 3 or fewer; v3 had 8 of 16).
- Disagreement:
  - same strategy 37.5%, over 1 pair only (the two A/A runs);
  - different strategies 34.5%, over 27 pairs;
  - luck alone (2p(1−p) from the rates) 30.3%.
- Run totals: observed variance 1.61, against 2.42 from luck alone. Solved per run ranged from 9 to 13 of 16.
- Provisional against binding:
  - the provisional calibration picked (b), with +0.15 passing about 58% on both shapes;
  - on v4's own runs, (b) gives 39.8% / 38.7%;
  - the screened rates regressed toward the middle, as the design expected.
- Screening counts: as in check 2.

## Check 7: the loop kept shipping (pass)

From go-live 1 on, 16 agent changes went live: M-289..M-302, M-304 and M-305.
- All 16 are measured `kept` in `/srv/axion-evolve/outcomes.jsonl`.
- Before staging, each was read and merged into the step branch (web-only UI changes).
- They went live during screening, the one-off and the first cycles.
