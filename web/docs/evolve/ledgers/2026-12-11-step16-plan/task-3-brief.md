### Task 3: the mission CLI and the runner wrappers (S16-R1, R3, R4, R6; S16-R10 items 9, 10, 12); after Task 1

**Files:**
- Modify:
  - `server/src/cli/evolve-missions.ts`;
  - `evolve/runner/effects.ts`;
  - `evolve/runner/stepcli.ts` (types);
  - `evolve/runner/loop.ts` (the `RunnerEffects` missions type).
- Test: `server/test/evolve16-step-cli.test.ts` and `evolve/runner/effects16.test.ts`.

**Interfaces:**
- Produces (CLI, strict JSON, as step 15):

  | Command | Input | Output |
  |---|---|---|
  | `step-state` | as before | `rules.rules` becomes `AnyStepRules` and `rules` gains `frozenAt` (version 1's); adds `ended: number[]`, and `phase` and `attempt` on pending and claimed requests; adds `planRequests`, the governing step's requests with a phase (all states: `{ id, fn, phase, attempt, state, reason, at }`) |
  | `step-file` | `{ number, fn, params }` | files as `requested_by 'runner'`; `{ ok: true, id }`, or `{ ok: true, existed: true }` on the unique key |
  | `step-pin` | `{ number, rules }` | inserts the version with `frozen_by 'runner'`, copies the previous pins, writes an F1 event with actor `runner`; refusal words `not_build`, `already_pinned`, `differs` |
  | `step-freeze` | as before | refuses `by: 'runner'` |
  | `step-event` | as before | accepts fn `plan` and actor `runner` |
  | `bench-task-counts` | as before | item 9: unstamped batch A runs count only if `started_at` < version 1's `frozen_at`; item 10: without a step filter, stamped runs are excluded |

- Produces (wrappers):
  - `fx.missions.stepFile(q)`;
  - `fx.missions.stepPin(q)`;
  - `stepState()` with `ended` and `planRequests`, defaulting to `[]` when an older image omits them.

- [ ] **Step 1: Write the failing tests.** These cover:
  - each command's happy path;
  - `step-file` called twice with one phase and attempt, giving `existed`;
  - `step-pin` with one extra changed field (`differs`), a second pin (`already_pinned`) and a reserve step (`not_build`);
  - `step-freeze` as runner, refused;
  - item 9 with a run before and after the freeze;
  - item 10;
  - the wrappers against canned outputs, including a step 15-shaped `step-state`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the runner tests and the server type check.** Expected: PASS, exit 0.
- [ ] **Step 4: Commit.** `evolve(16): step-file, step-pin, step-state ended and plan requests; counts bounded by the freeze (S16-R1, R3, R6)`.

