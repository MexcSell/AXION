# Task 9 report: the Steps tab (new step, phase map, owner actions, step texts)

Tree /home/luca/AXION-s16-t9, branch s16-t9. Commits: 8bb53ded (the task), f5b28a4a (fix round after review).

## Implemented
- **StepForm.tsx** (new): New step / Edit draft modal. Number (next free one = newest + 1), title, goal, design; the plan's phases as toggles in the fixed
  order (Build follows the pool source and is not switchable by hand); pool source (reserve, or built from missions) with its typed fields; every numeric rule
  with the contract's range as min/max (STEP_RULE_RANGES; the version, mission and candidate ranges are local copies because the contract does not export
  them). Validated with `parseStepRules(x, 'draft')`; Save stays off and the footer names the first bad field. PUT body `{title, goal, designMd, rules}`.
- **StepPhases.tsx** (new): phase map (a node per phase: state icon, time, attempt, one line of counts from the newest `plan` event with the phase/mark/
  reason keys filtered out, the fixed failure reason), the Now / Next / Waiting on strip (waitingOn in words), the attention chip, and the owner buttons
  Freeze, Retry phase, Stop build, Close, Abandon: rendered for the owner only (`useIsOwner`), each enabled only in its valid state, each with a `?` help
  (entry text plus the reason it is off) and a confirmation; a 409 text from the server is shown in the confirmation. Abandon during a build files stop
  first, then shows "Stopping…" (off) until the phase shows failed, then Abandon files close/abandoned.
- **StepRules.tsx**: schema 2 rows (plan, build and reserve pools, current set), the draft rules shown on the card with a "draft" chip; interim schema 2
  guards removed; the Freeze button moved to the plan card (the Rules card keeps the pending/refused notes); FreezeModal now shows the draft's stored rules and
  the item 14 text verbatim (FREEZE_HELP). The step 15 JSON freeze form is gone (see concerns).
- **StepTimeline.tsx**: F4 and F6 `textMd` rendered with StepMarkdown (Text toggle per row); F3 base default handles schema 2; `ago` exported. F6 Run
  already sent `kind: 'result'`.
- **Steps.tsx, api.ts, EvolvePage.tsx**: wiring; api gains retryStepPhase, stopStepBuild, closeStep, freezeStep(n) with `{}`; saveStepDraft takes `rules`.
  The steps list is read once in EvolvePage and passed to StepsPanel (refreshed every 30 s); the Steps tab shows the count of steps that wait on the owner,
  plus a toolbar chip and a dot in the list (owner only; display only).
- **Help** (evolve-loop.ts): evolve.steps.freeze now reads exactly "Freezing fixes these rules before any data. They cannot change after the first
  screening run, or after the pool is pinned."; new keys evolve.steps.new, .phases, .form.plan/pool/screening/select/calibration.
- **CSS** (evolve.css): grid gets an auto row for the plan card; node, strip, actions, form, toggle and text styles on the existing variables (dark and light).
- **api-evolve-steps.mjs**: stubbed fixtures for steps 16 to 19 (draft with rules, failed phase, running build, ready with F4/F6 text), checks for the form
  (next number 20, toggles, ranges, validation, PUT body equals the expected rules, Edit draft round trip), phase map and strip, button states and `?`,
  confirmations, 409 text, Retry body, Abandon two-press flow (stop then close), Close, F6 and F4 markdown, attention badge, a non-owner admin (Mira promoted,
  then demoted again) and a member who see no owner button and get 403/401 on the new routes; the forbidden check grabs the text of every new view (form,
  plan card, freeze confirmation, F6 result text, F4 text, non-owner view). Section 5 now checks that Freeze is off on a frozen step and the help text.

## Verification
- `cd web && npx tsc --noEmit -p .`: exit 0. `vite build` (to a scratch dir) succeeded.
- `node --check web/scripts/api-evolve-steps.mjs`: exit 0. The script itself was NOT run (needs the e2e stack).

## Self-review
- Advisor review caught four script/UI faults (freeze help key, draft Next text, F6 text not in the forbidden check, Mira left as admin); all fixed in f5b28a4a.
- No task id, text, check name or per-task value is rendered: counts are `plan` event summary numbers, rules are selectors and numbers.

## Concerns
1. **One-screen fit unverified.** The plan card adds an auto row at 1440x900; the controller must watch the `fits()` checks (sections 1 and 6b) and the go-live
   card check. If main scrolls, tighten .stp-phases or the grid rows.
2. **Freeze body.** The step 15 form sent `{rules}`; Task 2's table lists the route as body `{}` only, so the web now always sends `{}` and the JSON form is
   removed. A draft without stored rules cannot be frozen (reason shown; edit the draft to add rules).
3. **Attention badge location.** Shown on the Steps tab (count), the page toolbar and the step list. The design says "on the Evolution tab"; if that means
   the Rail nav item, it is a separate change (Rail.tsx, a new nav badge kind). Open interpretation for the controller.
4. Ranges for versions, missions and candidates are copied into StepForm.tsx (contract keeps OTHER_RANGES private). The parse stays the authority.
5. Assumed Task 2 behaviours: PUT answers the step with `draftRules`; stop/retry/close answer the step DTO; wrong-state calls answer 409 with the message
   field (plainError passes it through).
6. Mira is promoted via PATCH /users/:id {role:'admin'} (existing route) in the script; if the e2e session does not pick the new role up, the "Admin (not the
   owner)" checks will fail on the access message.

## The controller must run
`./scripts/api-e2e.sh api-evolve-steps.mjs` (with FORBIDDEN_FILE) on the e2e stack after Task 2 merges; expect all checks PASS. Then a visual look at the Steps tab
in dark and light, with a failed phase and a running build.
