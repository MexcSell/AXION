### Task 11: the Steps tab on the Evolve page (S15-R3, R7, R8); wave 2, after Task 1

**Files:**
- Create:
  - `web/src/features/evolution/Steps.tsx` and its pieces (`StepRules.tsx`, `StepTimeline.tsx`, `StepGolive.tsx`);
  - `web/scripts/api-evolve-steps.mjs`.
- Modify:
  - `web/src/features/evolution/api.ts` (hooks `useEvolveSteps`, `useEvolveStep(n)`, mutations `saveStepDraft`, `freezeStep`,
    `requestStepFunction`);
  - `EvolvePage.tsx` (a fourth tab, "Steps", with the `Footprints` icon);
  - the tab config used by `useTab('evolve')`;
  - `web/src/help/pages/` (help entries `evolve.steps`, `evolve.steps.freeze`, `evolve.steps.golive`).

**Interfaces:**
- Consumes: the contract's `StepDto` and `StepRequestParams`; Task 1's routes.
- Produces: a tab that fits one screen, using the shared `PageFrame` and `FrameBody` as the other tabs do. It contains:
  - a step list;
  - the selected step:
    - its design, rendered markdown;
    - the rules table with the hash, freeze time and who froze it, and a "Freeze" button (owner only; the confirmation names
      the first 12 hex of the hash);
    - a function timeline F1..F6 with each one's newest event summary as numbers;
    - "Run" buttons for F3 to F6 (an F3 form with base and n);
    - the go-live card: the line in a monospace box, a copy button, and a red "stale" badge.

  A pending draft shows "waiting for the scrub" to its author.

- [ ] **Step 1: Write the browser script** (`DATA_MODE=api`, as `api-evolve-strategy.mjs`).
  - It logs in as admin and opens `/evolve?tab=steps`.
  - It checks the list, a frozen step's hash prefix, the copy button, and the stale badge from a stubbed `golive.stale: true`.
  - A member sees 403 handling.
  - The page text contains no string from a supplied forbidden list (`FORBIDDEN_FILE` env, one per line; the controller
    supplies it).
- [ ] **Step 2: Implement.** It is animated like the other tabs, with icons from `lucide-react` and `?` help on each card.
- [ ] **Step 3: Run the web type check.** Expected: exit 0. The controller runs the browser script against a local stack.
- [ ] **Step 4: Commit.** `evolve(15): the Steps tab on the Evolve page (S15-R3, R7, R8)`.

---

## After the tasks (controller)

1. **Reviews and suites:** a whole-branch review and its fix wave. Then the full suites, and the server vitest with
   `--maxWorkers=4`.
2. **Go-live 1:** merge the read agent commits, then run F4's scope report on them (exit check 6). Run the pre-checks, stage, and
   hand over the golive line.
3. **After go-live 1:**
   - `axion-evolve step create --number 15 ...`, `golive --git-dir /home/luca/AXION-s15/.git`, then `freeze` with the S15-R10
     rules file, before any batch run;
   - start `axion-evolve step run F2 build` in tmux;
   - batches A and B run in idle ticks.
4. **Then:** the selection by S15-R10, F3 on the candidate, go-live 2 only if v6 ships, then F5, F6 and the close.
