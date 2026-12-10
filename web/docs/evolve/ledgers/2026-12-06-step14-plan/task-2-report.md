# Task 2 report: version 5, versioned reserves, the screening pairing, chosenBars B13

Status: DONE_WITH_CONCERNS (the concerns are small; see the end)
Commits: 789b419a (the change) and 9e7c1940 (a test addition) on evolve-step14, both committed by path; evolve/bench/ was not touched

## Changes per file

- `evolve/runner/bench.ts`
  - `parseTaskSet` accepts `version: 5` and keeps it. The fixed text is now 'version is not 1, 2, 3, 4 or 5'.
  - `BenchTaskSet.version` is `2 | 3 | 4 | 5`.
- `evolve/runner/loop.ts`: `RunnerEffects`, which is where `benchTasksOld` is declared, gains
  `benchReserveOld(k: number): Promise<unknown | null>`.
- `evolve/runner/effects.ts`
  - New option `reserveOldFile?: (k: number) => string | URL`, mirroring `benchOldFile`.
  - `benchReserveOld(k)` reads `../bench/reserve-v<k>.json` through `readOldTaskSet`, so a missing file gives null and a torn file
    throws.
  - A k that is not an integer from 1 to 99 throws the fixed text 'invalid old reserve version' before any file name is built.
- `evolve/runner/selfimprove.ts`
  - New `requiredOldReserves(r)`, which gives k = 1 .. r − 3.
  - `loadOldSets` accepts n from 2 to 5 and now returns `oldReserves`:
    - for n ≥ 3 it reads the reserve;
    - on n = 3 the reserve must be version 3, and an absent reserve is allowed;
    - from n = 4 the reserve must be version n − 1 or n, and an absent reserve fails closed;
    - it then reads `reserve-v<k>.json` for each k in `requiredOldReserves(reserve.version)`, and each must parse with version k + 2;
    - it never throws.
  - The cycle's forbidden union is now `[set, ...old, ...(reserve ? [reserve] : []), ...oldReserves]`. This is the only
    `forbiddenUnion(` call built from `loadOldSets`; the v2 branch leaves `oldReserves` as [].
  - `OLD_SETS_REASON` and `TASK_SET_SKIP_REASON` are byte-identical; only their comments changed.
- `evolve/runner/screen.ts`
  - `readState`:
    1. A set with no version, or below 3, is off.
    2. `loadOldSets` runs (file reads only). A result that is not ok, a null reserve, or `reserve.version !== set.version` is off,
       before any CLI call.
    3. Then the `config` screening flag is read, then the existing base check, then the counts.
  - `screeningStep`: its own gate `set.version !== 3` would have kept a v4 set with a v4 reserve from ever screening. It is now
    "no version or below 3 is off for good" (still no read at all), and from version 3 `readState` decides.
- `evolve/runner/calibrate.ts`
  - `B13_BASE = '0619ffed3662fd06e4516735f0da1f48d9e2f88c'`. I checked that it equals the current tasks.json `benchBase` with a boolean
    only.
  - `chosenBars`: the B13 previous base gives `BAR_SETS[0]`, index 0, `of: 'previous'`, with the doc comment from the brief.
  - The CLI's "previous set's" line labels the file B13 or B12 instead of always B12.
- `server/test/evolve2-runner-bodies.test.ts`: its fake `RunnerEffects` gains `benchReserveOld`. Server tsc type-checks this fake
  and failed without it.
- Test fakes gaining `benchReserveOld`:
  - `bench.test.ts`, `loop.test.ts` and `cli.test.ts`: null.
  - `screen.test.ts`: `plan.oldReserves[k]`.
  - `selfimprove.test.ts`: `plan.oldReserves[k]`.
  - The committed-files test in `selfimprove.test.ts` reads `reserve-v<k>.json`, so it keeps working after the other task's
    `git mv`.

## Tests added or changed (all synthetic ids and texts)

