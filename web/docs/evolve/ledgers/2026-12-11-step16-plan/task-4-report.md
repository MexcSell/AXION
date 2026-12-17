# Task 4 report: the pool from a build, and screening from it (S16-R3, R6)

Branch s16-t4 (base 67653333), commit bc95cc17. Status: DONE_WITH_CONCERNS (concerns below are interface/semantic notes for the controller, none blocking).

## Implemented

- `evolve/bench/reserve.ts`: `poolOf(qualified, {benchBase, built})` (version 3, every task `split: 'train'`, base must equal the qualified file's own base, drop list as the file has it, `skipped: []`, parseTaskSet-checked; 0 tasks, a duplicate id, a wrong base, a bad shape: fixed `ReserveError` texts). CLI form `--pool --qualified <f> --base <40-hex> --out <f>` (`parsePoolArgs`, prints `{"out","tasks"}` only).
- `evolve/bench/build-tasks.ts`: `--qualified-only` (bare flag; needs `--version 3` and `--qualified-out`; `--train/--holdout` refused with it). `buildTasks({qualifiedOnly: true})` skips `selectV3`, returns a set with no task, and tells every qualifying task through `v3Summary`. In `main`, no tasks file is written (`--out` is optional and never written even when given, so a caller that still passes it works), stdout is one counts-only line `{benchBase, version, qualified, skipped, withNames, withDynamicNames}`.
- `evolve/runner/bench.ts`: `BenchEffects.stepPool(n)`; `BenchRunOptions.source: 'reserve' | 'pool'` plus `pool?: {fileSha256, base}`. A pool run needs purpose `screen`, the step stamp and `pool`; the tasks and the sha come from one `fx.stepPool(step.number)` read, compared with `pool.fileSha256` and `pool.base`; the drop list is the union with the current set's. Fixed texts `POOL_UNUSABLE`, `POOL_CHANGED`.
- `evolve/runner/effects.ts` (own block): `stepPool(n)` reads `<P.root>/steps/<n>/pool.json` once, hashes and parses the same bytes; ENOENT gives null; a torn file throws a fixed text (no content).
- `evolve/runner/steps/rules.ts`: `resolveBuildPool(rules, {raw, sha256})` (pure checker: version 3, base = build.base, train only, unique ids, sorted-ids hash = poolSha256, count = poolCount, file sha = poolFileSha256; fixed `POOL_UNREADABLE`), `buildPoolOf`, `stepPoolPath`; `resolvePool(r, root, step?)` and `checkPool(r, root, step?)` take `AnyStepRules` and, for a build pool, read `<root>/steps/<step>/pool.json` (root = runner root). An unpinned build pool is never `ok`. `rulesSha256` takes `AnyStepRules`. PINNED untouched (Ruling B).
- `evolve/runner/screen.ts`:
  - `governingStep`: schema 2 is parsed 'frozen' then 'pinned'; it never returns null for schema 2 and an unknown schema answers off (no step 14 fall-through).
  - A build pool without `poolFileSha256` is silent (`off`, before any hash/pin check: no event, no run, no count read).
  - `readStepPool` (hash, then pins, then pool; for a build pool the sha of pool.json is checked against `poolFileSha256` at every read, i.e. every chunk). Schema 2 reserve pools screen like step 15's.
  - `step()` starts a `pool` run (`source: 'pool'`, `pool: {fileSha256, base: build.base}`) for a build pool.
  - `stepReadState` was refactored into `stepView` (shared with `batchStatus`); existing step 15 behaviour and call order unchanged (all step 15 tests pass untouched).
  - `batchStatus(fx, step: GoverningStep, batch, o?)` and exported types `GoverningStep`, `BatchStatus`. Precedence: refused, running (a stamped run in flight: never done/capped), done (no open task), capped (total cap used: `done: true, capped: true`, `unscreened` = A: tasks under `earlyStopSame` results; B: picked tasks under `batchBResults` with A's unscreened ones dropped), `daily-cap`, `stop-limit` (waits). B waits for A unless A is ended by the total cap.
- Extra files touched beyond the brief's list: `evolve/runner/bench.test.ts` (stepPool test), `evolve/runner/screen.test.ts` (Task 1's test rewritten, see below), `server/test/evolve2-runner-bodies.test.ts` (one line: the fake RunnerEffects needs `stepPool` for `tsc -p server`).

## Tests and output

- bench: `cd evolve/bench && node --test --experimental-strip-types *.test.ts` -> 87 tests, 87 pass, 0 fail (build-tasks 46, reserve 13).
- runner: `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts` -> 1062 tests, 1061 pass, 0 fail, 1 skipped (pre-existing skip).
- `screen16.test.ts`: 12 tests (pinned build step starts a `pool` run stamped on build.base; unpinned starts nothing and calls nothing; 6 kinds of changed/missing file give `refused: 'pool'` with one F2 event and no count read; a file changed between screen's check and runBench's read starts nothing; rules/pins refusal before the pool read; batch B on a pool counts only stamped B; schema 2 reserve pool; runBench pool guards; 4 batchStatus tests covering done, capped with unscreened/unconfirmed, daily-cap and stop-limit waits, running with a stamped run, refusals pins/rules/pool).
- `server`: `tsc --noEmit -p server` clean (baseline was clean). A separate tsc over the touched evolve files shows only errors that exist at the base (reserve.test.ts:105, command.ts stepFreeze typing from Task 1). `vitest evolve15-runner-copies` passes; `evolve2-runner-bodies` needs a database (not run; I changed one line there, typecheck only).

## TDD evidence

I wrote the implementation and the tests in the same pass (tests were not first); I then checked that they bite by mutation: removing the sha comparison in runBench fails 2 screen16 tests (the changed-after-check test and the runBench guard test); removing the unpinned-silent check fails the unpinned test. Both restored, all green. Task 1's test (screen.test.ts "S16-R3 ... screens nothing") asserted `off` for a pinned build step by design of the interim guard; I rewrote it deliberately: unpinned -> off, pinned with a non-matching stored hash -> refused, neither runs anything, control (no governing step -> step 14 reserve) kept.

## Self-review against the constraints

- No task id/text/check name/rate in error texts, logs, events, test names, comments or the commit message (synthetic 921..932, 941..950). Every new error text is fixed; `stepPool` and `JSON.parse` failures are caught and replaced.
- Screening of a build pool runs only on `build.base` (stamp, run base from the pool file whose base must equal build.base and is passed again as `pool.base`), only under the rules' caps, sha checked at every chunk (screen) and again in the very read that supplies the run's tasks (runBench).
- No live paths, systemd or databases touched; no commit to main/evolve-step16.

## Concerns / notes for the controller

1. `BenchRunOptions.step` already is the `BenchStepStamp`, so the brief's `step?: number` is not used: a pool run reads `fx.stepPool(o.step.number)`.
2. `poolFileSha256` is implemented as the sha256 of `pool.json`'s bytes (the brief); the design text for the pin ("SHA-256 of the qualified file's bytes") says otherwise in one place. Task 5/8 (the pin) must hash pool.json, or screening refuses forever with `pool`.
3. `batchStatus` signature has a 4th optional argument (`ScreeningOptions`: `root`, for tests); it reads `step-state` itself for the stored rules sha256 and code pins (the `GoverningStep` argument carries neither) and answers `refused: 'rules'` if the step number differs, or the handed-in rules do not hash to the stored version. For an unpinned build step it answers not done / not refused (nothing to screen yet). Task 8 must pass the stored version's rules (version 2 for a pinned build pool).
4. `frozenAt` is carried in `GoverningStep` as the brief says but unused here (Task 3 bounds the unstamped counts on the server).
5. A plan whose phases lack `batchA`/`batchB` does not suppress screening of that batch; the brief is silent and I did not invent a gate. If wanted, it is one predicate in `stepView`.
6. When A ends capped, `batchStatus('B')` drops A's unscreened tasks from the picked set before counting `unconfirmed` (design: "never picked"). The pick used by the screening itself (`pickA`, Task 6's module) is unchanged, so select must apply the same rule.
7. `build-tasks.ts --qualified-only` accepts and ignores `--out` (compat for Task 5); a controller that wants it refused can make it a usage error.
8. `resolvePool`/`checkPool` for a build pool take the runner root plus step number as extra arguments, whereas screen.ts reads the file through `fx.stepPool` (same pure checker, so the two agree).
