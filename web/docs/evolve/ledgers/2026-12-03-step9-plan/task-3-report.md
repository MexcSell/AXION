# Task 3 report: web side of "0 = no limit" (branch evolve-step9-web, commit 2cad46e6)

Status: DONE_WITH_CONCERNS (concerns below are small).

## Implemented
- EvolutionSettings.tsx: limitErrors accepts 0 or EVOLVE_LIMIT_MINS[k]..max; message "<Label> must be a whole number: 0 (no limit) or <min> to <max>."; inputs `min={0}`; a plain hint beside each label ("0 = no limit", "0 = no limit (4 h at most)" for time per change / engineer time, "0 = never pauses itself" for rollbacks). New exported BenchForm + benchErrors/benchPatch/benchSavedText: "Benchmark cycles per day" (number field 0..20, hint "0 = no limit: back to back") and "Bench minutes per week" (0 or 60..10080, hint "0 = no limit"), one Save/Revert, sends only changed numbers.
- EvolutionSettingsTab.tsx: SelfImprove's 0..max Segmented replaced by BenchForm; toast "Benchmark cycles: no limit" for 0, "Benchmark cycles: N a day", "Bench minutes per week: no limit | N"; Limits sub-title "0 = no limit, else up to the ceiling" (the brief's longer wording was truncated by the panel header at 1440 wide; the full rule is in the help).
- Scorecard.tsx: exported `ofLimit(n, limit)`: "N of L", or "N (no limit)" when L is 0 (rollbacks in a row, changes today).
- help/pages/evolve-loop.ts: settings.evolution, .limits, .selfimprove rewritten: "only stricter / never higher / at most 2" gone; says 0 = no limit, the ceiling does not apply to 0, what each 0 switches off (S9-R2), the 4-hour safety stop, bench minutes default 240, that raising cycles alone does not beat the weekly minutes.
- evolve.css: `.evo-limit-lh` (label + hint row), `.evo-limit-hint`.
- web/scripts/api-evolve-strategy.mjs: its stale "offers 0, 1 and 2 (radios)" assertion replaced by "number field value 1, minutes 240, no radio" (not run: needs the e2e server).

## Tests
- `cd server && npx vitest run --maxWorkers=4 test/evolve3-web-parts.test.ts` (DB env sourced at run time): 41/41 pass (was 31; +10 new: limit validation 0/min/max per key, stored-0 render, limitsPatch with 0, bench form render/validation/patch/toast text, ofLimit "N (no limit)"). Existing assertions updated to the new message ("whole number: 0 (no limit) or 1 to 48").
- `cd web && npx tsc --noEmit -p .`: clean.
- RED seen once on my own wrong expectations (limitsPatch, hint count) and fixed; no separate production RED run (UI strings written first, then tests).
- No other tests in web/ or server/test pin the old strings (grep).

## Screenshot / fit at 1440x900
No API e2e server was run (rules: no services). Instead I ran a throwaway vite dev server (ports 5197/5198, killed afterwards) and a Playwright script in the scratchpad that mocks /api/v1 (me, people, evolve/settings, strategies). Measured on Settings > Evolution: baseline (aa110558) main/fit-scroll overflow 0, columns bottom 842/657/717; mine overflow 0 with stored defaults and with all-zero values, columns 867/657/839. A first version with hints on their own line under each field overflowed by 43 px, so hints moved onto the label line. Screenshots (not committed): scratchpad evo-normal.png / evo-zero.png. The mock shell shows "Reconnecting", so this is a layout check, not a live-data check.

## Self-review / concerns
- The brief said "a hint under it"; I put the hint on the label line to keep one screen (otherwise 43 px overflow). The "Rollbacks in a row before pause" label is long, so its hint wraps to its own line (costs one line, still fits).
- The hints say "(4 h at most)" for wall and engineer minutes: this reflects S9-R4b (hang guard) and depends on Task 2 shipping HANG_GUARD_MS; S9-R2's text says "ended only by the owner or a restart", so the two spec sections disagree; I followed R4b. Controller: confirm.
- BenchForm is a separate form with its own Save, not part of the Limits Save.
- api-evolve-strategy.mjs change is unrun.
- Not touched: evolve/, server/src, shared/. Mock scripts' `limits` fixtures unchanged (shape unchanged).

## Fix round 1 (ffd229d1 evolve(9/T3): fix round 1: one number-fields form and patch helper for Limits and Bench (Revert never stuck), rollbacks hint says no limit, self-improvement help on what stops cycles)
- Important (BenchForm Revert stuck when a draft is empty/invalid, duplicated form logic) -> EvolutionSettings.tsx: one generic `NumberFieldsForm` and one `patchOf(keys, value, draft)`; LimitsForm and BenchForm are thin wrappers, limitsPatch/benchPatch wrap patchOf; Revert rule is the LimitsForm one (`!changed && !bad ? disabled : busy`); removed the unused draftOf. Covering test: "empty or invalid draft: the error shows and Revert is NOT disabled" (a stored 30 min opens invalid; static markup cannot type into the box, but this is the same bad && !changed state; also asserts the empty box gives an empty patch yet an error, and a clean form has Revert disabled).
- Minor (rollbacks hint) -> "0 = no limit: never pauses"; the limits-form test now expects four "0 = no limit".
- Minor (selfimprove help) -> "The switch turns cycles off, and the weekly minutes (when not 0) stop them for the rest of the week."
- Minor (hard-to-read min-1 test) -> split: min-1 asserted only when min > 1.
- Not changed: BenchForm remount key (low impact, noted by review).
- Screenshot retaken at 1440x900 with all-zero and with default values (mocked API, scratchpad evo-zero.png / evo-normal.png): sub-title "0 = no limit, else up to the ceiling" fully shown, no ellipsis; main overflow 0; columns end 867/657/839.
- Commands: `cd web && npx tsc --noEmit -p .` clean; `cd server && npx vitest run --maxWorkers=4 test/evolve3-web-parts.test.ts`: 42 passed (42).
