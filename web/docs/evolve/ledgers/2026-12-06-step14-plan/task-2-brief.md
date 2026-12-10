### Task 2: version 5, versioned reserves, the screening pairing, and `chosenBars` for B13 (S14-R2, R3, R5)

**Files:**
- Modify:
  - `evolve/runner/bench.ts` (`parseTaskSet` accepts `version: 5`; `BenchTaskSet.version` becomes `2 | 3 | 4 | 5`; the
    `RunnerEffects` type gains `benchReserveOld(k: number): Promise<unknown | null>`);
  - `evolve/runner/loop.ts` (the effects interface, if it is declared there);
  - `evolve/runner/effects.ts` (`benchReserveOld(k)` reads `../bench/reserve-v<k>.json` through `readOldTaskSet`, with an option
    `reserveOldFile?: (k: number) => URL | string` mirroring `benchOldFile`; k is an integer from 1 to 99);
  - `evolve/runner/selfimprove.ts` (`loadOldSets`);
  - `evolve/runner/screen.ts` (`readState`);
  - `evolve/runner/calibrate.ts` (`B13_BASE` and its `chosenBars` entry);
  - every fake `RunnerEffects` in the tests, which gain `benchReserveOld`.
- Tests: `selfimprove.test.ts`, `screen.test.ts`, `calibrate.test.ts`, `bench.test.ts`, `effects.test.ts`.

**Interfaces:**
- Produces:

  ```ts
  loadOldSets(fx, set): Promise<{ ok: true; old: BenchTaskSet[]; reserve: BenchTaskSet | null; oldReserves: BenchTaskSet[] } | { ok: false }>
  export function requiredOldReserves(reserveVersion: number): number[]   // k = 1 .. reserveVersion - 3 (reserve-v<k>.json holds version k + 2)
  export const B13_BASE = '0619ffed3662fd06e4516735f0da1f48d9e2f88c'
  ```
- Consumes: nothing from other tasks.

- [ ] **Step 1: Write the failing tests** (synthetic sets only). For `loadOldSets`:

  | Current set | `reserve.json` | `reserve-v1.json` | Result |
  |---|---|---|---|
  | v4 | version 3 | absent | `ok`, `oldReserves` = [] (today's live; Review Focus 1) |
  | v4 | version 4 | version 3 | `ok`, `oldReserves` has 1 |
  | v4 | version 4 | absent | `{ ok: false }` |
  | v5 | version 4 | version 3 | `ok` |
  | v5 | version 5 | any | `{ ok: false }` |
  | v5 | version 3 | any | `{ ok: false }` (the reserve must be version n − 1 or n) |
  | v5 | absent | any | `{ ok: false }` |
  | v3 | version 3 | absent | `ok` (unchanged) |

  Further tests:
  - `requiredOldReserves(3)` is `[]`, and `requiredOldReserves(4)` is `[1]`.
  - The cycle's forbidden union contains a name that appears only in `reserve-v1.json` (a guidance using it is refused).
  - Screening (`screen.test.ts`): a v4 set and a version-4 reserve on another base → open. A v4 set and a version-3 reserve →
    off. A v5 set and a version-4 reserve → off. Each case asserts that no `benchTaskCounts` call is made when off by version.
  - `chosenBars(B13_BASE, X, B13_BASE)` is index 0, `of: 'previous'`; an unrecorded previous base still throws.
  - `parseTaskSet({ version: 5, … })` keeps `version: 5`, and version 6 is refused.
- [ ] **Step 2: Run the tests and confirm they fail.**
- [ ] **Step 3: Implement.**
  - `loadOldSets`:
    - accept n in 2..5;
    - for n ≥ 3, read the reserve;
    - its version must be 3 when n = 3, and n − 1 or n when n ≥ 4 (version 3 when n = 4 is today's state);
    - absent fails closed for n ≥ 4, as today;
    - then read `reserve-v<k>.json` for each k in `requiredOldReserves(reserve.version)`, each parsing with version k + 2;
    - never throws.
  - `readState` in `screen.ts`: replace `set.version !== 3` by a check, before any CLI call, that the reserve read by
    `loadOldSets` has `reserve.version === set.version`. The existing base check stays.
  - The forbidden union at `selfimprove.ts` (~959) becomes `[set, ...old, ...(reserve ? [reserve] : []), ...oldReserves]`, along
    with every other union built from `loadOldSets` (grep `forbiddenUnion(`).
  - `chosenBars`: `if (calBase === B13_BASE) return { bars: BAR_SETS[0]!, index: 0, of: 'previous' }` beside B12's, with its doc
    comment ("B13's file was chosen under set (a), step 13's 8-run check, go-live 3").
- [ ] **Step 4: Run the runner suite.** Expected: all pass.
- [ ] **Step 5: Commit.** `evolve(14): task set version 5, versioned reserves (reserve-v<k>.json), screening pairs the reserve with its set version, chosenBars records B13 (S14-R2, R3, R5)`.

