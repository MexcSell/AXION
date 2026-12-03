# Task 3 re-review (fix round 1, 2cad46e6..ffd229d1)

1. BenchForm/LimitsForm duplication and stuck Revert: ADDRESSED. One `NumberFieldsForm` and one `patchOf` in EvolutionSettings.tsx; LimitsForm and BenchForm are thin wrappers; Revert is `disabled={!changed && !bad ? true : !!busy}`, so an empty/invalid draft (changed false, bad true) leaves Revert enabled. Test "empty or invalid draft..." in evolve3-web-parts.test.ts asserts Revert not disabled in the bad state, disabled when clean, empty box gives {} patch plus an error. Caveat (Minor): static markup cannot type an empty box; the test uses a stored invalid 30 as the same bad && !changed state.
2. Rollbacks hint: ADDRESSED. HINTS.rollbacksToPause = '0 = no limit: never pauses'; test expects four "0 = no limit". Visible in evo-zero.png.
3. Self-improvement help: ADDRESSED. evolve-loop.ts now says the switch turns cycles off and the weekly minutes (when not 0) stop them for the rest of the week; the "only way" claim is gone.
4. Screenshots: ADDRESSED. evo-zero.png and evo-normal.png at 1440x900: Limits sub-title "0 = no limit, else up to the ceiling" fully shown, no ellipsis, nothing cut at the bottom (Outcome checks ends ~865 of 900).

New breakage in the fix diff: None. Generic typing compiles (tsc clean per report); BenchForm only sends bench keys.
Out-of-scope: none.
Verdict: all findings addressed, no new Critical/Important.
