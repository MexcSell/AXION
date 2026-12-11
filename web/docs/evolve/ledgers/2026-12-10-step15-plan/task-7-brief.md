### Task 7: F5, the go-live preparation (S15-R7); wave 3

**Files:**
- Replace the stub `evolve/runner/steps/f5-golive.ts`.
- Test `evolve/runner/steps/f5-golive.test.ts`.

**Interfaces:**
- Consumes: `stepState` (golive: `gitDir`, `incomingRef`); `axion-guard status` (live commit) as `golive.sh` reads it; the
  agent repo's refs; `runner-history.jsonl` (the newest live `end` line and its `outcome`); `tmux ls`; `stepEvent`.
- Produces:

  ```ts
  export type GoliveCheck = { name: 'runner' | 'merged' | 'outcome' | 'sessions'; ok: boolean };
  export function goliveLine(o: { n: number; letter: string; old: string | null; worktree: string; gitDir: string; sha: string }): string;  // the exact format
  export function nextLetter(sessions: string[], n: number): string;   // 'a' when none of golive<n>[a-z] exist, else the next unused
  export function stale(prev: { live: string; main: string; staged: string }, now: { live: string; main: string; staged: string }, isAncestor: (a: string, b: string) => boolean): boolean;
  export async function run(fx, args, out, err): Promise<number>;  // run F5: one F5 event {checks, stale, sha12} with the line in textMd
  ```

  `worktree` is `dirname(gitDir)`. The old session is the newest `golive*` session by name order; none gives no prefix.

- [ ] **Step 1: Write the failing tests.**
  - `goliveLine` for step 14's go-live 2 inputs (`n` 14, letter `b`, old `golive14a`, worktree `/home/luca/AXION-s14`, sha
    `88cc7774d9ec...` full) equals the string the controller handed over. The controller gives you that exact line.
  - No old session gives no `tmux kill-session` prefix.
  - `nextLetter(['golive15a','golive14b'], 15)` is `b`.
  - `stale` flips when live moves to a commit that is not an ancestor of staged, and when staged changes.
  - The four checks:
    - a held runner lock fails `runner`;
    - a missing outcome line fails `outcome`;
    - sessions never fail.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the test.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): F5, the go-live preparation: four checks, the line, stale (S15-R7)`.

