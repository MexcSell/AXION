# Task 2 review: version 5, versioned reserves, the screening pairing, chosenBars B13

Scope: commits 789b419a and 9e7c1940 (the diff file named by the controller). File:line references are at 9e7c1940.

How this was checked:
- The worktree had uncommitted runner changes that I did not make, from another implementer: `selfimprove.ts`, `population.ts`,
  `rejudge.ts`, `population.test.ts`, the reselect files and others. Because of that, I ran no test and made no mutation in the
  worktree. Its state is the other implementer's, so I did not touch it, and `git diff --quiet` was not clean before I started.
- Every test run and mutation below was done on a `git archive 9e7c1940 evolve shared` export in the session scratchpad.
- No server vitest was run and no DB env was set. Bench JSON was only probed with scripts that print booleans; no content was printed.

## Spec compliance: ✅

| Requirement | Status |
|---|---|
| `parseTaskSet` accepts 5 and keeps it; 6 is refused; `BenchTaskSet.version` is `2\|3\|4\|5` (S14-R5) | ✅ bench.ts:145, 175 |
| `benchReserveOld(k)` on `RunnerEffects`, read through `readOldTaskSet`, `reserveOldFile` option, k from 1 to 99 (S14-R2) | ✅ loop.ts, effects.ts:2054-2057 |
| `requiredOldReserves(r)` = 1..r−3 | ✅ |
| `loadOldSets`: n 2..5; v3 needs reserve version 3 and allows it to be absent; from v4 the reserve must be n−1 or n and absent fails closed; old reserves by version k+2; never throws | ✅ selfimprove.ts:720-750 |
| Every row of the brief's table | ✅ Every row is tested. The row "v5, version-5 reserve, any reserve-v1 → not ok" holds only while reserve-v2 is absent. That is the controller's ruling (1): accepted, ready for step 15. |
| The forbidden union includes the old reserves; every union built from `loadOldSets` | ✅ selfimprove.ts:982. This is the only `forbiddenUnion(` call. popcycle and proposerTree take `ctx.forbidden` and `forbidden` from it. |
| `readState`: `reserve.version === set.version` is checked before any CLI call; the base check stays (S14-R3, global "Versions") | ✅ screen.ts:52-57 |
| Today's live state (v4 set, version-3 reserve, no reserve-v1) is ok with screening off (Review Focus 1 and 2) | ✅ Tested in loadOldSets (ok, `oldReserves` []) and in screening (off, no CLI call, memo set). It is also what a Guard rollback restores. |
| `B13_BASE` and its `chosenBars` entry, with the doc comment; an unrecorded previous base still throws (S14-R5) | ✅ calibrate.ts. `B13_BASE` equals the `benchBase` of tasks.json at 9e7c1940 (checked as a boolean). |
| `OLD_SETS_REASON` and `TASK_SET_SKIP_REASON` are byte-identical | ✅ |
| Anti-gaming: synthetic fixtures only | ✅ A boolean probe over `evolve/bench/*.json` found no hit for any fixture T2 introduced (its ids, its missions, its check-name phrases, its judge paths). |
| Every fake `RunnerEffects` gains `benchReserveOld` | ✅ bench, loop, cli, screen, selfimprove, and the server bodies fake. `strategy.test.ts` has a partial fake without any bench effect; that is unchanged and pre-existing. |

Deviations, all acceptable:
- The `benchReserveOld` test is in `bench.test.ts`, beside its `benchTasksOld` sibling and the `testEffects` helper, and not in
  `effects.test.ts`.
- One line was added to `server/test/evolve2-runner-bodies.test.ts`, outside the file list, because tsc needs it. The controller
  accepted this.
- `screeningStep`'s own version gate was generalized. This was needed, or a v4 set with a v4 reserve could never screen.

## Test results (scratch export of 9e7c1940)

- selfimprove 146/146, screen 15/15, calibrate 33/33, bench 41/41, cli 37/37, loop 201/201.
- effects.test.ts: 69 pass and 6 fail. All 6 failures are environmental: they read `server/src` and `web/src`, which are not in the
  export. None of them is related to T2, and effects.test.ts holds no T2 test.

## Mutations (scratch only; each restored)

16 of 18 mutations were caught:

