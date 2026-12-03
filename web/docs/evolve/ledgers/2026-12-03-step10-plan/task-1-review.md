### Spec Compliance
- ✅ Spec compliant. SEQUENTIAL = { go: 1/2, pass2: 2, continue2: 1, pass3: 4/3 } (calibrate.ts:152); barText exported and used by population.ts (run-1 reasons) and cli.ts (judge line); the CLI line matches the brief's text exactly; the re-judge qualification (population.ts:462, sequentialStep(1, d1)) reads the constant with no change (S10-R3); help text says "at least half a task" and gains the S10-R1 sentence; simulate/calibrationTable gain `active`, default 'aa'; the script prints both tables; 'rejudged' uses the same repeatSubset the runner uses, on the active's own first run, with known = rates x runs; the other bars are untouched; draws/seed unchanged. No task id, per-task result or repeat subset appears in any text or doc (test fixtures t20x are fake ids in tests only). I grepped runner/web/shared for leftover run-1 "+1 to continue" / "at least 1 task" texts: none remain.
- Deviation, accepted: the test pins rejudged 76.4 / 37.8 where the brief said 76.3 / 37.9. The controller's follow-up commit 66778f4e already moved the design table to the module's output (76.4 / 37.8; 39.9, 29.0, 53.6), so brief, design and test now agree. The cause (the scratch run's draw order differing from the module) is not explained; the committed module is the stated one source of truth.
- ⚠️ Cannot verify from diff: that the 736-test runner suite and tsc pass; the pinned calibration numbers (the 100 000-draw runs); that the stream order in 'rejudged' (active drawn first, as in 'aa') is what the design intended.

### Strengths
- The rejudged shape is a faithful live model: first full run, then two runs on the same repeatSubset, mean per task = share over the runs that included it (calibrate.ts:216-222). The 'aa' path is byte-identical in draw order, so the old table is unchanged (design row 74.1 / 38.1 reproduced).
- Tests pin real behaviour at the boundary (1/3 refuse, 1/2 and 2/3 continue, -1/3 refuse) and pin both shapes' bounds and one-decimal numbers. The old 'bounds hold' test was split, not weakened.
- The new selfimprove test (selfimprove.test.ts, "step 10 (S10-R2)") drives a real run-1 lead of exactly 0.5 through the cycle to a repeat run on the right subset, then the sub-bar case to the "+0.5 needed" refusal, and it asserts which tasks the repeat run covers. The old fixtures all have integer active means, so this is the case that was missing.
- The rejudgeQueue expectation was extended (v3 now qualifies at d1 = 0.5, last), not weakened, with a comment citing S10-R3.
- Comparing in sixths keeps 1/2 exact (3 sixths).

### Issues
#### Critical (Must Fix)
None.
#### Important (Should Fix)
None.
#### Minor (Nice to Have)
- population.ts:408,410 and cli.ts:383: the run-2 texts "+2 / +1 to continue / +4/3" are still typed literals, and cli.ts builds pass2/continue2 from SEQUENTIAL but not pass3. Not required (only run 1 moved; the brief keeps "+4/3" literal), but one constant change to any other bar would leave stale text. Consider barText for the run-2 reasons later.
- calibrate.ts:210: `known` is rebuilt as a closure on every draw although it is draw-invariant; hoist it above the loop (harmless, tiny perf and clarity).
- No test uses the 3-run active mean (7 1/3: solved 8 continue, solved 7 refuse) literally; sequentialStep(1, 2/3) and (1, -1/3) cover the same arithmetic, so this is optional.
- The design/plan commit in this range (ce060aec) adds S10-R7/R8 and a Task 2 amendment; it was read as context only.

### Assessment
**Task quality:** Approved
**Reasoning:** The run-1 bar, the live-shaped calibration, the texts built from SEQUENTIAL and the re-judge qualification all match the design rulings. The tests assert real boundary behaviour and no assertion was weakened. Only minor cosmetic points remain.
