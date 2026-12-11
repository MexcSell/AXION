### Task 3: runner rules, pins, the step scrubber and the `step` command (S15-R2, R3, R9); after Task 1

**Files:**
- Create:
  - `evolve/runner/steps/rules.ts`;
  - `evolve/runner/steps/scrub.ts`;
  - `evolve/runner/steps/command.ts`;
  - stubs `evolve/runner/steps/f2-build.ts`, `f3-calibrate.ts`, `f4-review.ts`, `f5-golive.ts` and `f6-release.ts`, each
    exporting `run` that prints `not built` and returns 2.
- Tests: `evolve/runner/steps/rules.test.ts`, `scrub.test.ts` and `command.test.ts`.
- Modify `evolve/runner/cli.ts`: one `case 'step'` that delegates to `command.ts`, plus its usage lines in the header.

**Interfaces:**
- Consumes: the contract; `effects.ts` wrappers (Task 2: until it lands, tests use a fake `MissionCli`).
- Produces:

  ```ts
  // rules.ts
  export function resolvePool(r: StepRules, root: string): { ids: string[]; sha256: string; count: number };  // reads the bench files; ids stay in memory
  export function checkPool(r: StepRules, root: string): 'ok' | 'pool-changed';
  export const PINNED: readonly string[];  // ['evolve/runner/screen.ts','evolve/runner/calibrate.ts','evolve/runner/steps/f3-calibrate.ts','evolve/runner/steps/select.ts','evolve/runner/steps/rules.ts']
  export function codePins(root: string): Record<string, string>;      // git blob sha (git hash-object semantics) of each PINNED file
  export function checkPins(pins: Record<string, string>, root: string): string[];  // the paths that differ; [] = ok
  export function rulesSha256(r: StepRules): string;                    // sha256 of canonicalJson
  // scrub.ts
  export function stepScrubber(root: string, stepsDir: string): (s: string) => string;  // union of committed sets/reserves + every task set, qualified file and reserve output in <stepsDir>/*/
  export function scrubSummary(s: Record<string, unknown>, scrub: (x: string) => string): StepEventDto['summary'] | null;  // null when the shape is wrong
  // command.ts
  export async function stepCommand(fx: RunnerEffects, argv: string[], out: (s: string) => void, err: (s: string) => void): Promise<number>;
  // subcommands: create --number <n> --title <t> --goal <g> --design <file>; freeze --number <n> --rules <file>;
  // golive --number <n> --git-dir <abs path> ; status; run F2|F3|F4|F5|F6 [args...] → the module's run(fx, args, out, err)
  ```

  Each function module's signature is
  `export async function run(fx: RunnerEffects, args: string[], out: (s: string) => void, err: (s: string) => void): Promise<number>`.
  Tasks 4 to 9 replace a stub's body and keep that signature.
- `freeze` computes `poolSha256` and `poolCount` itself, checks them against the file's values, and refuses on a difference. It
  records `codePins(installed root)`.

- [ ] **Step 1: Write the failing tests** (synthetic bench files with 9xx ids in a temp dir).
  - `resolvePool` subtracts both splits of the excluded set;
  - a changed reserve gives `pool-changed`;
  - `codePins` equals `git hash-object` of each file, and `checkPins` names a changed one;
  - `rulesSha256` is stable under key order;
  - `stepScrubber` hides a 9xx id that appears only in a `steps/<n>/qualified.json`;
  - `scrubSummary` drops an object value and scrubs a string;
  - `stepCommand`:
    - `run F9` exits 2 with a usage line;
    - `golive --git-dir relative/path` exits 2;
    - `freeze` with a wrong `poolCount` exits 1 and calls no CLI.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the new tests and `cli.test.ts`.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): step rules, code pins, step scrubber and the axion-evolve step command (S15-R2, R3, R9)`.

