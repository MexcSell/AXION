### Task 6: web, switches, chip, line, Chat quality (wave 2, after T5)

**Files:**
- `web/src/features/evolution/Outcome.tsx` (new, pure parts like `Attack.tsx`): `OutcomeChip` (kept green, reverted amber, error/skipped grey; tooltip and detail show the deciding numbers; "revert waiting for your approval" when `revert.state === 'needs_owner'`, S6-R14), `outcomesLine`
- `ChatQuality.tsx` (new): a 14-day score sparkline, the last run's 9 answers with scores, a `?` help
- `EvolutionSettingsTab.tsx`: two switches, each with a `?`
- `Scorecard.tsx`: the chip in `ChangesList`, the line in `ScorecardView`, labelled "from recent runner history" only if a count comes from history
- `EvolvePage.tsx`: the third tab
- `web/src/config/nav.ts:46`: `evolve: ['Scorecard', 'Changes', 'Chat quality']`, so the Scorecard tab keeps fitting 1440×900 with the Strategy section
- `web/src/help/pages/evolve-loop.ts`: `settings.evolution.outcome`, `settings.evolution.chatcheck`, `evolve.outcomes`, `evolve.chatquality`
- `web/scripts/api-evolve-outcomes.mjs`: uses T5's fixture

- [ ] **Browser script:**
  - both switches persist after a reload; a failed save shows `role=alert` with Retry;
  - the line renders from seeded counts;
  - each chip renders, including "revert waiting for your approval";
  - the Chat quality tab shows the series and 9 answers;
  - every tab fits 1440×900; an older status shows no line and no tab content;
  - a failed load shows `LiveStatus kind="error"` with a Retry click that re-reads.
- [ ] Web tsc and `node --check`. Commit `feat(evolve/6/web): outcome switches, chips, line and Chat quality`.

**Implements:** §4.7 (UI), S6-R14 (UI text).


---
## From the plan: Global constraints

- **Inherited:** every constraint in `/home/luca/AXION-evolve/.superpowers/sdd/2026-11-29-step4-plan/global.md` and the step 5 plan's Global Constraints. Test objects use the prefix `axion-t6-`. No test touches real Docker, `/srv` or a real Guard.
- **Measure names:**
  - Every Docker object of a run is `<p>-measure-<8hex>` plus a suffix: `-nb`, `-nc` (networks), `-pgb`, `-pgc`, `-appb`, `-appc`, `-hash`, `-jour`, `-pers`.
  - `sweepLeftovers` removes them, after `network disconnect -f <net> <egress>`.
- **No build in measure.** It uses only kept app images and cached `<p>-build:browsers-*` / `deps-*` images.
- **Defaults:** both switches are off (S6-R7). Migration **0069** only adds the two boolean columns.
- **Caps (`OUTCOME_LIMITS` in `evolve/runner/config.ts`):**
  - `personaAbPerDay: 4`, `answerMs: 90_000`, `brakeWindow: 8`, `brakeMax: 4`, `guardBusyMaxMs: 30 min`;
  - `slowRatio: 1.3`, `slowMinMs: 300`, `brokenCandFails: 2`, `consoleRuns: 2`, `consoleExtra: 2`, `chatDrop: 1.0`;
  - `chatAlertScore: 3.0`, `chatAlertFails: 3`, `seriesDays: 30`, `countDays: 7`.
  - `OUTCOME_FLOOR` holds the design values. A test pins every limit at or above its floor (S6-R13: raise only).
- **Rollout (C6 pattern from step 5):** the runner sends `outcome`, `chat-alert`, `--by-system`, the status fields and the settings keys only when `config` reports `outcomeEnabled` as a boolean. An older image's strict schemas never see them.

## What Task 5 ACTUALLY built (binding; it overrides the plan text where they differ)
- Ruling T5-N1: the change DTO's outcome record is `EvolveChangeDto.outcomeCheck: EvolveOutcomeRecord | null`, NOT `outcome` (that name was already the row's end-state string). `EvolveInfo.outcome?` (the mission record) keeps its name. `revert` is `{mission, by: 'outcome'|'thumbs'|null, state: string|null}`; state 'needs_owner' means "a revert is waiting for your approval" (S6-R14).
- `last.score` in the chat status may be null; outcome `numbers` never contain null.
- The settings keys are `outcomeEnabled` and `chatCheckEnabled` (defaults false). The status has `outcomes?: {kept, reverted, error, skipped, sinceDays: 7}` and `chat?: {series: {day, score|null, failed}[], last: {...} | null}`. Read shared/contracts/src/evolve-loop.ts for the exact types.
- The e2e fixture is server/src/cli/e2e-outcome-fixture.ts (seeds kept, reverted, a needs_owner revert, skipped and error records, and a status with outcomes and chat). Your browser script uses it, like web/scripts/api-evolve-attacker.mjs uses e2e-attacker-fixture.ts.
## Owner UI preferences (from memory; binding for this project)
- Fancy and reference-exact, but every page must fit one screen (1440x900 is checked). Use the shared PageFrame. Every new control or panel gets a `?` help entry. Follow the Evolution page's existing style (Attack.tsx and the attacker chip from step 5 are the closest model).
