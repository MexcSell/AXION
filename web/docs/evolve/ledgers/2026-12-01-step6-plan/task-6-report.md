# Task 6 report: web, outcome switches, chip, line and Chat quality

Commits on evolve-step6: 2335d841 (feat) and e5369a4f (fix: wording per design 4.7, All button). Nothing pushed, /srv untouched.

## Implemented
- web/src/features/evolution/Outcome.tsx (pure): OutcomeChip (kept green, reverted amber, skipped/error grey; sr-only text, tooltip with the deciding numbers), OutcomeDetail line (reason, rule, journey, numbers, personas notes, demo), RevertWaitingChip ("Revert waiting for your approval" when `revert.state === 'needs_owner'`, any `by`), OutcomesLine ("Outcomes (7 days): N kept · M reverted · K error · L skipped", 4-item list, "Outcome check off" tag/line, `?`), the two switches.
- ChatQuality.tsx (pure): 14-day score trend (SVG, gap for a null day, red tick for failed answers, dashed alert line at 3), "Last run" card (score or "no score", failed count), the 9 judged answers in one column per persona (score chip, failed chip, "no score"), an All/Less button that opens a cut-off answer (plus hover title), empty states (older status, no run yet).
- EvolutionSettingsTab.tsx: one panel "Outcome checks" under Limits, two switches ("Outcome check of live changes", "Daily chat check of AI Chat"), each with its own `?`, inline role=alert + Retry per switch (scopes outcome, chatcheck).
- Scorecard.tsx: chips and detail in ChangesList; the outcomes line sits under the day bars. EvolvePage.tsx: third tab "Chat quality" (icon, toolbar `?`, failed load = LiveStatus kind=error + Retry on every tab). nav.ts: `evolve: ['Scorecard', 'Changes', 'Chat quality']`. Help: settings.evolution.outcome, settings.evolution.chatcheck, evolve.outcomes, evolve.chatquality (+ evolve.changes / evolve.scorecard text extended). evolve.css additions.
- Every `data-journey` attribute is untouched (EvolvePage Scorecard branch kept as is).
- DTO use per T5-N1: `outcomeCheck`, `revert.{mission,by,state}`; null `last.score` shows "no score".

## Files
web/scripts/api-evolve-outcomes.mjs (new, 146 checks), web/src/features/evolution/{Outcome,ChatQuality}.tsx (new), EvolutionSettingsTab.tsx, EvolvePage.tsx, Scorecard.tsx, web/src/config/nav.ts, web/src/help/pages/evolve-loop.ts, web/src/theme/pages/evolve.css, and one line of server/test/evolve3-web-parts.test.ts (it pins `ROUTE_TABS.evolve`; unavoidable with the nav change, outside "web/ only"; 32/32 pass).

## Evidence
- RED (before the UI): /tmp/o6/red.log: fixture + API checks passed (12), then "both switches render" and the rest FAILED (switch missing).
- GREEN on the final tree: api-evolve-outcomes.mjs run twice, 146 PASS, "all checks passed" both times (/tmp/o6/h1.log, h2.log); api-journey-markers.mjs 20 PASS; api-evolve-attacker.mjs 88 PASS; api-evolve-strategy.mjs 44 PASS (before the last small commit; attacker rerun after it); `npx tsc --noEmit -p .` clean; `node --check` ok. DB axion_e2e9, ports 5396/5397.
- Screenshots (1440x900, written by the script): /tmp/o6/outcomes-{settings-off,settings-on,settings-tall,scorecard,scorecard-full,changes,changes-full,chat-quality,chat-quality-full}.png. All viewed; every tab fits, Settings checked also by the bottom edge of the last panel (a clipped panel does not show in main's scrollHeight).
- Note: the attacker script must be run as `./scripts/api-e2e.sh "DATA_MODE=api node scripts/api-evolve-attacker.mjs"` (by name it signs in as nobody: 401). Mine sets DATA_MODE itself, like api-journey-markers.mjs.

## Self-review and decisions
- Wording: design 4.7 says "Outcomes (7 days): N kept · M reverted · K error"; I use "error" (never plural) and add "· L skipped". Chat panel is the "Chat quality" tab per the brief.
- No "from recent runner history" label: loop.ts reads the 7-day counts only from outcomes.jsonl (never from runner-history; d2a9f8d7 uses history only to file a missed revert). The status has no flag for a history source, so the UI cannot show one. Script asserts it is absent. If the counts ever come from history, add a flag to the contract and the label in OutcomesLine.
- Fit: Settings needed one panel (two panels overflowed col 1 by ~40 px); Scorecard fit needed the day rows 13 px (bars 12 px) because the outcomes line lives in the day card; this makes the step 5 day bars 2 px thinner on desktop.
- The new files are covered by evolve/protected.txt (`web/src/features/evolution/**`).
- fit-check.mjs reads tabs from nav.ts, so it picks up Chat quality by itself (not run).

## Concerns
- Two intermittent failures seen during development: g1 "after a reload both switches are still on" (was real: the old two-panel layout clipped; fixed by the layout, not rerun away) and g4 "Settings: both switches render" (first load after a CSS-only edit, vite cold start; the next run passed; the final two runs passed). Not reproduced on the final tree.
- The "Outcome checks" panel has no panel-level `?`; each switch has its own (settings.evolution.outcome / chatcheck).
- Chat trend assumes the judge scale 1 to 5 and the alert score 3 (hard-coded CHAT_ALERT_SCORE; mirrors OUTCOME_LIMITS.chatAlertScore, not imported).
- The e2e fixture needed no change.
