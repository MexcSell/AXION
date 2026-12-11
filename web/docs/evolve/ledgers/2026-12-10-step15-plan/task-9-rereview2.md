# Task 9 re-review 2 (fix round 2, b030fb3b)

Test run: `node --test --experimental-strip-types steps/f2-build.test.ts` -> 20 tests, 19 pass, 1 skipped (non-root), 0 fail. No docker, nothing edited.

## Items
- N1 signal handling ✅
  - Handlers (f2-build.ts ~313-319) only set `stopping` (130/143) and call `killChild`; a later signal returns at once (`if (stopping) return`); the handler never cleans.
  - defaultSpawn registers `onKill` synchronously in the Promise executor, so `killChild` is set before the first await. Kill = SIGTERM, then a 10 s unref'd timer SIGKILL; `end` (on 'close'/'error') clears the timer. A late kill after exit is harmless (`c.kill` on a dead child sends nothing).
  - Exactly one cleanup: the single `finally` (cleanup + one 'after' event), then `release()` removes both handlers. `cleanup()` and `emit()` never throw, so `release()` always runs. The old handler lock-unlink and `process.exit` are gone; the lock goes in the outer `finally`. Return `stopping || (ok && cleaned.ok ? 0 : 1)` gives 130/143, else 0/1. The caller sets `process.exitCode`, no exit race.
  - A signal before the spawn (pre-clean window, after handlers are on): `stopping ? null : spawn` skips the build, the finally cleans once, the lock is removed, the return is 130/143. Code path verified by reading; no test covers it (the tests fire the signal after the spawn started).
  - Handlers are installed after the lock, the scan and the candidates/log writes, before pre-clean. A signal in the earlier window uses the default action: nothing built yet, the lock is left, but it is stale and the next run reclaims it. Minor.
  - Pre-clean failure path: `release()` before the refusal, returns 1 (not the signal code if one arrived meanwhile). Fine.
  - Tests: SIGTERM -> killed 1, one 'after' event, 6 `docker ps` (pre-clean + one cleanup), lock gone, handlers 0, 143; with extra SIGINT/SIGTERM unchanged; SIGINT -> 130. Pin the behavior well.
- N2 ✅ `rmi` gets `-f` only when `ref === name` (a tagged prefixed name); an untagged `<prefix...>:<none>` entry goes by id without -f, so docker refuses when another tag shares the id; the failure is not counted as removed, the re-list still shows the entry (imagesLeft 1), `ok` false, run exit 1. The prefix is still established from the name column. Test (live tag sharing id3) matches; the fake docker models the refusal.
- Stale-lock minor ✅ with an accepted residual: re-read, unlink only if the pid still equals the dead pid seen, one retried `wx` create, the loser refuses before `go()`, so the outer finally does not remove the winner's lock (test checks it). Residual window: A re-reads P, B (also saw P dead) unlinks and creates its lock, A then unlinks B's lock and takes it, so both run. It needs two F2 starts on one dead-pid lock within the microseconds between a `readFileSync` and an `unlinkSync`; F2 is a single-operator, hand-run command (and the second run's pre-clean/cleanup is prefix-only). Acceptable; note that it is narrowed, not closed (the controller's "rename-based" wording in progress.md is not what was done; the compare-then-unlink was).

## New defects in the touched lines
None Critical or Important.
Minor / residual (no action needed for approval):
1. Grandchild: on a parent-only SIGTERM (`kill <pid>`) only build-tasks is signalled. build-tasks.ts:807 spawns the Guard CLI (`guard test`) as its own child with no signal forwarding, so that grandchild can outlive the kill and recreate trial containers after the cleanup. A tty Ctrl-C reaches the whole group. Pre-existing structure; the fix does what it was asked (kills the child). Cleanup is prefix-only and the next F2 pre-cleans first.
2. A signal run returns 130/143 even when its cleanup left something; the leftover is in the event and on stderr, but the exit code does not say 1. By design (the signal's code wins).
3. A signal landing after the child finished OK makes the run return 130/143 although the outputs are good. Harmless.
4. `cleanupTrial` collapses entries by name (Map key): two untagged images of one prefixed repo (`repo:<none>` twice) lose one id; the first sweep then leaves one, reported as imagesLeft/exit 1 (fail-closed). Not in the touched lines, rare.
5. No docker timeout in cleanup, so a hung `docker` would hold the run after the first signal (a second signal is ignored by design; the OS kill still works).

## Verdict
N1 ✅, N2 ✅, stale-lock ✅ (narrowed, residual window acceptable). No new Critical or Important. Approve Task 9.
