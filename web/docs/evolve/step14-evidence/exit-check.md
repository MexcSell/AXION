# Step 14 exit-check evidence

Collected by the controller by hand, 2026-12-06 to 2026-12-10. Commands are named per section. Only counts and reasons
appear: no task id, task text, check name or per-task rate. Times are UTC.

## Check 1: tests per ruling (pass)

- **Go-live 1 (`fb1d9dbc`, staged as `97d372f4` after web-only agent merges):**
  - runner 850/850, Guard 319/319, bench and outcomes 122/122;
  - `server` and `web` type checks exit 0;
  - server vitest (test database, `--maxWorkers=4`): 5163 passed, 0 failed;
  - browser scripts: `api-evolve-population.mjs` and `api-evolve-strategy.mjs` pass;
  - before go-live 1: a whole-branch review and its fix wave, with a re-review (in the ledger).
- **Go-live 2 (`03443fdb`, staged as `88cc7774` after web-only agent merges):**
  - runner 850/850, Guard 319/319, bench and outcomes 122/122;
  - type checks exit 0;
  - server vitest: 5163 passed, 0 failed;
  - both browser scripts pass;
  - review: 0 Critical, 0 Important, 3 Minor (`gl2-review.md`). One minor was a comment, fixed in `9ca39776`.
- **Close (the binding calibration, `41b14163`, and the web-only agent merge `50111d4f`):**
  - every evolve test file (runner, Guard, bench, outcomes): 1291/1291;
  - `server` and `web` type checks exit 0;
  - server vitest: 5163 passed, 0 failed (details at the end of this file).
- **Where the tests named in design §5.1 live:** `reserve.test.ts`, `reselect.test.ts`, `bench.test.ts`,
  `population.test.ts`, `selfimprove.test.ts`, `calibrate.test.ts` and `cli.test.ts`.

## Check 2: the build (pass)

- Built only on a trial Guard (prefix `axion-t14t`), from T14 (`d429e464`).
- The build of record finished on 2026-12-06 at 20:53Z (4 h 14 min) with 55 qualifying tasks, 38 of them new (at least 10
  required).
- v4's tasks: 14 of 24 rebuilt and requalified (11 train, 3 holdout). The 10 that did not, by reason:
  - 7 now sit in a stack with later missions;
  - 1 sits in a stack and has a revert;
  - 1 revert does not apply;
  - 1 reverted tree's test failed.
