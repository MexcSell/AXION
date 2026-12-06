### Task 3: old sets generalized, the reserve forbidden, generic data attributes (S13-R1, S13-R4); after Tasks 2 and 5

**Files:**
- Modify:
  - `evolve/runner/selfimprove.ts` (`TASK_SET_SKIP_REASON`, `V*_REASON`s → `OLD_SETS_REASON`, `oldSetsUsable`, `runCycle`'s old-set read, `forbiddenPatterns`);
  - `evolve/runner/oneoff.ts:441-449` (the previous set);
  - `evolve/runner/loop.ts`, `effects.ts` (`benchTasksV1`/`V2` → `benchTasksOld(k)`, option `benchOldFile?: (k: number) => string | URL`);
  - `evolve/runner/calibrate.test.ts:122-131` (the pin's base: current or previous set).
- Test: `selfimprove.test.ts`, `oneoff.test.ts`, `effects.test.ts`, `cli.test.ts`.

**Interfaces:** Consumes Task 2's `benchReserve`. Produces:
- `requiredOldVersions(n: number): number[]` (exported, pure): 2 → `[1]`, 3 → `[1, 2]`, 4 → `[1, 2, 3]`.
- `loadOldSets(fx, set): Promise<{ ok: true; old: BenchTaskSet[]; reserve: BenchTaskSet | null } | { ok: false }>`:
  - tasks-v1 must parse with no version; tasks-v<k> must parse with version k;
  - the reserve: present → must parse with version 3; absent → `ok: false` when `set.version >= 4`;
  - never throws.
- `GENERIC_DATA_ATTRS = ['data-testid', 'data-stale'] as const`.
- `OLD_SETS_REASON = 'an older task set file or the reserve is missing or not of its version'`.
- `TASK_SET_SKIP_REASON = 'the task set version is not supported, or an older task set file or the reserve is missing'`.

Rules:
- A v2 set keeps today's step 7 behavior (its old v1 file optional in `runCycle`).
- For version ≥ 3, the population tick and `runCycle` both use `loadOldSets`. The forbidden union is `[set, ...old, ...(reserve ? [reserve] : [])]`.
- The one-off's old pool is read from `benchTasksOld(set.version - 1)` when `set.version >= 3`.
- `forbiddenPatterns`' `bare` leaves out `GENERIC_DATA_ATTRS`. The whole valued name stays.

- [ ] **Step 1: failing tests:**
  - `requiredOldVersions` returns `[1]`, `[1, 2]` and `[1, 2, 3]` for 2, 3 and 4.
  - The population tick:
    - on a v4 set with tasks-v3 missing → skipped with `TASK_SET_SKIP_REASON`;
    - with a torn reserve → the same;
    - on a v3 set with no reserve → no skip;
    - on a v4 set with no reserve → skip.
  - `runCycle` on v3 with a reserve:
    - the proposer's evidence is scrubbed of a reserve check name;
    - a reserve task id is refused by the pre-screen.
  - A valued `data-stale="x"` forbids `data-stale="x"` but not a bare `data-stale`. A valued `data-foo="x"` still forbids `data-foo`.
  - The one-off on a v4 set seeds from tasks-v3's base pool.
  - The calibration pin accepts the previous set's base.
- [ ] **Step 2:** run the tests and see them fail.
- [ ] **Step 3: implement.** Remove `benchTasksV1`/`V2` and the three old reason texts, and update every test that pins them.
- [ ] **Step 4:** the full runner suite passes.
- [ ] **Step 5: commit by path.** Message: `evolve(13): S13-R1/R4 old task sets for any version, the reserve forbidden, generic data attributes never bare`

