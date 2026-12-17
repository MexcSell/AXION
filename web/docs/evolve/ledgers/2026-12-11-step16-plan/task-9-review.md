### Spec Compliance (✅ / ❌ file:line; ⚠️ cannot verify)
- ✅ New step form with next free number, title, goal, design; the plan's phases as toggles in fixed order (Build follows the pool source); pool source; every numeric rule with min/max; validates with `parseStepRules(x,'draft')` before PUT. StepForm.tsx:549-660. The ranges match the contract's private OTHER_RANGES (evolve-steps.ts:76-86).
- ✅ Phase map: one node per phase (state icon, time, attempt, one-line count) plus Now / Next / Waiting-on strip with the five waitingOn texts. StepPhases.tsx:769, 787, 903-925.
- ✅ Owner buttons Freeze, Retry phase, Stop build, Close, Abandon: rendered only when `owner` (StepPhases.tsx:866), each enabled by its valid state with the reason in the title and in the `?` help (:835), each behind a confirmation (Freeze through FreezeModal). Abandon during a running build files `stop`, then shows "Stopping…" and is disabled, and the second press files close/abandoned (:878-881, :826-831). Close is off while a build runs (:828).
- ✅ Item 14 text verbatim: StepRules.tsx FREEZE_HELP, shown as the `?` entry, in the freeze confirmation, and in the registry entry (evolve-loop.ts). HelpTrigger takes `entry` first, so the Freeze `?` shows exactly it plus the "Off now" reason.
- ✅ Freeze sends `{}` (api.ts freezeStep) and the modal shows the stored draft rules. Controller ruling met.
- ✅ Attention badge on the toolbar (EvolvePage.tsx), the Steps tab count and the step list, owner-only, display only. S16-R8 met by the controller ruling.
- ✅ F4/F6 `textMd` rendered with StepMarkdown behind a Text button (StepTimeline.tsx). F6 Run files `{fn:'F6',kind:'result'}`. Run buttons stay F3 to F6 only, so the site never files F2.
- ✅ StepRules schema 2 (plan row, build pool rows, current set); the pool pin rows say "at the pin" / "at the freeze" instead of showing blanks.
- ✅ Anti-gaming: fixtures, test names, help text and comments carry aggregates only. `grabText()` is called on the form, the phase maps, the result texts and the non-owner admin page, and the forbidden check runs over all of it.
- ✅ Shared PageFrame, reused evolve.css classes, motion with useReducedMotion, CSS variables for dark and light.
- ⚠️ One screen at 1440x900 and 1101-1280 px: cannot run. The new `auto` grid row for the plan card is plausible, and the cards below keep `minmax(0,1fr)`.
- ⚠️ Script correctness against the real server: the whole Steps API is stubbed with `page.route`. I traced every check by reading and found nothing that should fail. The selector, data-attribute and help-label claims all match the code (aria-label "Help: <title>", `.help-pop`, `.modal`, role=radio, tab-count text, h3/h4 mapping, PATCH /users/:id role).
- ⚠️ Close for `waitingOn === 'controller'` (StepPhases.tsx:819): whether the server treats that as `ready` is not stated in the brief. A wrong guess gives a 409 with fixed text, which the confirmation shows.

### Strengths
- Button logic is one pure function (`ownerButtons`), so enabled state, reason, help text and confirmation share one source.
- The fix round removed the old JSON freeze form and its hash code; Freeze now cannot send rules the server did not store.
- The script covers each owner button's valid and invalid state, the 409 fixed-text path, retry attempt 2, the two-press Abandon, Close, form round trip (PUT body compared by canonical JSON, then Edit draft shows it again), member 403s on the real server, and a promoted non-owner admin. It restores Mira to member afterwards.
- Phase count line is built from the plan event's numeric keys only, minus phase/mark/reason keys.
- Help registry entries added for every new control group.

### Issues
**Critical:** none.

**Important:** none.

**Minor**
1. StepPhases.tsx:858-862, Steps.tsx (`<StepPhasesCard>` has no `key`). The `stopped` state is local and is only cleared when the build stops running. Select another step whose build is running after pressing Stop or Abandon on the first, and the new step wrongly shows "Stopping…" with Stop and Abandon off. Likewise a refused stop request leaves it stuck until reload. Fix: `key={step.number}` on the card and clear `stopped` when the stop request is no longer open (or drop it and trust `stopOpen`).
2. StepPhases.tsx:865, :898. `attention` (and the "Needs you" chip, the amber card border and the strip highlight) is not gated by `owner`, so a non-owner administrator sees "Needs you". The script's non-owner admin check does not look at it. Fix: `const attention = owner && needsOwner(step)`, and add `[data-attention-chip]` to the non-owner assertion.
3. api-evolve-steps.mjs. The owner-only guarantee on retry/stop/close/freeze is only checked for a plain member (who is stopped by the admin guard). The promoted admin Mira is the right account to POST them as, expecting 403 from `requireFirstAdmin`. Task 2 may cover it, but it is cheap here.
4. api-evolve-steps.mjs (~:353-355). The Edit-draft form is never passed to `grabText()`, because it is read after Escape. Capture before closing.
5. Dead code: `CONFIRM.freeze` and the `asking === 'freeze'` branch (StepPhases.tsx:840, :872) are unreachable since Freeze calls `actions.freeze()` directly. `web/src/features/evolution/stepHash.ts` is now imported by nothing. Remove, or confirm it is meant to stay (protected path).
6. StepForm.tsx:523. The form copies the contract's private OTHER_RANGES (version, mission, maxCandidates). They match today but can drift. Export them from the contract as a follow-up. `parseStepRules` stays the authority, so the effect is only wrong min/max hints.
7. evolve.css:1716 and :1724. Hard-coded `hsl(38 90% 62%)` for the attention dot and running icon is low contrast in light mode. Use `var(--warn)`.
8. The brief asks for the draft round trip "on the e2e stack". The round trip is only against the stub, so server persistence of `draft_rules` is Task 2's tests, not this script's.

### Assessment — Task quality: Approved
All requirements are implemented in the diff, including the fix-round rulings: freeze sends `{}`, the freeze `?` text is exact, and the owner buttons are owner-only. The brief's owner-only, enabled-state and confirmation requirements are met, and I traced the script's checks against the code and found no failing selector or expectation. The minor issues (the `stopped` state leaking across steps, the non-owner "Needs you" chip, the missing admin-not-owner 403 checks) can be fixed in a small follow-up or folded into the whole-branch review. The browser script cannot run until Task 2 and the e2e stack exist, so it is reviewed by reading only.
