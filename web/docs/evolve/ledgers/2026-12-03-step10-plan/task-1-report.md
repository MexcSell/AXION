# Task 1 report: run-1 bar 1/2, live-shaped calibration (S10-R2, R2b, R3, R4)

## Changes per file
- evolve/runner/calibrate.ts: `SEQUENTIAL.go` 1 -> 1/2; `barText(x)` ("+0.5", "+1", "+2", "+1.33"); `SimActive = 'aa' | 'rejudged'`;
  `simulate(..., { active })` (default 'aa'); 'rejudged' = first full run, then two runs over `repeatSubset` (known = rates x runs,
  first = the active's own first run), mean per task = share over the runs that included it; the active is drawn first each draw (same
  place in the stream as the A/A draw); `calibrationTable(cal, { active })`; the script prints both tables.
- evolve/runner/population.ts: `sequentialDecision` run-1 texts built from `barText(SEQUENTIAL.go)`.
- evolve/runner/cli.ts: judge line built from `barText(SEQUENTIAL.go / pass2 / continue2)`; "+4/3" stays literal (barText gives +1.33).
- web/src/help/pages/evolve-loop.ts: "at least half a task"; added "A child that beats the weakest member under 3 days old by at least one task takes its place."
- The re-judge (population.ts, `sequentialStep(1, d1)`) untouched; it follows the constant (S10-R3).

## Calibration (this module, 100 000 draws, seed 20261203, base b9d4418130c2, 14 train tasks, go 1/2)
Active: two full runs (A/A)
| child | passes | needs run 2 | needs run 3 | train min | cycle min |
| 1 task worse | 1.7% | 18.4% | 4.6% | 25.6 | 25.8 |
| the same | 12.5% | 43.5% | 17.0% | 30.0 | 31.2 |
| 1 task better | 41.0% | 71.5% | 28.4% | 34.5 | 38.5 |
| 2 tasks better | 74.1% | 90.0% | 25.6% | 36.3 | 43.6 |
| solves 1 nobody solved | 31.2% | 64.1% | 24.8% | 34.5 | 37.6 |
| solves 2 nobody solved | 54.1% | 80.2% | 25.6% | 38.1 | 43.4 |

Active: one full run + two repeat runs on the subset (as on live)
| child | passes | needs run 2 | needs run 3 | train min | cycle min |
| 1 task worse | 0.9% | 12.4% | 2.5% | 24.7 | 24.8 |
| the same | 9.8% | 36.3% | 13.5% | 28.7 | 29.7 |
| 1 task better | 39.9% | 66.3% | 29.3% | 34.0 | 37.9 |
| 2 tasks better | 76.4% | 88.2% | 29.0% | 36.5 | 44.0 |
| solves 1 nobody solved | 29.0% | 58.2% | 24.0% | 33.6 | 36.5 |
| solves 2 nobody solved | 53.6% | 76.7% | 27.0% | 37.8 | 43.1 |

Bounds: aa worse 1.7% (<=2), +2 74.1% (>=60), max train 38.1 (<=40). rejudged worse 0.9%, +2 76.4%, max train 37.8. Both pass.
Differences from the design table (rejudged, go 1/2): 2-better 76.4 (design 76.3), 1-better 39.9 (40.0), solves-1 29.0 (28.7), solves-2 53.6 (53.4), max train 37.8 (37.9). The aa shape matches the design exactly. Pinned in tests: aa 1.7/74.1/38.1, rejudged 0.9/76.4/37.8.

## Tests whose expectation changed
- calibrate.test.ts: SEQUENTIAL deep-equal (go 1/2); run-1 step cases (1/3 refuse, 1/2 and 2/3 continue, -1/3 refuse); new barText test; exit-bounds test now per shape with pinned one-decimal numbers; new default-shape/determinism test.
- population.test.ts `sequentialDecision reasons`: run-1 texts "+1" -> "+0.5" (text only, same steps).
- population.test.ts `rejudgeQueue (S8-R11)`: v3 (mean 6 vs 5.5, d1 = 0.5 exactly) now qualifies and is last in the queue. Right under S10-R3 (d1 >= go); assertion extended, not weakened.
- cli.test.ts (line ~752): judge line "+0.5 to continue after run 1".
- selfimprove.test.ts `refused after run 1` (renamed "under +0.5 (S10-R2)"): child 1 vs active 2.0 is still refused (lead -1); only the reason text changed.
- No existing selfimprove/population/cli fixture had a run-1 lead in [1/2, 1) apart from the rejudgeQueue one (the SEQ fixtures have an integer active mean 2.0, so leads are integers).
- New: selfimprove.test.ts "step 10 (S10-R2): a run-1 lead of exactly half a task continues to a repeat run" (active mean 2.5; child lead 0.5 gets a repeat run on the subset, then refused at -0.5 after run 2; a -0.5 lead is refused after run 1 with the "+0.5 needed" text).

## Results
- Runner suite: 736 tests, 736 pass, 0 fail.
- Web `tsc --noEmit -p .` -> 0 (worktree has no node_modules; ran the main checkout's tsc via a temporary symlink, removed).
