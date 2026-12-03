### Task 3: Web (Settings › Evolution, scorecard, help)

**Files:** `web/src/features/evolution/{EvolutionSettings,EvolutionSettingsTab,Scorecard}.tsx`, `web/src/help/pages/evolve-loop.ts`,
`server/test/evolve3-web-parts.test.ts` (and any web-part test that pins the old text).

- Each limit field: `min 0`, a hint "0 = no limit" under it, `limitErrors` message "a whole number: 0 (no limit) or <oldMin>
  to <max>"; the panel sub-title says "0 means no limit; any other number stays within the ceiling".
- Cycles per day: a number field 0..20 (not 21 segments), "0 = no limit"; toast "Benchmark cycles: no limit" for 0.
- New field "Bench minutes per week" (`benchWeeklyMinutes`), 0 or 60..10080, "0 = no limit", default 240.
- RunnerCard: "of no limit" never appears: show "N (no limit)" when the limit is 0.
- Help text: replace "only stricter / never higher" with the new rule; say what each 0 switches off (S9-R2).
- [ ] Tests: web-parts tests for the new messages and the new field; screenshot at 1440×900 shows the tab on one screen.
- [ ] `tsc` web clean; commit.