- `loadOldSets`:
  - the union without `...oldReserves`;
  - `runCycle` dropping `l.oldReserves`;
  - only n−1 accepted;
  - 3 also accepted on v5;
  - no k+2 version check on an old reserve;
  - `requiredOldReserves` off by one;
  - v5 not accepted.
- screening:
  - the pairing check removed;
  - v4 always pairs;
  - `config` read before the file pairing;
  - the base check removed.
- effects: the k bound removed.
- calibrate: the B13 line removed.
- parse: version 5 dropped.

Two survivors, both listed under Minor:
- (a) `screeningStep`'s gate narrowed to exclude v5;
- (b) a wrong default path for `reserve-v<k>.json`.

## Findings

### Critical
None.

### Important
None.

### Minor

1. **The default `reserve-v<k>.json` path in `benchReserveOld` is never pinned.**
   - Where: effects.ts:2056; the test at bench.test.ts:1090.
   - The default-path test calls `benchReserveOld(99)` and expects null. That holds whatever the path is: I mutated the default to a
     wrong file name and every test still passed.
   - Compare `benchTasksOld`: the same mutation is caught by its shipped-copies test (bench.test.ts:829).
   - Failure scenario: a typo in the default name. After go-live 1, the v4 reserve needs reserve-v1, so `loadOldSets` returns
     `{ ok: false }` on live. The population fails closed with `TASK_SET_SKIP_REASON`, every cycle ends with `OLD_SETS_REASON`, and
     screening is off. This is safe, but it is a silent full stop that no test catches.
   - Fix: once the other task's `git mv` lands `reserve-v1.json`, add a shipped-copy assertion. It should check that
     `benchReserveOld(1)` parses with version 3, and print booleans or the version only.
2. **No test sends a v5 set through `screeningStep` to `readState`.**
   - Where: screen.ts:114.
   - Narrowing the gate to `version 3 or 4` survives the whole suite. The only v5 case expects `none` either way.
   - Effect: harmless for step 14, because v5 with a version-4 reserve is off by design. It matters for the step 15 path the
     controller ruled in (ruling 1: v5 with a v5 reserve, reserve-v1 and reserve-v2 screens).
   - Cost of a test: one case, a v5 set with a version-5 reserve, reserve-v1 and reserve-v2, open on another base.
3. **The `B13_BASE` test pins the literal against itself.**
   - Where: calibrate.test.ts:170 (`assert.equal(B13_BASE, '0619…')`).
   - No test ties it to `tasks-v4.json`'s base; that file does not exist yet. The value is correct today: it equals the `benchBase`
     of tasks.json at 9e7c1940 (checked as a boolean).
   - Failure scenario: a mistyped constant would surface only once v5 is live. `chosenBarsOnDisk` would then throw "has no recorded
     bar set" on the calibrate CLI.
   - The changed committed-file check (calibrate.test.ts:164) would catch this once v5 and tasks-v4.json are on disk. That is
     acceptable, and step 14's go-live 2 commit is where it would show.
4. **Stale comments.**
   - Where: oneoff.ts:6 and oneoff.ts:437 still say "a version 3 or 4 task set". The code (`set.version >= 3`, then
     `benchTasksOld(set.version - 1)`) already works for v5.
   - This is cosmetic, outside T2's file list, and optional.
5. **The order change in `readState` (implementer's concern 3, accepted).**
   - On a v3 set with a missing or unusable reserve and no screening flag in the image, the "no screening" log line is no longer
     written, because the reserve check returns off first.
   - This is only a fixed text, so no behavior is at risk. Noted for completeness only.

## ⚠️ Cannot verify from diff

- That `server/test/evolve2-runner-bodies.test.ts` passes vitest, and that server and web tsc exit 0. The report claims both; I did
  not run either, per the rules.
- The default `reserve-v1.json` read on the real installed copy (Minor 1). No reserve-v1.json exists at 9e7c1940.
- The go-live 1 file state, where the version-4 reserve on R14 and reserve-v1 are present together. Only synthetic fixtures cover
  it. The committed-files test will check it once T3's output and the `git mv` are committed.
- Guard rollback semantics. The runner reads its bench files from the Guard's copy (`$ROOT/guard/evolve/runner`). If a rollback
  ever restored step 13 code over go-live 1's files, step 13's `loadOldSets` (reserve version must be 3) would fail closed. That is
  safe, but outside T2.
