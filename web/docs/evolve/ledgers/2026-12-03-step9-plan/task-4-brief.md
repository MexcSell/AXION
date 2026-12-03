### Task 4: `evolve/golive.sh` and its tests

**Files:** `evolve/golive.sh` (new, executable), `evolve/guard/golive.test.ts` (new, the `install-lib.test.ts` pattern:
fake `axion-evolve`, `axion-guard`, `systemctl`, `git`, `install.sh` on PATH; a JSON state; a call log; one-shot failures).

Behaviour exactly as design §4 (steps 1-9, exits 0/2/3/4/5/6/7). Details:
- Usage: `evolve/golive.sh <git-dir> <sha> <incoming-ref>`; env `EVOLVE_ROOT` (default `/srv/axion-evolve`), `AGENT_REPO`
  (default `$EVOLVE_ROOT/repo.git`), `INSTALL_SH` (default `$(dirname "$0")/install.sh`), `GOLIVE_POLL_S` (10),
  `GOLIVE_WAIT_S` (5400).
- Live commit: the `commit:` line under `active slot:` of `axion-guard status`. Deploy in progress: a line starting `pending
  (deploy in progress)`. Runner idle: `axion-evolve status` lines `runner lock: free` and `guard: idle`. Already paused: the
  `paused: YES` line.
- Pause reason: `golive <sha12>`. Resume only if this script paused.
- Every step prints one line `golive: <step>: <result>`; the last line is the summary or the failure with the exit code and
  what state the host is in (runner stopped/started, paused or not, installed = ?, live = ?).
- [ ] One test per exit path (0, 2 ×3 causes, 3 before and 3 after the wait, 4, 5, 6, 7 with the re-install of live) and one
      for "already paused → not resumed"; `bash -n` and shellcheck if installed.
- [ ] Commit.

## Waves

- Wave A (parallel): Task 1 (worktree `/home/luca/AXION-s9`, branch `evolve-step9`) ∥ Task 4 (worktree `/home/luca/AXION-s9g`,
  branch `evolve-step9-golive`, merged into `evolve-step9` after review).
- Wave B (parallel, after Task 1): Task 2 (`/home/luca/AXION-s9`) ∥ Task 3 (`/home/luca/AXION-s9w`, branch
  `evolve-step9-web`, merged after review).
- Then the final whole-branch review, one fix wave, and go-live with `golive.sh` after step 8 closes (S9-R8).
