# Step 14 final fix wave: re-review (5f41ca63..c52a4d1d)

Suites rerun: bench 81/81 pass, runner 849/849 pass. No files changed; no bench JSON read.

1. I1, nextShips: ADDRESSED. reselect.ts:~108-112 (`NEXT_MIN_VARYING = 14`, `ov >= Math.min(14, train) || ov > prevOv`);
   at the default train (TRAIN = 16, reselect.ts:19) it is exactly the brief's rule. The CLI prints counts and `ships: true|false`,
   exits 1 with a fixed no-id text on a refusal, and the write of --out now comes after the ship decision (mainNext). Tests
   (reselect.test.ts, "nextShips" test): 14v15 true, 13v12 true, 13v13 false, 13v14 false, plus 15/15, 0/0, small-train cases.
   CLI refusal test: code 1, 2 stdout lines, fixed err, --out ENOENT. The `min(14, train)` is a small deviation from the brief
   (no effect at train 16; flagged by the fixer).
2. T4 m3, one task per mission: ADDRESSED. selectNext checks every mission of train+holdout together and throws
   'a mission is in more than one task of the new set' (no id); tested with a shared mission plus a control.
3. Minor 3, --old completeness: ADDRESSED. checkOldComplete (called early in selectNext, so the CLI inherits it): one set per
   version 1..prev-1 (undefined = 1), two at each version >= 3, total count must match. For a v4 prev that is exactly
   {v1, v2, v3, reserve-v1 (version 3)}; each one missing in turn, [], and one extra all throw the fixed text; the CLI refusal
   is tested (exit 1, nothing written). The old tests were moved to synthetic oldFor(v) sets. Weak spot, by design ("keep it
   simple"): the rule counts versions, so two version-3 sets of any kind pass for the old reserve.
4. Fixture ids: ADDRESSED. t444->t944, t701->t947, t501->t951 (the two new step 14 payloads), t401->t941 (screen.test.ts
   RESERVE_V3). All added lines in 5f41ca63..c52a4d1d are 9xx. Remaining non-9xx hits in step 14 additions are the
   `t501` assertions about step 13's RESERVE13 (older fixture, left untouched as the brief allows); t401 at
   selfimprove.test.ts:2185/2198 is step 13 code.

New Critical/Important findings: none.

Ready for go-live 1: Yes
