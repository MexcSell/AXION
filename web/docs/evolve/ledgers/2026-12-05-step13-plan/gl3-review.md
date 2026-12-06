# Review of c7fea075 (go-live 3 bars)

## Spec verdict: compliant (all binding constraints met)

- Install bars (a) from one source: SEQUENTIAL = { go 1, pass2 5/2, continue2 3/2, pass3 5/3 }; contract mirror equal; mirror pinned by the existing test.
- CALIBRATION_BOUNDS, BAR_SETS, chooseBars, calibration.json unchanged by the implementer. Diff outside tests is comment-only apart from the controller's two values.
- Committed-file tests assert boundsMet(FULL) empty at chosenBarsOnDisk (SEQUENTIAL) and chooseBars index 0; powerMet is only compared to c.failed, not asserted to pass.
- Full runner suite re-run: 841 / 841 pass. Working tree clean after my checks.
- Mutation checks (SEQUENTIAL edited, then restored, git diff clean): pass3 -> 11/6 fails 6 tests incl. "a third run decides", restart, population reasons; pass3 -> 3/2 fails the population sixth-under case and "a third run decides"; pass2 -> 8/3 and 7/3 fail the run-2 exact-bar tests (step 8, step 12 re-judge) and the population reasons. So each boundary is reached from both sides; no test became vacuous.
- Scenario arithmetic re-derived by hand: run-2 exact (4.5 over 2 vs 2.0 = 5/2), run-3 exact (11/3 over 3 vs 2.0 = 5/3), continue exact (3.5 vs 2.0), refused third run (10/3, d 4/3), population 8/7/43-6 vs 5.5. "A third run decides" still needs a third run (run 2 d 3/2 = continue).
- Bars in test titles/reasons built with barText(...) / P2 / P3; none typed.
- Stale text: git grep for "set (b)" / "(b) of" in evolve/runner, shared, server/src/cli: no hit calling (b) the install bars (remaining mentions are the list entry and "go-live 2 shipped (b)"). e2e-strategy-fixture.ts: 12 - 11 = 1 < 5/3 holds, not edited. server/test/evolve2-runner-bodies.test.ts:1006 (+2 under pass2 5/2, over pass3 5/3) still holds.
- Anti-gaming: the diff, comments and the commit message contain no task id, task text, check name or per-task result (fixture ids t201.. are the tests' own).

## Findings

### Critical: none
### Important: none

### Minor
1. evolve/runner/selfimprove.test.ts (step 8 "a third run decides", the bar assertion): it now asserts `[continue2, 6 * pass3]` against `[3.5 - 2, round(6 * (11/3 - 2))]`, while the run-2 tests assert `pass2 === 4.5 - 2` directly. Not a defect (an exact float compare would fail at 5/3; 6*pass3 === 10 pins it), only inconsistent. Failure scenario: none (mutation to 11/6 and 3/2 both caught).
2. evolve/runner/selfimprove.test.ts (same test, refused half): the refused run-3 case is a third under the bar, no longer a sixth under (the implementer says no sixth-under is reachable with that subset). The sixth-under case is still covered at the decision level in population.test.ts (7 - 5.5 = 3/2) and by calibrate.test.ts, so no gap. Concern 4 of the report is not a defect.
3. evolve/runner/calibrate.test.ts GOOD (concern 2): the sorted aggregate rates of calibration.json are typed in a test body, as B12's were. The brief's rule lists test names, comments and commit messages, not bodies, and the list is sorted with no ids, so it cannot be mapped to tasks. Not a violation; if the controller reads the rule as covering bodies, convert that test to a structural check (own file shape, runs 8, rates sorted, 16 entries, benchBase = tasks.json's).
4. Concern 3 (pinned one-decimal simulation outputs 1.0/11.5/34.6/84.3 and 0.5/9.1/33.9/86.1): real defect? No. Deterministic (fixed seed, 100 000 draws), same practice as step 12, margins to bounds are wide (11.5 vs 15, 1.0 vs 2). Only fragile if the simulator changes, which fails loudly by design.
5. Concern 1 (tool output of an over-broad grep): not in the commit; nothing to fix, controller informed by the report.

## Ready for go-live 3: Yes
