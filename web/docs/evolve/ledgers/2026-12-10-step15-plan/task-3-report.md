# Task 3 report: runner rules, pins, step scrubber and the `step` command

Status: DONE (one commit, 02b8b22b on evolve-step15). The untracked evolve/runner/steps/fixtures/ was left alone.

## What was built
- evolve/runner/steps/rules.ts: resolvePool, checkPool, PINNED, codePins, checkPins, rulesSha256 (as in the brief).
  - Pool ids are the reserve file's tasks (the file whose `version` field equals reserveVersion: reserve.json, then reserve-v1..v30.json) minus the tasks of the excluded set's named splits (the tasks file whose `version` equals excludeSet.version; a file without a version is 1).
  - poolSha256 = sha256 of the sorted ids joined by "\n" (no trailing newline). The brief did not fix the format; the controller must use the same one if it computes the hash by hand. `step freeze` prints the computed hash and count in its refusal (no ids).
  - checkPool also requires the reserve's benchBase to equal rules.pool.benchBase (otherwise 'pool-changed'). An unreadable or missing file is 'pool-changed'. The error text for an unresolvable pool is a fixed text.
  - codePins is the git blob sha computed in node (sha1 of "blob <len>\0" + bytes; equals `git hash-object`, tested). checkPins returns the paths that differ: a changed or unreadable pinned file, a PINNED path the pins lack, a pin path that is absolute or has `..` (never read).
- evolve/runner/steps/scrub.ts: stepScrubber(root, stepsDir) = forbiddenUnion + scrubber over root/evolve/bench/{tasks,reserve}[-v<k>].json plus every *.json in <stepsDir>/<n>/ and its subdirectories (lenient reading: a list of tasks, or an object with tasks or qualified; ids, M-<n> missions, judge/hidden tests, checkNames, skipped, dropTests). Fails closed with a fixed text on a .json it cannot parse (the build log is not .json and is ignored). scrubSummary as in the brief (drops object, null and mixed-list values and keys the scrubber would change; cuts strings to 80; null on a wrong shape).
- evolve/runner/steps/command.ts: stepCommand(fx, argv, out, err, deps?) with create, freeze, golive, status and run F2..F6 (the only importer of the f*.ts stubs). Optional 5th argument `{root, stepsDir}`; defaults are the installed tree (three levels above command.ts, i.e. the Guard copy when installed) and <AXION_GUARD_ROOT or /srv/axion-evolve>/steps. cli.ts passes stepsDir from its paths.
  - Usage errors exit 2 (with the usage text); refusals and failures exit 1; every local check happens before any CLI call (an image whose config lacks `steps` gets only the config call and exit 1).
  - create: scrubs title, goal and design before stepCreate; reports how many of the 3 texts the scrubber changed.
  - freeze: parseStepRules, resolvePool, hash/count compare (exit 1, no CLI call on a difference), base check, codePins(installed root), stepFreeze; also checks the server's hash equals rulesSha256.
  - golive: absolute path (no `..`, no control chars, at most 500) that is an existing directory; incomingRef = evolve-step<n>.
  - status: step state, design state, rules version and hash, pool ok/pool-changed, pins ok/differ (paths), pending request functions. It does not print title, goal or design.
- Stubs f2-build.ts .. f6-release.ts: `not built` to err, return 2.
- cli.ts: parseArgs `case 'step'` (argv passed through), one `case 'step'` in main, usage lines in USAGE and in the header.

## Deviation from the brief's premise (needs the controller's eye)
evolve/runner/stepcli.ts did NOT contain parseStepRules, parseStepRequest or canonicalJson (only checkStepSummary). I added verbatim host copies there (parseStepRules, parseStepRequest, canonicalJson, StepInputError, STEP_RULE_RANGES, STEP_NUMBER_BOUNDS, STEP_TEXT_BOUNDS, STEP_RULES_INVALID, STEP_REQUEST_INVALID, isHex), with type-only imports from shared/. The parity test is a new, non-DB server test: server/test/evolve15-runner-copies.test.ts (4 tests pass under vitest). Later tasks can import parseStepRequest from stepcli.ts.

## Notes for later tasks
- PINNED lists evolve/runner/steps/select.ts, which does not exist yet: codePins (and so `step freeze`) throws a fixed text until a later task creates it. That is intended (the pin must name a real file).
- The design text in S15-R2 names `steps/calibrate.ts`; the brief and PINNED say `steps/f3-calibrate.ts`; I followed the brief.
- The scrubber is built once per call from the disk state; callers should build one per use (F2's build writes new files).

## Tests
- cli.test.ts + steps/*.test.ts: 55 pass. Full runner suite (`*.test.ts steps/*.test.ts`): 875 pass, 0 fail. `cd server && npx tsc --noEmit -p .`: clean (server tsconfig includes the new server test, which pulls in stepcli.ts). Server DB tests were not run.
- All fixtures are synthetic (9xx ids, made-up shas); no output or error names an id (asserted in command.test.ts and rules.test.ts).

## Fix round 1
- I1: stepScrubber's closure now applies normalizeLines before and after the scrub (as cleanText does), so scrubSummary strings are covered too. New test: ZWSP-split id, fullwidth id, ZWSP and soft-hyphen missions.
- I2: golive --git-dir mirrors the server's GOLIVE_DIR regex and 200-character cap (with no `.` or `..` segment) and requires an existing directory holding a HEAD file and an objects directory; every refusal is exit 2 with no CLI call. Test covers relative, `..`, `.`, missing, plain non-git dir, quote, space, `;`, `$`, backtick, trailing slash, over-long path, missing HEAD, missing objects.
- M1 (chose the fixed-word option): the catch-all prints `failed (<error name> <error code>; details withheld)` (name and code only if they are plain identifiers), never a message. Test throws an error whose message holds a path and an id.
- M6: the refusal word is cut to 40 characters (tested).
- M8: named test checkPins({}, root) returns every PINNED path.
- Not done (not asked): M2 to M5, M7.
- Tests: cli.test.ts and steps/*.test.ts 59 pass; server tsc --noEmit clean. No vitest run.

## Fix round 2
- scrub.ts: the lenient reader now concatenates every present list among `tasks`, `qualified` and `qualifying` (build-tasks' --qualified-out writes `qualifying`), and still takes `dropTests` and `skipped`; header comment updated.
- Test: a file shaped like --qualified-out (a 9xx id, its mission and a check name are all scrubbed) and a file with `tasks`, `qualifying` and `qualified` together (ids and missions from all three lists are scrubbed).
- Tests: cli.test.ts and steps/*.test.ts 60 pass; server tsc --noEmit clean. No vitest.
