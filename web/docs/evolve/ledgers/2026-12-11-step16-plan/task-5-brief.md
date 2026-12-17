### Task 5: F2 as a unit, and the trial root (S16-R3, R4; S16-R10 item 13); wave 3

**Files:**
- Create:
  - `evolve/runner/steps/unit.ts`;
  - `evolve/runner/steps/trial.ts`;
  - `evolve/runner/steps/unit.test.ts`;
  - `evolve/runner/steps/trial.test.ts`.
- Modify: `evolve/runner/steps/f2-build.ts` and `f2-build.test.ts`.

**Interfaces:**
- Produces:

  ```ts
  // unit.ts (proc injectable)
  export const unitName = (n: number, attempt: number) => `axion-step${n}-f2-${attempt}`;
  export async function startBuildUnit(p: Proc, o: { n: number; attempt: number; cli: string }): Promise<'started' | 'busy' | 'failed'>;   // busy: any axion-step*-f2-* active
  export async function unitActive(p: Proc, n: number, attempt: number): Promise<boolean>;
  export async function stopBuildUnit(p: Proc, n: number, attempt: number): Promise<void>;
  export async function trialLeftovers(p: Proc, n: number): Promise<number>;      // images + containers with prefix axion-t<n>t
  export async function removeTrialLeftovers(p: Proc, n: number): Promise<number>; // what is still left after removal
  export function heartbeatAgeMs(stepDir: string, now: number): number | null;
  // trial.ts
  export async function ensureTrialRoot(p: Proc, n: number, liveRepo: string): Promise<'ok' | 'failed'>;  // clone to a temp name, info/attributes, rename
  export async function removeTrialRoot(n: number): Promise<void>;
  // f2-build.ts: new form `axion-evolve step run F2 build --step <n> --attempt <k>`: every other value comes from the step's frozen rules
  ```

- **The `--step` form:**
  - It takes the went-live missions from `missionFrom` to `missionTo` that are ancestors of `build.base`, minus reverts and
    injected demos.
  - With `excludeCommitted`, it also removes every mission named in `evolve/bench/tasks*.json` and `reserve*.json` of
    `base`'s tree, read with `git --git-dir <live repo.git> ls-tree` and `show`.
  - Above `maxCandidates` it keeps the lowest numbers, and the build event counts the rest.
  - It runs `build-tasks.ts --version 3 --qualified-only` with the old sets `tasks-v1.json` and `tasks-v2.json` from `base`'s
    tree, then `reserve.ts --pool`, writing `pool.json`.
  - It writes the heartbeat every 60 s.
  - Its events carry actor `runner`. Its last event is always `{ stage: 'end', ok, qualified, left }`.
  - 0 qualified means `ok: false`.
- **The cleanup:** the SIGTERM handler runs the existing cleanup and then writes the end event.
- **The unit command:** `systemd-run --unit <name> --collect --property=KillMode=mixed --property=TimeoutStopSec=300 node <installed runner>/cli.ts step run F2 build --step <n> --attempt <k>`.
  - `<installed runner>` is the runner's own installed path. It never comes from a request.
- [ ] **Step 1: Write the failing tests** (`proc` faked). These cover:
  - the unit argv exactly;
  - `busy` when another unit is active;
  - a stop calls `systemctl stop <name>`;
  - leftovers counted and removed;
  - `ensureTrialRoot` clones to a temp name, then renames, and a failed clone leaves no `repo.git`;
  - `info/attributes` is copied;
  - the `--step` form derives the candidates from a fake went-live file and git, with excludeCommitted and maxCandidates;
  - the end event comes on success, on 0 qualified and on SIGTERM;
  - the actor is `runner`.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the runner tests.** Expected: PASS.
- [ ] **Step 4: Commit.** `evolve(16): F2 from the frozen rules as its own unit; the runner sets up and clears the trial root (S16-R3, R4)`.

