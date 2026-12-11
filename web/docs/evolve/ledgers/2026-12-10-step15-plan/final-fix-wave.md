# Final fix wave (controller list; binding)

Source: final-review.md (same directory). Fix all items below in /home/luca/AXION-s15 on evolve-step15, with tests.

1. **C1 (Critical): golive git dir.** `evolve/runner/steps/command.ts` (~:125) must accept a worktree gitfile path.
   New rule (runner side, used by `step golive` and by F5's `validGoliveDir`/`commitIn` path checks wherever they demand
   HEAD+objects): the path passes the existing GOLIVE_DIR regex and 200-char cap, its last segment is `.git`,
   `git --git-dir <g> rev-parse --git-dir` exits 0 (fixed argv; accepts a gitfile), and `<dirname(g)>/evolve/golive.sh` exists.
   Keep the server's stored-value check as is (regex + cap). Tests: a real `git worktree add` path in a temp repo passes;
   a plain dir, a missing golive.sh, a non-`.git` last segment fail (exit 2, no CLI call). Confirm F5's printed line for a
   worktree path is `cd <worktree> && evolve/golive.sh <worktree>/.git <sha> evolve-step<n>` in step 14's exact format.

2. **I1 (Important): a newer draft must not take over a running step.** The governing step served by `step-state` is the
   newest step in state `frozen` (not closed/abandoned) if one exists, else the newest draft. A newer draft is still listed
   on the site and can be edited/published, but screening, F5 refresh and request serving follow the governing step.
   Add a mission CLI command `step-close` (number, outcome `closed` | `abandoned`; forward-only state move; one event,
   aggregates only) with its effects wrapper and `axion-evolve step close --number <n> --outcome closed|abandoned`
   (owner runs it at step close). DB tests for step-state's governing choice and step-close; runner tests for the wrapper
   and the command. Requests for a non-governing step are left pending (not refused) until that step governs.

3. **F6 secrets fail closed.** If `fx.secrets()` cannot be read, F6 refuses (exit 1, one fixed refusal line, no files written)
   instead of skipping redaction. Test.

4. **Early tick wording and window (ledger N1/N2/N3).** Reword the selfImproveTick comment, the ruling text in comments and the
   test name so a Settings pause / PAUSED / loop stop is said to hold the early part too. The early part's no-step cache is
   5 minutes (the late part keeps 1 h). Fix the tick.ts comment that says steps only come from the command line, and the
   evolve-missions.ts (~:1005) comment that says the wrapper checks `since` (or make effects.ts `stepEvents` check it — prefer
   adding the check).

5. **`self-improve --now`** must not be answered by the early step part: the early part runs, then the cycle path continues as
   before; `--now`'s exit status reflects the cycle, not the step work. Test.

6. **Version-floor mission id.** The four added lines naming build-tasks' version-floor mission id (see final-review.md
   Minor 9 for where) must not spell the id: import or export the floor constant from evolve/bench/build-tasks.ts and refer to
   it by name in code; comments and test names say "the builder's floor".

Do not change anything else. All five pinned modules may change (no freeze has happened yet).

Verify: `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts` (1 root skip expected),
`cd server && npx tsc --noEmit -p .`, `cd web && npx tsc --noEmit -p .` if web is touched. Commit by path, no attribution lines.
List every DB test file the controller must run.
