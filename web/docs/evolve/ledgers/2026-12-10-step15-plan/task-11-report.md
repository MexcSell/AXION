# Task 11 report: the Steps tab (S15-R3, R7, R8)

Status: DONE (with the caveat below on what was run).
Commits (branch evolve-step15, web/ paths only): 762cbf04 (the tab), 8a33ac61 (small fixes after review).

## What was built
- Fourth tab "Steps" (Footprints icon) on the Evolve page: `web/src/config/nav.ts` (ROUTE_TABS.evolve), `EvolvePage.tsx`.
- `web/src/features/evolution/`: `Steps.tsx` (list, header, design card, New/Edit draft, owner hint), `StepRules.tsx` (rules table, hash, freeze time and
  freezer, Freeze modal), `StepTimeline.tsx` (F1..F6, newest event numbers, Run F3..F6, F3 form base+n, F4 model switch), `StepGolive.tsx`
  (line in monospace box, Copy, red "stale" badge, the four checks), `StepMarkdown.tsx` (safe renderer, React nodes, no HTML strings),
  `stepHash.ts` (pure-JS SHA-256 of canonicalJson, so the confirmation names the first 12 hex before the request is filed).
- `api.ts`: `useEvolveSteps`, `useEvolveStep(n, poll)`, `saveStepDraft`, `freezeStep`, `requestStepFunction`.
- Help: evolve.steps, evolve.steps.freeze, evolve.steps.golive (as briefed) plus evolve.steps.list, .design, .rules, .functions.
- CSS appended to `web/src/theme/pages/evolve.css` (`.stp-*`). Browser script: `web/scripts/api-evolve-steps.mjs`.

## Behaviour per the controller's rulings
- Freeze: owner-only button (client-side hint from the accounts store; the server's 403 stays the authority). The modal takes the rules as JSON
  (starts from the current rules, or the step 15 constants with an empty pool), shows the hash as you type (invalid input names the contract's field, never the
  text) and the confirm button reads "Freeze <first 12 hex>". After the POST the card shows "Freeze requested — the runner records it within a minute"
  and the F1 request until the rules appear. A refusal note shows only when the newest F1 request is refused. Disabled while the design waits for the scrub.
- Pending-scrub draft for a non-author (designMd null, blank title) shows "Waiting for the scrub" / "waiting for the scrub"; the author sees the text with a chip.
- Go-live card reads `StepDto.golive` only: line, stale badge, checks. The line is shown, never run.
- Events are rendered as numbers only (first 2 per row, "+n" chip, all in the tooltip and a screen-reader span).

## What was run
- `cd web && npx tsc --noEmit -p .` exit 0 (final commit).
- NOT run against a real stack (none available). Instead: Vite dev server plus Playwright route stubs for /api/v1 (synthetic steps, no task content), and a
  scratch copy of the browser script with sign-in stubbed and section 8 (real member) removed: all 41 checks PASS (list, hash prefix, markdown, copy to
  clipboard, stale badge red, Run F3 body {fn,base,n}, Run F5, Freeze hash equals Node's sha256 of the canonical JSON, request body, pending note, draft
  waiting, 403 view, no page errors). Screenshots at 1440x900: fits one screen (main overflow 0, go-live card bottom at 882). Below 760 px height the page scrolls
  as every fit page does. The empty list was checked too.
- The real-server parts (member 403 on GET/POST, signIn, settle, FORBIDDEN_FILE with a real list) are in the script but unexercised: the controller runs them.

## Notes
- `shared/contracts` untouched. No server files touched. The vite dev server on port 5290 was stopped.
- Beyond the brief: StepMarkdown, stepHash, nav.ts edit, the CSS, four extra help keys, New/Edit draft (PUT /evolve/steps/:n), polling every 10 s while a request is open.
- The Steps panel has a 560 px height floor in the fit gate (the body scrolls on 760..~900 px tall screens instead of collapsing the cards).
