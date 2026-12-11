# Task 9 re-review (fix round 1, ac62ab5a)

Test run: `node --test --experimental-strip-types steps/f2-build.test.ts` -> 17 tests, 16 pass, 1 skipped (non-root test, host is root), 0 fail. No docker run, nothing edited.

## Findings
- I1 ✅ `--version` with a mission below 161 -> usage, exit 2 (f2-build.ts:204, before the root check). countsOf counts only skips whose mission is in F2's candidates (170-186). Tests at f2-build.test.ts:212 (v3) and :133 (v2).
- I2 ✅ EMAIL needs an alphabetic TLD (34); pins do not match (test). Outputs: secrets over tasks/qualified/build.log, emails over tasks/qualified (337); a hit gives a count-only event and err, exit 1. No match text printed anywhere.
- I3 mostly ✅, but see N1 and N2. Re-list after removal, ok/left counts in the event, `rm -f -v`, pre-clean refusing with exit 1, exit 1 when anything is left, tests for failing list and leftover. Signal handler present but flawed (N1).
- M1 ✅ candidates.json = {tasks: [], skipped: [{mission}...]} 0600; scrub.ts `leniently` reads it (every *.json in the step dir, `skipped[].mission`). Written before the child, after the secret/email scan of request texts.
- M2 ✅ chmod 0600 of tasks.json/qualified.json right after the child (also on nonzero exit). Only skipped if spawn itself throws (negligible; dir is 0700).
- M5 ✅ isInjected = true or non-empty string; test.
- M6 ✅ every inherited AXION_GUARD_* dropped, the two F2 values set.
- M7 ✅ wx lock with pid; live pid or EPERM or unreadable/empty -> refuse (fail-safe); ESRCH -> stale takeover; removed by the outer finally on every path after take (return, throw), and in the signal handler. Minor: two runs reclaiming one stale lock at once can both win (unlink then wx race); needs two simultaneous F2s on a dead lock, ignore.
- M8 ✅ usage and header mention --version 2|3 and the v2 cap.

## Cleanup selectors (host-safety question)
- Prefix check: `^axion-t\d{1,4}t$` or throw. Every match requires the listed name (container name, or Repository:Tag) to startWith the prefix. Live names (`axion`, `axion-...`, `axion-live`, `axion-trial-edge`) have no `axion-t<digits>t` start, so no live name matches.
- Fully dangling `<none>:<none>` images: name is `<none>:<none>`, does not start with the prefix, never matched, never removed. "Untagged" here means `axion-t<n>t-...:<none>` (a prefixed repository with no tag); the prefix is established by the Repository column, the ID is only the handle. So an unrelated dangling image id can not be removed.
- Residual: for such an entry the removal is `docker rmi -f <id>`. An image id is shared by every tag on that image; `rmi -f <id>` untags all of them. If a live tag pointed at the same id (a fully cached identical build), the live tag would go too. Tagged entries use `rmi -f repo:tag`, which only untags that name (safe). Docker rarely produces `repo:<none>` for a locally built image (digest-only refs), so this is narrow, but it is the one place a non-trial reference can be touched. See N2.
- Containers: `rm -f -v <name>` by prefixed name only (names cannot be id-prefixes: `axion` is not hex).

## New findings in the touched lines
- N1 (Important) Signal handler, f2-build.ts:313-316, 351. (a) Not once: the handler starts `cleanup()` at once, and on a tty Ctrl-C the child dies from the same signal, so the main flow reaches `finally` and runs a second, concurrent `cleanup()` (plus an event) while the handler's is still running; SIGINT then SIGTERM also runs two handler cleanups (no done flag). Concurrent sweeps stay prefix-only, so this is not an isolation breach, but "runs cleanup once, no re-entrancy" does not hold. (b) If only the parent gets SIGTERM (`kill <pid>`), the child build-tasks is not signalled (spawn child is not killed by the parent's exit; the comment about the process group holds for tty Ctrl-C only). The handler cleans, unlinks the lock and exits 143 while the build keeps running, re-creating trial images/containers after the cleanup and writing into the step dir with no lock held. (c) After the handler wins the race the exit code is 130/143 only if process.exit runs before the caller returns; on the main-flow-first path the caller gets 1. No test covers the handler. Fix: keep the child handle (or a kill callback from the Spawner), on signal set a `stopping` flag, kill the child (SIGTERM, wait for close), let the one `finally` do the single cleanup, unlink the lock, then exit with the signal's code; make a second signal a no-op.
- N2 (Important, narrow) By-id removal uses `rmi -f <id>` (line 110). Use `rmi <id>` without -f for the `:<none>` case (it fails with a conflict when another tag shares the id, and that shows as imagesLeft, exit 1), or delete by `repo@digest` using {{.Digest}}. Test fixture `axion-t915t-old:<none>` with a shared-id live tag would pin this.
- Minor: EMAIL's local-part class before `@` makes test() quadratic on a very long run of [A-Za-z0-9._%+-] with no space (a minified blob in an output); not new in kind, mention only.

## Out of scope Critical
None.

## Verdict
All listed findings I1, I2, I3, M1, M2, M5, M6, M7, M8 fixed in substance; I3's signal part is incomplete (N1) and the by-id removal is wider than needed (N2). No Critical. Verdict: needs a small second fix (N1, N2) before approval; isolation of the cleanup to trial names holds.
