### Task 9: F2, the build on a trial Guard (S15-R4); wave 3

**Files:**
- Replace the stub `evolve/runner/steps/f2-build.ts`.
- Test `evolve/runner/steps/f2-build.test.ts`.

**Interfaces:**
- Consumes:
  - `build-tasks.ts`'s CLI (`--repo --base --requests --out --missions --guard-cli --version --old-sets --qualified-out`), run as
    a child process with `AXION_GUARD_ROOT=/var/lib/axion-trial/<n>` and `AXION_GUARD_PREFIX=axion-t<n>t`;
  - `stepRequestsText`;
  - `stepEvent`.
- Produces:

  ```ts
  export function scanTexts(texts: Record<string, string>, secrets: string[]): { secretHits: number; emailHits: number };  // never returns the text
  export function trialPaths(n: number): { root: string; prefix: string; out: string };   // /var/lib/axion-trial/<n>, axion-t<n>t, /srv/axion-evolve/steps/<n>
  export async function cleanupTrial(fx, prefix: string): Promise<{ images: number; containers: number }>;  // docker rm/rmi of names starting with the prefix
  export async function run(fx, args, out, err): Promise<number>;  // run F2 build --base <sha> --missions <M-a..M-b|list> [--version k --old-sets a,b]
  ```

- Refuses:
  - when not root;
  - when the step is not frozen;
  - on any scan hit (exit 1, an event with the counts).
- It never takes `runner.lock`.
- The output directory is created with mode 700. It writes events at start, after the build (counts: candidates, qualified,
  hard, skipped by reason), and after cleanup (images and containers removed).

- [ ] **Step 1: Write the failing tests** (fake child process and fake docker).
  - `scanTexts` counts a token-shaped string and an email, and returns no text;
  - `trialPaths(15)`;
  - the root refusal;
  - a scan hit runs no build;
  - cleanup removes only names with the prefix (`axion-t15t-x` yes, `axion-x` no);
  - the child gets the two env values.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the test.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): F2, the build on a trial Guard from the step command (S15-R4)`.

