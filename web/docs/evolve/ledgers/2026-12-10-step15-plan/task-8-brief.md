### Task 8: F6, the release writing (S15-R8); wave 3

**Files:**
- Replace the stub `evolve/runner/steps/f6-release.ts`.
- Create `evolve/runner/steps/fixtures/step14-events.json` (aggregates only, written by you from the step 14 report's facts:
  version 1.11.0, date 2026-12-10, checks 7 of 8, check 6 failed, 45 changes all kept, reserve 38, screening 114 of 114, v5 16
  train and 8 holdout, weekly minimum 120, cycle reserve 110, migration 0074).
- Test `evolve/runner/steps/f6-release.test.ts`.

**Interfaces:**
- Consumes: `stepState` and events (or `--fixture <file>`); `outcomes.jsonl` (counts by outcome, from the step's first event
  time); `stepScrubber`.
- Produces:

  ```ts
  export function releaseTexts(f: ReleaseFacts): { versionSection: string; unreleased: string; readmeLine: string; notes: string; commands: string[] };
  export type ReleaseFacts = { version: string; next: string; date: string; step: number; title: string; checksPassed: number; checksTotal: number;
    failed: string[]; items: string[]; changes: { total: number; kept: number } };
  export async function run(fx, args, out, err): Promise<number>;  // run F6 [--fixture <file>] → files in <stepsDir>/<n>/release/ and one F6 event
  ```

  `commands` are, in order:
  - `git push origin main`;
  - `git tag -a release_<v> -m "AXION <v>: evolution step <n> (<title>)" <sha>`;
  - `git push origin release_<v>`;
  - `gh release create release_<v> --repo MexcSell/AXION --title "AXION <v> — Evolution step <n>: <title>" --notes-file <notes>`.

  `<sha>` is left as a placeholder for the controller.

- [ ] **Step 1: Write the failing tests.**
  - The fixture's notes contain 1.11.0, 2026-12-10, "Seven of the eight exit checks pass", "45 changes, all measured as kept",
    and each item.
  - The README line equals `**Version:** 1.11.0 (2026-12-10); 1.12.0 in progress.`.
  - The VERSION section's heading is `## 1.11.0 (2026-12-10)`.
  - A 9xx id in an item is scrubbed.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the test.** Expected: pass.
- [ ] **Step 4: Commit.** `evolve(15): F6, the release writing, with step 14's fixture (S15-R8)`.

