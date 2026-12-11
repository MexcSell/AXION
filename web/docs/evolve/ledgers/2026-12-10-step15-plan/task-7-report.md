# Task 7 report: F5, the go-live preparation (S15-R7)

Branch s15-t7, worktree /home/luca/AXION-s15-t7. Commits: see `git log` (two: the module and tests; then the lock probe / GUARD_BIN / runWith fix).
Tests: f5-golive.test.ts 14 tests; full runner suite 889 pass, 0 fail; `cd server && npx tsc --noEmit -p .` clean.

## What was built
- `evolve/runner/steps/f5-golive.ts`: `goliveLine`, `nextLetter`, `oldSession`, `stale`, `parseLiveCommit`, `outcomeCheck`, `realIo`, `run(fx,args,out,err)` (4 params, delegates to `runWith(fx,args,out,err,io)` which the tests call).
- `goliveLine` equals step 14's go-live 2 line byte for byte (test). It throws on any unsafe path (only `[A-Za-z0-9_.@%+=:,/-]`, no `..`), non-40-hex sha, bad old-session name, bad letter.
- Reads (all in `GoliveIo`, no shell, no free text in a command): live commit = `GUARD_BIN status` (`active slot:` then `commit:`, as golive.sh); staged = `git --git-dir <repo.git> rev-parse refs/heads/evolve-step<n>` (ref name re-validated); ancestry = `git --git-dir <controller git dir> merge-base --is-ancestor` (as golive.sh); evolve/main = `fx.liveSha()`; history = `fx.readHistory()`; sessions = `tmux ls -F '#{session_name}'` (none = []); runner lock = read of runner.lock's first line (the probe `axion-evolve status` uses; the lock is never taken; `fx.holdsLock()` counts as free).
- The event: fn F5, actor runner, summary `check_runner, check_merged, check_outcome, check_sessions (always true), stale, sha12` ('none' without a staged ref), textMd = the line (null when no staged ref, or when the scrubber would change it). Summary goes through `scrubSummary`. Exit 0 once recorded; 2 with a fixed text without a golive record or with args; 1 when the image has no `steps`, or the event is refused.

## Decisions / concerns for the controller
1. `merged` = live AND evolve/main are ancestors of staged (brief says live; design says "evolve/main is merged, live an ancestor"). Stricter than golive.sh by the main part.
2. `outcome` also fails when the newest live change's outcome line is `reverted`/`revert_filed` (golive.sh would stop with exit 3). No live end line = ok.
3. stale baseline = the previous F5 run's triple, kept in `<steps dir>/<n>/golive.state` (JSON, not *.json so the scrubber union never reads it; written atomically after the event was stored). Consequence: stale is true for ONE event only (the run that sees the move); the next run compares against the new triple and shows false, though the newest line is by then correct for the new state. The server shows only the newest F5 event. If the owner wants "stale until acknowledged", the baseline must instead be the triple at which the owner last saw a line; this is the controller's call. A 3-run test pins the current behaviour.
4. Stale rule: staged changed, or live/main moved and are no longer both ancestors of staged. First run = not stale.
5. `oldSession` orders numerically (n, then letter), so golive9a is older than golive14a (plain string order would get this wrong); only names matching `golive<1-4 digits><letter>` count (the name goes into the line). `nextLetter` = letter after the highest in use for that step (a, c -> d); throws a fixed text at z (the line is then not shown, event still recorded).
6. Actor is always `runner`, also when run from the CLI.
7. command.test.ts line 63: the stub loop no longer lists F5 (it asserted 'not built'). Every wave-3 task will touch that same line: expect a merge conflict, resolve by removing all filled-in functions from the list.
8. tmux: axion-evolve.service has no PrivateTmp and no User= (runs as root), so it sees root's tmux socket; a controller running F5 as another user would see no sessions (no kill prefix, letter a). Report only.
9. No server DB tests added; none run.

## Fix round 1
- I1: `stale(now, isAncestor, commitInGitDir = true)` (the pure function's signature changed by the ruling) is true exactly while the line cannot go live: no staged commit, live or evolve/main unreadable or not an ancestor of staged, or the sha not a commit in the git dir; also true whenever no line is shown. It does not read the previous run. New summary boolean `changed` = triple differs from golive.state (false on the first run, and false when any of live/main/staged was unreadable). Tests: still-bad line stale on every run; fixed staged change stale false + changed true, next run changed false.
- I2: `GoliveIo.history()` reads runner-history.jsonl itself: missing file = [], any other error = null = outcome fails; a live end line with no mission fails.
- I3: runner lock free only when the lock file is missing (ENOENT) or this process holds it; any other read error, empty file, or a non-pid first line is held (tests incl. a directory at the lock path).
- M1: line allow-list = server's GOLIVE_DIR regex, 200 chars, no . / .. segment (local copy `validGoliveDir`; command.ts on this base does not export it). M2: incomingRef must equal evolve-step<n>, else no line, stale true. M3: `git --git-dir <dir> cat-file -e <sha>^{commit}` (`GoliveIo.commitIn`) before the line; failure = stale true, no line. M4: missing staged ref = stale true, no line, no state written (state is written only when live, main and staged were all readable). M5: temp state file named with pid + random. M6: tests for unreadable live, main and an ancestry error (merged false).
- Files: evolve/runner/steps/f5-golive.ts, f5-golive.test.ts. command.test.ts untouched.
