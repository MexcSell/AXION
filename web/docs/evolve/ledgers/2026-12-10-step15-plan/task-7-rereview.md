# Task 7 re-review, fix round 1 (5b28d73b on s15-t7)

Scope: findings I1, I2, I3, M1-M6 of task-7-review.md, plus the lines the fix touches. Ruling used: progress.md "Ruling (T7 I1)" (`stale` = the shown line cannot go live as is, independent of earlier runs; separate `changed` flag).
Run here: `node --test --experimental-strip-types steps/f5-golive.test.ts` gives 18/18 pass. Not run: the full runner suite and tsc (implementer reports 893/893, tsc 0). I also ran `scrubSummary` on the new 8-key summary; it passes unchanged (so the extra `changed` key is not dropped or refused by the summary bounds).

## Findings

- **I1 ✅.** `stale(now, isAncestor, commitInGitDir = true)` (f5-golive.ts:377) is true when there is no staged sha, the sha is not a commit in the named git dir, or live or evolve/main is empty or not an ancestor. It reads no earlier run.
  - In `runWith`, `staleNow = isStale || line === null` (:261), so a scrubber-dropped line or a line that fails `goliveLine` is stale too, which matches "cannot go live as is".
  - `changed(prev, now)` is false with no previous run. `isChanged` additionally requires live, main and sha all readable (:249).
  - The ancestry map keys (`${a} ${b}`) in `runWith` and in the `stale` callback are the same string, so the lookup always hits.
  - The test with three bad runs (still stale each time), then a new staged sha (stale false, changed true), then changed false, covers the ruling. The old one-event test is gone.
  - The summary now has 8 keys and goes through `scrubSummary` unchanged. The server's `goliveOf` reads only `stale` and `check_*`, so the extra key is ignored there. Surfacing `changed` is a Task 10/11 matter per the ruling.
- **I2 ✅.**
  - `realIo.history()` reads `runnerPaths().history` itself. ENOENT gives `[]` and any other error gives `null`.
  - `runWith` uses `io2.history().catch(() => null)` and `outcomeOk = hist !== null && outcomeCheck(hist)`.
  - `outcomeCheck` returns false for a live end line with no mission. Every real live end line carries `mission` (loop.ts:887, 1518-1525, 1860), so this cannot cause a false failure.
  - The line parser is identical to `readHistory` (effects.ts:1367). A torn line is skipped in both, which is accepted.
  - Tests cover unreadable history (null), a directory at the history path (null), a missing file ([]), and a missing mission.
- **I3 ✅.**
  - `runnerFree` returns true if `fx.holdsLock()`. Otherwise it returns true only if `readFile` throws ENOENT. A successful read of any content (a pid, an empty file, junk) gives held, and any other read error gives held.
  - This is stricter than the `^[1-9]\d*$` check I asked for, never looser. It is consistent with `acquireLock`, which refuses such a file, and the runner releases by `unlink` (guard/effects.ts:82, 106), so a healthy idle runner leaves no file and the check does not get stuck failing.
  - Tests cover an empty file, junk, a directory at the lock path, a missing file, and a pid file.
- **M1 ✅.** `validGoliveDir` (:334-336) is the server's rule exactly. The regex is character for character the same as `GOLIVE_DIR` (evolve-missions.ts:983), with `length <= 200` (zod `.max(200)`) and no `.` or `..` segment (the server's `.refine`).
  - It is applied to both the git dir and the worktree (`dirname`) in `goliveLine`, and to the git dir in `commitIn`.
  - The regex has no `m` flag, so `$` does not match before a trailing newline in JS.
  - The test covers a relative path, space, `..`, `.`, `//`, trailing slash, `%`, `:`, a quote, 201 characters and `/`.
- **M2 ✅.** `incomingRef === evolve-step${n}` is required, the same refine the server uses. Otherwise `sha` is null, so there is no line, stale is true, and no state is written. A test covers it.
- **M3 ✅.** `commitIn` rejects an invalid git dir or non-sha40 before running anything. It then runs `execFile('git', ['--git-dir', gitDir, 'cat-file', '-e', `${sha}^{commit}`])`.
  - The argv is fixed, there is no shell, and the git dir starts with `/` so it cannot be read as an option. It is read-only and is run against the named git dir, not the agent repo.
  - `.catch(() => false)` makes any failure mean no line and stale. realIo tests cover a present sha, an absent sha, and a nonexistent dir.
- **M4 ✅.** A missing staged ref gives stale true, no line, `sha12: 'none'`, and no state write. `writeState` is called only when live, main and sha are all readable, so a partial read never moves the baseline and the next run cannot report a false move. Tests cover it, including the baseline staying unchanged when live is null or a git read throws.
- **M5 ✅.** The temp name is `golive.state.<pid>.<6 random bytes hex>.tmp`, created with mode 600 in the step's own dir, then `rename` (atomic on the same directory). Two concurrent runs cannot share a temp. The name does not end in `.json`, so the step scrubber's `jsonFiles` never reads it, even if one is left behind.
- **M6 ✅.** Tests cover `liveCommit` null, `liveCommit` throwing, `fx.liveSha` throwing, and `isAncestor` throwing. Each gives `merged` false and stale true. The first three also confirm that no state is written.

## Specifically checked

- **Read errors fail closed.**
  - History: any non-ENOENT error gives null, so `outcome` fails.
  - Lock: any non-ENOENT error gives held, so `runner` fails.
  - Git reads: `exec` never rejects, and non-zero or timeout gives false or null. Each of `liveCommit`, `liveSha`, `isAncestor`, `commitIn` and `runnerFree` is also guarded by `.catch` in `runWith`.
  - `io.staged` and `io.scrub()` are not caught in `runWith`. A throw there reaches command.ts's catch, which exits 1 with no event and no line, so it is fail closed.
- **Printed line.** `goliveLine`'s template is untouched. The byte-for-byte test against step 14's go-live 2 line still passes. The only change is the allow-list, which is now the server's set (a subset of the old one).
- **State file.** It is written only after the event was stored, only on three full reads, through a unique temp plus `rename`.

## New defects

No new Critical or Important. Nits, no action needed:
- The header comment at f5-golive.ts:5 still lists the summary keys without `changed`.
- A failed `rename` or `writeFile` leaves a stray `.tmp` file. It is harmless (never read, 600, in F5's own dir).
- In the multi-run test, the `last` variable and its final `assert.ok` do nothing.

## Out of scope (Critical only)

None.

## Verdict

✅ Approved. I1, I2, I3 and M1-M6 are all fixed correctly, with no new Critical or Important finding. Test file run here: 18/18 pass.
