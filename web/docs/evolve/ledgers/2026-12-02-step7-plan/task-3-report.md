# Task 3 report: task set v2 builder, tasks-v1.json, forbidden union

Status: DONE (concerns below). Commits: b0019f15 (main work), plus a follow-up commit (revert origin from history, v1 pinned by sha256, unreadable subjects logged).

## Implemented
- `evolve/bench/build-tasks.ts`: pure `parseWentLive`, `historyFacts` (injected / hard / revert), `selectCandidates` (M-161+, minus injected incl. KNOWN_INJECTED_MISSIONS, reverts, commit subject `Revert*` or containing `injected`; plus CANDIDATES, never excluded), `selectTasks` (hard first, then seeded shuffle, deterministic, sorted by id; a stack is hard if any mission is), `splitStratified` (hard and others each 70/30). `buildTasks` options `version`, `max`, `hard` (cut tasks go to `skipped` with why). CLI: `--from-went-live <p> --history <p> [--max 20]` (exclusive with `--missions`; `--history` required with it); main reads went-live commit subjects with git (unreadable ones logged, not an exclusion) and prints the hard task ids in its summary.
- `bench.ts`: `BenchTaskSet.version?: 2`; `parseTaskSet` accepts absent/1/2, rejects others, returns `version: 2` only for 2.
- `effects.ts`: `benchTasksV1()` (file `../bench/tasks-v1.json`, option `benchTasksV1File`; ENOENT -> null; torn file throws). `loop.ts`: `RunnerEffects.benchTasksV1`.
- `selfimprove.ts`: `forbiddenUnion(sets)`; the one production caller of `forbiddenOf` (runCycle) now uses the union of v2 and v1 (when present). A v1 file that is there but unusable ends the cycle `error` (fail closed).
- `evolve/bench/tasks-v1.json`: `cp` of tasks.json (`cmp` identical at commit time; sha256 26a99dd2...0490; 8 tasks, built 2026-11-29T17:26:30Z). tasks.json unchanged.
- Fake effects in loop.test.ts, bench.test.ts, selfimprove.test.ts got `benchTasksV1`.

## Tests
`node --test evolve/bench/*.test.ts evolve/runner/*.test.ts`: 604 tests, 604 pass, 0 fail.
New: went-live candidates skip reverts and injected demos; historyFacts hard definition; more than max keeps hard first (deterministic); the split is stratified; buildTasks with hard + max (6 fixture missions, real git); parseTaskSet accepts version 2 and a v1 file (v1 pinned by sha256, benchBase, 8 tasks); parseArgs; main --from-went-live end to end (fake trial Guard); forbiddenUnion merges and sorts; S7-R9 cycle uses the union / unusable v1 fails closed; benchTasksV1 effect (missing -> null, torn throws, shipped copy parses).

## TDD evidence
- RED (builder): `node --test evolve/bench/build-tasks.test.ts` -> `SyntaxError: The requested module './build-tasks.ts' does not provide an export named 'historyFacts'`. RED (union): `node --test evolve/runner/selfimprove.test.ts` -> `SyntaxError: ... './selfimprove.ts' does not provide an export named 'forbiddenUnion'`. GREEN after implementation (above).
- Written after the implementation (not RED first): the S7-R9 cycle test, the `benchTasksV1` effects test, the parseArgs test additions and the `main --from-went-live` test.
- The stratified-split test run caught a real bug: `buildTasks` passed the hard mission ids where `splitStratified` needs task ids (a hard task got `holdout`); fixed with `hardIds`.
- Three expectations I corrected: (1) candidates test listed M-163 as kept although the fixture marks it injected in history; (2) the same test asserted M-165 stays in the no-subject case though its origin is revert; (3) buildTasks test expected 3 train of 4 (2 hard: 1+1, 2 others: 1+1 = 2).
- Review fixes: byte-equality of tasks.json and tasks-v1.json removed from the test (breaks at Task 7); the revert marker moved from an invented went-live `origin` field to the history lines (`origin: 'revert'` on claim/deploy/held lines, or `revertOf`), which loop.ts really writes.

## Self-review
- went-live lines carry only {at, mission, commit} (effects.ts:1156); the revert exclusion therefore uses history `origin`/`revertOf` plus the commit subject. If runner-history is trimmed the origin signal is lost; the subject check remains.
- Candidate selection is pure and tested with fixtures; no /srv access in tests.

## Concerns
- S7-R9 `since`: runCycle still uses `Date.parse(set.built)` (the v2 set once tasks.json is v2). S7-R9 wants the v1 set's `built`. Not in this brief; belongs with the population-cycle task (v1 is available there as `v1` in runCycle).
- Missions excluded as reverts/injected, and missions left out by `--max`, are only logged / in `skipped`; the excluded-candidate ones are not in `skipped`, so not in the forbidden list (the evidence already excludes injected ones separately).
- A stratum of one task rounds to train, so "hard tasks in both splits" needs at least two hard tasks.
- A went-live commit absent from --repo skips its subject check (logged with the mission ids).
