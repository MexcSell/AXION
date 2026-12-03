# Task 3 review (aa110558..2cad46e6, web side of "0 = no limit")

### Spec Compliance
- ✅ Limit fields: min={0} (EvolutionSettings.tsx limit input), limitErrors accepts 0 or [EVOLVE_LIMIT_MINS..limits[k].max], message "<Label> must be a whole number: 0 (no limit) or <min> to <max>." (exact per-key values pinned by tests: 1-48, 10-45, 5-30, 1-2).
- ✅ Cycles per day: number field 0..20 (BenchForm), no 21 segments, hint "0 = no limit: back to back", toast "Benchmark cycles: no limit" for 0 (benchSavedText).
- ✅ Bench minutes per week: benchWeeklyMinutes, 0 or 60..10080, hint "0 = no limit", sends only changed numbers; default 240 comes from stored settings.
- ✅ RunnerCard: ofLimit gives "N (no limit)" for limit 0 for both fields that use a limit (rollbacks, changes today); "of 0"/"of no limit" never rendered. Grep of web/src found no other place that shows a limit value.
- ✅ Help: "only stricter / never higher / at most 2" gone; says 0 = no limit, the ceiling does not apply to 0, what each 0 switches off (S9-R2 incl. the reworded wall/engineer 4 h hang guard per S9-R4b, weekly 0 = no reserve either, cycles 0 = back to back), the lowest non-zero values, defaults 1 / 240.
- ✅ Hints "(4 h at most)" for time per change and engineer time agree with the reworded S9-R2 + S9-R4b (the report's "R2 vs R4b disagree" worry is resolved by the rewording).
- ⚠️ Deviation, judged acceptable: Limits panel sub-title is "0 = no limit, else up to the ceiling" instead of the brief's "0 means no limit; any other number stays within the ceiling". The committed code has the SHORT text. evo-normal.png (taken with it) shows it fully, no ellipsis. evo-zero.png shows the OLD long text cut ("0 means no limit; any other numb…"): it was taken before the shortening and is stale, not a defect in the committed code. Binding "no ellipsis" rule wins over the brief's wording; the full rule is in the help. Retake evo-zero.png if it is kept as evidence.
- ⚠️ Deviation: hints sit on the label line, not "under" the field (brief says under). Justified: 43 px overflow otherwise; evo-normal.png shows no overflow (columns end ~867 of 900). The "Rollbacks in a row before pause" hint wraps to its own line, still fits.
- ⚠️ Cannot verify from diff: web/scripts/api-evolve-strategy.mjs change is unrun (needs e2e server); the getByLabel('Benchmark cycles per day') matches the new <label htmlFor> and nothing else in the diff, so it looks right. The "4 h at most" text depends on Task 2 shipping HANG_GUARD_MS.
- ⚠️ Screenshots were taken with a mocked API ("Reconnecting" shell); layout evidence only. Stored-0 layout was measured by the implementer (overflow 0) but its screenshot predates the sub-title change; the shorter sub-title cannot make it larger.

### Strengths
- Validation is exact: 0 or [min..max] per field, constants taken from EVOLVE_LIMIT_MINS / EVOLVE_BENCH_* rather than hard-coded; tests loop over every key at min-1, min, max, max+1, -1, 0.
- Tests assert rendered markup and exact message strings, the "never of 0 / of no limit" rule, and patch behaviour for 0 (changed to 0, unchanged 0, 0 back to a number).
- Old SelfImprove Segmented removed cleanly, stale e2e assertion updated, no dead import left.
- Plain-words copy; `ofLimit` is small and exported for testing.

### Issues

#### Critical
none.

#### Important
- EvolutionSettings.tsx:~357-373 (BenchForm) and ~333-338 (benchPatch): BenchForm is a near-verbatim copy of LimitsForm (field row markup, Save/Revert block, submit handler) and benchPatch is a verbatim copy of limitsPatch's loop over a different key list. The copy already diverged into a bug: BenchForm's Revert is `disabled={!changed || !!busy}` while LimitsForm uses `!changed && !bad ? true : !!busy`. Scenario: the admin clears the "Benchmark cycles per day" box (or types a non-number, which a number input reports as ''); benchErrors shows the error, Save is disabled, and benchPatch ignores '' so changed=false, so Revert is disabled too: the form is stuck in an error state with no Revert (the user must retype). Fix: use the LimitsForm Revert condition (`!changed && !bad`) and ideally share one patch helper / field-row component (`patchOf(keys, value, draft)`); a test for "empty draft: Revert enabled" would have caught it.

#### Minor
- EvolutionSettings.tsx HINTS.rollbacksToPause: "0 = never pauses itself" is the one field whose 0 is not labelled "no limit", against the owner's binding "0 shown as 'no limit' everywhere a limit is shown" (and the brief's "0 = no limit" hint). Suggest "0 = no limit: never pauses itself"; the tests that count "0 = no limit" occurrences (3 for the Limits form) would then become 4.
- evolve-loop.ts selfimprove `why`: "0 means no limit, so cycles run back to back while the switch is on; the switch is the only way to stop them" is wrong while benchWeeklyMinutes is non-zero (default 240) or the loop is paused; the next sentences correct it partly. Reword to "...the weekly minutes and the switch are what stop them".
- BenchForm key `${cycles}-${weekly}` (EvolutionSettingsTab.tsx:32): any poll that changes either stored number from elsewhere remounts the form and drops an in-progress draft in the other field; low impact.
- Test at evolve3-web-parts.test.ts:85 (`String(min - 1 || 0)` with a boolean expectation `toBe(min - 1 === 0)`) is hard to read; split the min=1 case out.
- evo-zero.png is stale (see above); retake if it is evidence for the controller.

### Assessment
**Task quality:** Needs fixes (one Important: BenchForm Revert stuck-disabled bug / duplicated form logic; otherwise spec-compliant)

**Reasoning:** All required behaviours (0 handling, exact ranges, new field, no-limit text, help rewrite, one-screen fit per evo-normal.png) are implemented and tested; the committed sub-title is the short one and fits without an ellipsis. The cloned BenchForm lost LimitsForm's Revert-when-invalid rule, which is a small but real behavioural bug.
