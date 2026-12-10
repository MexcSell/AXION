# Task 3 report: reserveNext (S14-R1, S14-R2)

Status: DONE_WITH_CONCERNS (tsc note only)

Changed: evolve/bench/reserve.ts (reserveNext, parseNextArgs, mainNext; `--next` form dispatched in main; reserveOf and its CLI untouched),
evolve/bench/reserve.test.ts (5 new tests, synthetic ids t2xx, missions M-9xx, cut 940).

Behavior:
- qualified must be version 3 with `qualifying` and `dropTests` (strings), else fixed text; cut must be a non-negative integer.
- Per qualifying task in file order: id in prev -> rebuilt++ (judgeTests ignored); else no mission number > cut -> leftOutOld++;
  else id in any `old` set -> throw fixed text; else kept with split 'train'.
- Collision is checked only for kept tasks (a task with all missions <= cut that equals an old id is counted left-out, not thrown).
- Output: version prev.version, benchBase o.benchBase, dropTests from qualified, skipped [], parsed via parseTaskSet.
- CLI `--next ... --old a,b,c --cut n`: stdout is one JSON line {out, tasks, rebuilt, leftOutOld}; errors fixed (exit 1 runtime, 2 usage).

Tests: bench suite 64/64 pass (reserve.test.ts 10/10).
Concern: `tsc --noEmit -p server` cannot run cleanly in the s14 worktree (no node_modules; with a temporary symlink to the main tree's
node_modules, the only errors are two pre-existing `lucide-react` module-not-found in web/src/config; evolve/ is not in server's tsconfig include).
The temporary symlink was removed.

## Fix round 1

- Minor 1: the `--cut x` usage case now uses `[...ok.slice(0, 7), '--cut', 'x', ...ok.slice(9)]`, so it reaches the digit check (before it hit the repeated-option error).
  Confirmed by temporarily disabling the `--cut` regex check: the test failed (9 pass, 1 fail); restored with `git checkout`.
- Minor 4: every synthetic id and mission in the added tests is in the 9xx range (ids t9xx, missions M-9xx, older-set missions M-910..M-912, cut 940 unchanged); leak-check regexes updated.
- Bench suite: 64 of 64 pass.
