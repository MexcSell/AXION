### Task 9: the Steps tab: new step, phase map, owner actions (S16-R2, R7, R8; S16-R10 item 14); wave 2, after Task 1

**Files:**
- Create:
  - `web/src/features/evolution/StepForm.tsx` (new step, draft rules);
  - `web/src/features/evolution/StepPhases.tsx` (phase map, the Now / Next / Waiting strip, owner buttons).
- Modify:
  - `Steps.tsx`, `StepTimeline.tsx` (render F4 and F6 `text_md` with `StepMarkdown`), `StepRules.tsx` (schema 2) and `api.ts`;
  - `EvolvePage.tsx` (attention badge).
- Extend: `web/scripts/api-evolve-steps.mjs`.

**Interfaces:**
- Consumes: Task 1's DTO, and Task 2's routes as specified there.
- **The form:**
  - Number: the next free one. Title, goal and design.
  - The plan's phases as toggles, in fixed order.
  - The pool source.
  - Every numeric rule, with the contract's ranges as min and max.
  - The form validates with `parseStepRules(x, 'draft')` before PUT.
- **The phase map:** one node per phase (state icon, time, attempt, one-line count), and the strip with `waitingOn` in words.
- **Buttons:** Freeze, Retry phase, Stop build, Close and Abandon. Each:
  - is shown only to the owner;
  - is enabled only in its valid state, with the reason in a `?` help;
  - opens a confirmation.

  Abandon during a build shows "stopping…" after the stop.
- **Fit and style:** the shared `PageFrame`, one screen, icons with `?` help, animation on state change, and dark and light
  modes.
- **Item 14:** the freeze help text reads "Freezing fixes these rules before any data. They cannot change after the first
  screening run, or after the pool is pinned."
- [ ] **Step 1: Extend `api-evolve-steps.mjs`** on the e2e stack:
  - create a draft through the form, check its rules round-trip, and freeze as the owner;
  - check the buttons' disabled states;
  - a member sees no owner button;
  - the forbidden-string check covers the new views.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the web type check and the script** (the controller provides the e2e stack). Expected: exit 0, all checks
  PASS.
- [ ] **Step 4: Commit.** `evolve(16): Steps tab: new step form, phase map, owner actions, step texts (S16-R2, R7, R8)`.

