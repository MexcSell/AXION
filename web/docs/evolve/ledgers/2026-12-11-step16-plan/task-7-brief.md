### Task 7: F6 result, the repository id, and F3's fixes (S16-R7; S16-R10 items 5, 6, 7); wave 3

**Files:**
- Modify:
  - `evolve/runner/steps/f6-release.ts` and `f6-release.test.ts`;
  - `evolve/runner/steps/f3-calibrate.ts` and `f3-calibrate.test.ts` (the calibration path only);
  - `evolve/runner/config.ts` (`githubRepo` path);
  - `evolve/install.sh` (write `github-repo`).

**Interfaces:**
- Produces:
  - `axion-evolve step run F6 --result --step <n> [--attempt <k>]`: it writes `<step dir>/result.md` and an F6 event with
    `kind: 'result'` and the text in `text_md`.
  - The text has fixed sections in this order: Plan, Build, Batch A, Batch B, Selection, Decision, Shortage. It is built from
    the step's events only.
  - `release` events gain `kind: 'release'`.
  - `paths.githubRepo` = `<root>/github-repo`. `release` reads it; when it is missing or does not match
    `^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$`, the paste commands carry `<owner/name>` and one line says so.
  - `install.sh` writes the file from `git -C <worktree> remote get-url origin` (https or ssh form). It writes nothing when that
    fails.
  - F3 calibration: the mid band comes from `rules.select` (item 5). A failed run never removes an earlier
    `calibration.json` candidate (item 6).
- [ ] **Step 1: Write the failing tests.** These cover:
  - F6 `--result` on a 9xx event fixture, giving the sections in order;
  - the result text is scrubber-clean;
  - the event carries `kind`;
  - `release` with and without the repository file;
  - F3's band from rules;
  - an earlier candidate kept after a failing run.
- [ ] **Step 2: Implement.**
- [ ] **Step 3: Run the runner tests, and `bash -n evolve/install.sh`.** Expected: PASS, exit 0.
- [ ] **Step 4: Commit.** `evolve(16): F6 result text, repository id from the install, F3 band and candidate fixes (S16-R7; items 5-7)`.

