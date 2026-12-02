# Task 4a report: the outcome verdict rule and its pure helpers

Commit: see `git log -1` on evolve-step6 ("evolve(6/runner): the outcome verdict rule and its pure helpers"). Nothing pushed.

## Files
- `evolve/runner/outcome.ts` (new, pure): `verdict`, `chatScore`, `isChatChange`, `measureSkip`, `personaCapLeft`, `outcomeBrake`, `outcomeCounts`, `chatSeries`, `chatAlert`, `parseMeasureEnd`, `missingJourneyMarkers`, types `OutcomeRecord`, `Verdict`, `MeasureEnd`, `ChatPoint`.
- `evolve/runner/config.ts`: `OUTCOME_LIMITS` (exact brief values), `OUTCOME_FLOOR` (the 6 verdict thresholds), `CHAT_PATHS`.
- `evolve/runner/outcome.test.ts` (new): 73 tests.
- loop.ts, effects.ts untouched.

## TDD evidence
- RED: `node --test evolve/runner/outcome.test.ts` failed to load (outcome.ts missing).
- GREEN: outcome.test.ts 73/73; `evolve/runner/*.test.ts` 494/494 (421 before + 73); `evolve/guard/*.test.ts evolve/outcomes/*.test.ts` 285/285. A strict tsc pass over outcome.ts and its test is clean.
- Mutation check: six boundary mutations (`>` to `>=` in "every candidate above every base", slowMinMs slack, consoleExtra +2 to +1, failed answers `>=` to `>`, chatDrop `>=` to `>`, brokenCandFails 2 to 1) each made at least one test fail; restored afterwards.

## Rules and their boundary tests
| Rule | Boundary / noise tests |
|---|---|
| 1 broken | base 3/3 ok + 2 cand fails reverts; 3 fails reverts; 1 fail keeps; one flaky base run keeps even with 2 cand fails; names the journey |
| 2 slower | exactly 1.3x and +300 ms reverts; 1.29x keeps; +299 ms keeps (3.99x); 100 to 400 reverts; float case 2300 to 2990; tie with max base keeps, 1 ms above reverts; overlapping times keep; single slow run keeps; median not mean; failed run (with a stale readyMs) or failed base run: rule does not apply; ok run with null readyMs: not applicable; raised slowRatio 1.5 |
| 3 console | 2 of 3 runs, none in base, +2 reverts; 1 of 3 keeps; signature also in one base run keeps; total +1 keeps, +2 reverts, 3 vs 1 reverts; signature in a failed base run is not new; repeated within one run counts once; exact-string equality (cut signatures, T1-F1); raised consoleRuns |
| 4 chat | exactly 1.0 lower reverts (also on a repeating mean 29/9 vs 20/9); 0.9 lower keeps; 1.0 lower with fewer failed keeps; equal failed reverts; higher cand keeps; judge error pairing (cand-side and base-side); real drop still reverts after dropping one persona; 2 judge errors is error; 1 judge error is not; answersCaused > asked is error (either side), fewer is fine; missing persona on one side leaves the pairing; nothing comparable is error; a non-failed answer without score drops that persona; raised chatDrop |
| order | broken > slower > console > chat; a rule hit beats the chat data |
| floor (S6-R13) | every OUTCOME_LIMITS key >= OUTCOME_FLOOR; design values pinned; `verdict` lifts lowered limits to the floor (test passes limits below it and 1.29x / +299 ms / 1 failed run still keep) |
| bad input | no base, kind 'chat', chat base missing, empty journeys: all error |
| helpers | isChatChange (prefix, exact file, near-miss names, rename oldPath); measureSkip (every reason, order, outcome demo is measured); cap (4 left to 0, 5th refused, UTC midnight reset, which records count); brake (5 of 8 fires, 4 does not, newest 8 only, restart after brake/switch-on, switch-off does not restart, ignores injected/skipped/uncounted/manual/chat); counts (7-day edge, injected out); series (30 days, one per day, newest of the day, window ends at newest record); chatAlert; parseMeasureEnd (other sha, start line, other step, newest wins, ok:false failure, malformed metrics fail closed); missingJourneyMarkers |

## Decisions and self-review notes (where the brief was silent)
- `verdict` also returns `error` (never kept silently) for: kind 'chat', `base` null, no journey runs, chat present with `chat.base` null. Chat errors carry `rule: 'chat'`.
- Judge errors are counted as transcripts across both sides (design wording: "a judge error on more than one transcript"). One persona failing on both sides is therefore 2 and gives error.
- A non-failed answer with a null score is treated as a judge gap: that persona is dropped from both sides (the alternative, counting it as 1, would bias toward a false revert).
- A `kept` verdict's `numbers` carry calibration values (maxRatio, maxDeltaMs, maxCandFails, maxNewSigRuns, and chat scores when present) for the A/A calibration.
- Comparisons use a 1e-9 slack so exactly-1.3x and exactly-1.0-lower hold in floats.
- `OUTCOME_FLOOR` covers only the 6 thresholds that decide `reverted`; caps (personaAbPerDay, brake, alert) are not raise-only.
- `OutcomeRecord` has the brief's fields plus optional `reason, journey, numbers, demo, personasSkipped, on` (4b needs them; `kind:'switch'` with `on:false` is a switch-off and does not restart the brake). The cap counts `change`/`manual` records with `personas: true` (demo and error runs included, chat records not).
- `chatSeries` returns `{day, at, score, failed}` oldest to newest, one point (the newest record) per UTC day, 30 days counted back from the newest record's day (it takes no `now`).
- `measureSkip` order: revert, injected (unless `injectKind === 'outcome'`), unsupported, off, not live, base not kept, stale. It returns the reason string.
- `chatAlert(score|null, failed)` returns a reason or null. `outcomeCounts` returns `{kept, reverted, error, skipped, sinceDays: 7}` (uncounted errors included in `error`).
- `parseMeasureEnd` returns `{ok:true, metrics, detail?}`, `{ok:false, failedStep?, reason}` or null; an ok line with malformed metrics (including cand sha mismatch, out-of-range score) becomes `{ok:false, reason:'malformed measure metrics (...)'}`.

## Concerns
- None blocking. Task 4b should write a `personas: true` flag on every record of a run that used a persona A/B slot, and `on` on switch records, or the cap and brake will not see them.
