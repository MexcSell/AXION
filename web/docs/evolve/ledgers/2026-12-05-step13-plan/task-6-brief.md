### Task 6: the reserve transform and the v4 selection (S13-R1, S13-R3)

**Files:**
- Modify `evolve/bench/build-tasks.ts` (export `seededOrder`).
- Create `evolve/bench/reserve.ts` and `evolve/bench/reselect.ts`.
- Test: `evolve/bench/reserve.test.ts`, `evolve/bench/reselect.test.ts`.

**Interfaces:** Produces:
- `reserveOf(qualified: unknown, current: BenchTaskSet, o: { benchBase: string; built: string }): BenchTaskSet`.
  - It requires `qualified.version === 3`, `qualified.benchBase === current.benchBase`, and `dropTests` equal as sets.
  - Its tasks are the qualifying tasks not in `current`, in file order, with `split: 'train'`.
  - The result has `version: 3` and `skipped: []`, and is checked with `parseTaskSet`.
  - CLI: `node reserve.ts --qualified <file> --tasks <tasks.json> --base <40hex> --out <file>`. It writes like `build-tasks.ts` and prints `reserve: <n> tasks`.
- `selectV4(o: { v3: BenchTaskSet; reserve: BenchTaskSet; counts: Record<string, { solved: number; of: number }>; benchBase: string; built: string; train?: number; seed?: number }): { set: BenchTaskSet; observedVarying: number; v3ObservedVarying: number }`.
  - **Candidates:** v3's train tasks and the reserve. A repeated id or a candidate without counts throws, with no id in the text.
  - **Order:**
    - p̃ = (solved + 1) / (of + 2), and info = p̃(1 − p̃);
    - varying = 0 < solved < of;
    - varying tasks first by info, descending, then the rest by info, descending;
    - ties by position in `seededOrder` of the sorted candidate ids (seed `SPLIT_SEED`).
  - **The set:**
    - train = the first `train ?? 16`;
    - holdout = v3's holdout task objects, unchanged;
    - `tasks` = train in rank order, then holdout in v3's order;
    - `version: 4`, `dropTests: v3.dropTests`;
    - `skipped` = v3's entries whose mission belongs to no candidate, plus one `{mission, why: 'left out: less informative'}` per mission of each unchosen candidate (deduplicated);
    - the result is checked with `parseTaskSet`.
  - **The counts it returns:** `observedVarying` = varying tasks in train; `v3ObservedVarying` = varying tasks among v3's train tasks.
  - **CLI:** `node reselect.ts --v3 <file> --reserve <file> --counts <file> --base <40hex> --out <file>`. It prints only `v4: <t> train (<k> observed varying; v3 had <j>), <h> holdout`.

- [ ] **Step 1: failing tests:**
  - `reserveOf`, on a synthetic qualified file with 5 tasks (2 in `current`) → 3 tasks in order, all train, base set, and `parseTaskSet` passes. It throws on a base mismatch or a drop mismatch.
  - `selectV4`:
    - ranking: a varying task at 9 of 10 ranks above a 3-of-3 task; ties keep the seeded order and are deterministic;
    - holdout is byte-identical (`JSON.stringify` equal per task);
    - a chosen reserve task's mission is not in `skipped`; an unchosen v3 train task's missions are, with the fixed reason;
    - errors: a repeated id throws; a missing count throws.
  - `seededOrder` is exported and unchanged for an existing input.
- [ ] **Step 2:** run the tests and see them fail. **Step 3:** implement. **Step 4:** `cd evolve/bench && node --test --experimental-strip-types *.test.ts` passes.
- [ ] **Step 5: commit by path.** Message: `evolve(13): S13-R1/R3 the reserve transform and the v4 selection script (fixed before screening)`

---

## Waves

- **Wave 1:** Tasks 1, 2, 5 and 6 in parallel (no shared files).
- **Wave 2:** Task 3 (after 2 and 5).
- **Wave 3:** Task 4 (after 1, 2 and 3).
- **Then the whole-branch review** and its single fix wave.

## Controller steps up to go-live 1 (not tasks)

- **C1. The reserve file.**
  1. Run `reserve.ts` on the controller's qualified copy (checking its sha256 against the design's) with base R.
  2. Commit `evolve/bench/reserve.json`.
  3. Check that `parseTaskSet` passes and that it holds 34 tasks.
- **C2. The scrubber** (the reserve included) over the design, this plan and every new doc. The design's `data-stale` lines must be clean now.
- **C3. The suites:**
  - runner, Guard, and bench plus outcomes;
  - server vitest (`--maxWorkers=4`, the test env);
  - server and web tsc;
  - the e2e lane browser scripts `api-evolve-strategy.mjs` and `api-evolve-population.mjs`.
- **C4. The trial screening proof.**
  1. Build the trial Guard with the branch as its live ref.
  2. Use the runner's own `benchPrepare` and Guard test effects, with source reserve, on base R.
  3. Run one reserve task twice: as is, its judge passes; with its revert patch applied (a non-empty diff against R), it fails.
  4. Keep the console in scratch.
- **C5. The go-live 1 checks and line.** Check:
  - the runner state;
  - evolve/main is merged;
  - the last live change has its outcome line.

  Then send the `golive.sh` line in a fresh tmux session. After the switch, run `git cat-file -e R^{commit}` in the live repo before the first chunk.