- Reserve v2: 38 tasks on base R14 (`fe690691`, T14's tree). Reserve v1 is kept as `reserve-v1.json` (same blob).
- Trial leftovers removed at the close: no `axion-t14*` image or container remains, and the trial root and its temp
  directories are deleted.

## Check 3: screening (pass)

- 15 screen runs on R14, all `done`.
- 114 of 114 task results: 3 per reserve task, none under 3.
- 193.8 of 200 engineer-minutes, from 2026-12-06 23:53Z to 2026-12-07 08:30Z.
- 7 of the 38 reserve tasks observed varying.
- Source: `evolve_bench_runs` with purpose `screen` (read-only `psql`), and the runner's population line.

## Check 4: v5 (pass)

- `reselect.ts --next` output: "16 train (16 observed varying; v4 had 13; 7 replaced), 8 holdout (5 filled)".
  - Counts for v4's train tasks come from all 15 complete 16-task train runs on B13.
  - Counts for reserve tasks come from the screening.
- v5 is base B14 (`ca2daf17`), T14's tree merged `-s ours`.
- `tasks-v4.json` has the same blob as v4's `tasks.json`. v1..v4 and both reserves are forbidden to strategies.
- Trial proof on B14 (trial root, a v5 train task from the reserve, v5's drop list):
  - without the revert, Guard ok and the judge passes;
  - with it, Guard ok and the judge fails.
- The committed files carry no rate except `calibration.json`'s sorted rates. The scrubber finds nothing in this step's
  committed docs: the report, this file, the design, the plan, the ledger archive, the new STATE section, README.md and
  VERSION.md. Older STATE sections, already on `main`, carry 9 flagged lines from earlier steps; this step adds none.

## Check 5: live (pass)

| Go-live | Commit | Exit | Note |
|---|---|---|---|
| 1 | `97d372f4` | 0 | 2026-12-06 23:53Z, blue slot, 5164 checks, schema 74 |
| 2 | `88cc7774` | 0 | 2026-12-07 12:36Z, green slot, 5164 checks |

- Before each line, the controller checked four things:
  - the runner was idle or in a cycle;
  - evolve/main was read and merged, with live an ancestor;
  - the last live change had its outcome line;
  - the old tmux session was dealt with.
- R14 was present in the live repo before the first screening chunk.
- The one-off on v5 (2 A/A runs, 3 seed train runs, 1 seed holdout run) used 116.4 engineer-minutes, within the 180 cap:
  A/A 38.8, seed train 61.9, holdout 12.5, plus 3.2 for the holdout run stopped by the usage limit (D1).

## Check 6: the calibration (FAIL)

- **Data:** v5's first 16 complete 16-task train runs on B14:
  - 2 A/A runs, 2026-12-07 12:57Z to 14:22Z;
  - 3 seed runs, 14:43Z to 17:49Z;
  - 11 cycle runs, 2026-12-09 13:53Z to 2026-12-10 02:17Z.

  The gap between them is D1.
- **Files:**
  - `calibration.json` is rewritten from those runs: base B14, 16 runs, 16 sorted rates, 1.296 minutes a task;
  - `calibrate.ts`'s chooser ran with 100 000 draws and the fixed seed.

Results, A/A shape / re-judged shape (pass share in %; train minutes per cycle for "the same"):

| Set | −0.15 (≤2%) | the same (≤15%, ≤45 min) | +0.15 (≥50%) | +0.30 (≥60%) |
|---|---|---|---|---|
| (a) go 1, continue 1.5, pass2 2.5, pass3 1.67 | 0.2 / 0.1 | 2.9 / 1.9 (23.3 / 22.8 min) | **13.4 / 11.0** | **28.4 / 26.6** |
| (b) go 1, continue 1.5, pass2 3, pass3 2 | 0.1 / 0.0 | 1.1 / 0.7 (23.3 / 22.8) | **6.9 / 5.5** | **17.0 / 16.3** |
| (c) go 1, continue 2, pass2 3, pass3 2.33 | 0.0 / 0.0 | 0.4 / 0.2 (22.9 / 22.6) | **3.0 / 2.0** | **8.8 / 7.1** |
| (d) go 1.5, continue 2, pass2 3, pass3 2.33 | 0.0 / 0.0 | 0.4 / 0.2 (22.0 / 21.5) | **2.9 / 1.8** | **8.6 / 6.8** |
| (e) go 1, continue 1.5, pass2 2, pass3 1.5 | 0.4 / 0.1 | 4.4 / 2.2 (23.1 / 22.7) | **17.8 / 11.7** | **35.0 / 27.6** |

- Every set meets the false-pass bounds. No set meets the "+0.30" bound or the power bound on either shape.
- By the fixed rule, the chooser falls back to the S12-R7 pick over (a) to (d): among the sets within the 2% bound, the
  highest "+0.30". That is (a), the installed set, so there is no third go-live.
- Check 6 fails on both power and the "+0.30" bound.

## Check 7: measured (not a gate)

- Constant train tasks over the 16 runs: 10 of 16, all always solved (target 3 or fewer; v4 had 5). Over the first 8 runs:
  12 of 16.
- Disagreement:
  - same strategy 12.5%, over 1 pair only (the two A/A runs);
  - different strategies 11.7%, over 119 pairs;
  - luck alone (2p(1−p) from the rates) 11.0%.
- Run totals: observed variance 0.53, against 0.88 from luck alone. Solved per run ranged from 13 to 15 of 16.
- The same figures at 8 runs (A/A / re-judged, at (a)):
  - −0.15: 0.3 / 0.1;
  - the same: 2.4 / 1.5;
  - +0.15: 10.0 / 7.9;
  - +0.30: 23.5 / 21.5.
- Provisional against binding: the provisional calibration (screening counts) gave +0.15 about 62% at (a). On v5's own runs it
  gives 13.4% / 11.0%. The screened rates regressed toward "always solved", much more than step 13's did.

## Check 8: the loop kept shipping (pass)

- From go-live 1 on, 45 agent changes went live, and all 45 are measured `kept` in `/srv/axion-evolve/outcomes.jsonl`.
- Before staging or the close, each was read and merged into the step branch. All were web-only UI changes.
- One agent change was rejected and never went live.
- They went live during screening, the one-off and the cycles.

## Close: server vitest

At `50111d4f` (test database, `--maxWorkers=4`): 248 files passed, 1 skipped; 5163 tests passed, 37 skipped, 0 failed.