- `bench.test.ts`
  - `parseTaskSet` keeps 5 (with v3's schema: check names kept) and refuses 6 with the new text. The older test that refused 5 now
    uses 6.
  - New: `benchReserveOld` reads through `reserveOldFile`. A missing file gives null; a torn file throws; k of 0, −1, 1.5, 100 or NaN
    throws the fixed text without the file callback being called; the default path with k = 99 gives null. This test sits in
    `bench.test.ts` beside its `benchTasksOld` and `benchReserve` siblings, where `testEffects` lives, not in `effects.test.ts`.
- `selfimprove.test.ts`, 4 new tests:
  - `requiredOldReserves` gives 2→[], 3→[], 4→[1], 5→[1,2]; `requiredOldVersions(5)` = 1..4; `OLD_SETS_REASON` is unchanged.
  - The `loadOldSets` table. It has every row of the brief, plus: reserve-v1 of the wrong version; reserve-v1 unusable; v5 without
    tasks-v4; v3 with a v4 reserve; v3 with no reserve; v2 reads no reserve; a torn old reserve does not throw.
  - A cycle on v4 with a v4 reserve:
    - the union holds v1–v3, the reserve and reserve-v1;
    - a guidance naming a task id found only in reserve-v1 is screened out, with no model screen and no bench (commit 1);
    - a guidance using a check name found only in reserve-v1 is screened out too (commit 2). As a control, a check name of a reserve
      that is not read is not refused;
    - with reserve-v1 missing, the cycle ends with `OLD_SETS_REASON` and no id appears in any line.
  - The population tick on v5 runs (one-off ran). If tasks-v4 is missing, reserve-v1 is missing, the reserve is version 3, or there
    is no reserve, it is skipped with the fixed reason, starts no bench and leaks no id.
  - Changed: the committed-files test also checks `oldReserves` against `requiredOldReserves(reserve.version)`.
- `screen.test.ts`, 2 new tests:
  - A v4 set with a version-4 reserve on another base, plus reserve-v1, is open: `screeningState` gives the chunk, and `screeningStep`
    runs it on the reserve's base.
    - The same reserve on the set's base is off, with no count read.
    - A v4 reserve with no reserve-v1 is off, with no CLI call.
  - Off by version, each with no CLI call at all (no config, no `benchTaskCounts`), no run, no line, and the memo set:
    - a v4 set with a v3 reserve;
    - a v5 set with a v4 reserve;
    - a v3 set with a v4 reserve.
  - Two existing test titles and comments were reworded: the "v4 set" check now says "no CLI call", because files are read.
- `calibrate.test.ts`
  - New: `chosenBars(B13_BASE, X, B13_BASE)` is index 0 with `of: 'previous'`; B13 as the current base gives the install bars; an
    unrecorded previous base throws; a B13 file with B12 or null as the previous base throws ("neither").
  - Changed: the "committed file today" check now compares with tasks.json's base, where it used to compare with B12 only. It would
    otherwise break once v5 is live and calibration.json is still B13's.

I confirmed the new tests fail on the old implementation: with only the source files stashed, 10 tests failed, including
calibrate.test.ts at import.

## Results

- Runner suite (`node --test --experimental-strip-types *.test.ts`): 849 tests, 849 pass, 0 fail. The baseline was 841, so 8 tests
  are new.
- `cd server && npx tsc --noEmit -p .`: exit 0, after the one-line fake fix above.
- `cd web && npx tsc --noEmit -p .`: exit 0.
- Neither tsconfig includes `evolve/runner`. Server tsc reaches the runner sources only through `evolve2-runner-bodies.test.ts`'s
  imports. As an extra check I ran an ad hoc strict tsc over `evolve/runner/*.ts` with `--ignoreConfig`. It gives the same 64
  errors before and after this change, all pre-existing in test files (`workshop`, `prompts`, `bench`, `loop`, `population`,
  `selfimprove`), so no new type error.
- No server vitest was run and no database env was set.

## Self-review notes and concerns

1. The table row "v5 set, reserve of version 5, any reserve-v1: not ok" holds only because `reserve-v2.json` is absent. I
   implemented Step 3's explicit rule: n − 1 or n from v4. A version-5 reserve on v5 needs reserve-v1 and reserve-v2, and the test
   fixtures make reserve-v2's absence explicit. A v5 set with a v5 reserve, reserve-v1 (version 3) and reserve-v2 (version 4) would
   load, and screen if on another base. That is what step 15 would need under the global "reserve.version === set.version" rule. If
   the controller meant v5 with a v5 reserve to be refused outright, the rule needs another clause.
2. Screening on a v4 set with today's v3 reserve now reads the bench files once per quiet window (`REJUDGE_QUIET_MS`, through the
   `none` memo). Before, it read nothing. It still makes no CLI call. `populationTick` already calls `loadOldSets` every tick, so the
   extra file reads are minor.
3. Order change in `readState`: an unusable, missing or wrongly versioned reserve is now off before the `config` flag is read. A
   missing flag in that case writes no "no screening" log line, where before it did on a v3 set. The step 13 tests still pass
   unchanged.
4. Outside the brief's file list, I touched `server/test/evolve2-runner-bodies.test.ts`, one line, a fake `RunnerEffects`. Server
   tsc fails without it.
5. `runBench` with `source: 'reserve'` does not check the reserve's version itself; the screening state is the gate, as in step 13.
   I left it unchanged.
6. `strategy.test.ts` has a partial `RunnerEffects` fake with no bench effects at all: no `benchReserve` and no `benchTasksOld`.
   I left it as it is. A grep of `server/`, `web/`, `shared/` and `evolve/bench/` found no other fake, no `loadOldSets` caller, and
   no copy of the old 'version is not 1, 2, 3 or 4' text.
7. The working tree has an uncommitted `evolve/bench/reselect.ts` change from the other implementer. I did not stage or touch it.
