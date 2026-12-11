### Task 6: F4, the scope report and the step reviewer (S15-R6); wave 3

**Files:**
- Replace the stub `evolve/runner/steps/f4-review.ts`.
- Modify `evolve/runner/workshop.ts` (add `runStepReviewer`).
- Create `evolve/runner/steps/review-prompt.md`.
- Test `evolve/runner/steps/f4-review.test.ts`.

**Interfaces:**
- Consumes: git on the agent repo (`fx` has the repo path); `stepEvent`; `plainRun` (workshop.ts); `stepScrubber`.
- Produces:

  ```ts
  export function scopeReport(files: { path: string; status: string }[], added: string[], protectedGlobs: string[]):
    { groups: Record<'web'|'server'|'evolve'|'migrations'|'contracts'|'other', number>; protectedHits: number; risky: Record<string, number>; webOnly: boolean };
  export const RISKY: Record<string, RegExp>;  // spawn/exec/child_process, eval/new Function, dangerouslySetInnerHTML/innerHTML, secret/token/password literals, process.env, http(s):// URLs
  export function splitDiff(diff: string, max: number): string[];  // by file, each part <= max where a single file allows
  export async function runStepReviewer(cfg, prompt: string): Promise<{ ok: boolean; text: string }>;  // workshop.ts, via plainRun, no tools
  export async function run(fx, args, out, err): Promise<number>;  // run F4 [--from <sha> --to <sha>] [--model]
  ```

- The default range is `refs/heads/evolve-step<n>..refs/heads/evolve/main` in the agent repo.
- Model reviews count against `rules.reviews.perDay` through today's F4 events with `model: true`.
- The review text is scrubbed before `stepEvent`.

- [ ] **Step 1: Write the failing tests.**
  - `scopeReport` on a synthetic file list gives the groups, `webOnly`, protected hits from real `protected.txt` globs, and
    each `RISKY` pattern counted once;
  - `splitDiff` keeps each file whole and splits at 300 000;
  - a fourth model review in a day is refused with an event;
  - the review text passes through the scrubber (a 9xx id is gone);
  - non-hex `--from` exits 2.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the test and `workshop` tests.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): F4, the scope report and the step reviewer (S15-R6)`.

