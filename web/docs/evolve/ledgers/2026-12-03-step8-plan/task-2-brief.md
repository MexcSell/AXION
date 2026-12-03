### Task 2: the pure population logic on the mean (wave 2: after T1)

**Files:**
- Modify: `evolve/runner/population.ts`, `evolve/runner/population.test.ts`

**Interfaces:**
- Consumes: T1 `SEQUENTIAL`, `sequentialStep`, `SeqStep`, `repeatSubset`; `BenchRunRow` from `bench.ts`.
- Produces (all pure, counts and means only in every returned `reason`):
  - `export { SEQUENTIAL, sequentialStep } from './calibrate.ts'` and `export type { SeqStep } from './calibrate.ts'`.
  - `POPULATION` gains `cycleReserveMin: 70`, `rejudgeReserveMin: 45`, `rejudgeCapMin: 60`.
  - `FULL_PURPOSES = ['cycle', 'manual', 'aa', 'seed'] as const`; `SUBSET_PURPOSES = ['repeat', 'rejudge'] as const` (compare
    with `(FULL_PURPOSES as readonly string[]).includes(r.purpose)`: `BenchPurpose` gains the new values only in T4).
  - `meanOf(trainIds: string[], runs: Map<string, boolean>[]): number` — Σ over `trainIds` of (solved / runs that include the id);
    an id no run includes adds 0.
  - `type MeanScore = { runs: number; fullRuns: number; repeatRuns: number; rejudgeRuns: number; mean: number; firstSolved: number;
    engineerSeconds: number; first: Map<string, boolean>; firstRun: string }`.
  - `meanScore(runs: BenchRunRow[], o: { version: number; benchBase: string; trainIds: string[] }): MeanScore | null` (§5.1, the
    rule the code needs and the design leaves implicit): only `done` train runs of that version and base. **Full runs:** purpose
    in `FULL_PURPOSES` and results naming exactly `trainIds` (own comparison: `population.ts` must not import `oneoff.ts`).
    With ≥ 2 full `aa` runs the two newest `aa` runs are used (the active, also after it retired); else the **oldest** full run
    (the first run: a seed run, a rollback target's `cycle` run, a child's run 1, a single A/A run; a later manual run never
    orphans a child's repeats). None → null. `fullRuns` = **all** complete full runs on the base (S8-R11's "exactly one"). **Subset runs:** purpose in
    `SUBSET_PURPOSES`, non-empty results all in `trainIds`, started after the oldest used full run; the oldest 2. `mean = meanOf`
    over all used runs; `first` = the oldest used full run's per-task map; `firstSolved` its solved count; `engineerSeconds` the
    mean of the used full runs' seconds; `runs` = used full runs + `repeatRuns` + `rejudgeRuns`.
  - `repeatSubsetOf(o: { trainIds: string[]; others: Map<string, boolean>[]; first: Map<string, boolean> }): string[]` — T1's
    `repeatSubset` over `trainIds` with `known(id)` = solved/of across `others` (every complete full train run on the base, any
    version, except the child's run 1); sorted.
  - `sequentialDecision(o: { k: 1 | 2 | 3; childMean: number; activeMean: number; activeRuns: number }): { step: SeqStep; d: number; reason: string }`,
    `C` = `childMean.toFixed(1)`, `A` = `activeMean.toFixed(1)`, `n` = `activeRuns`, exact reasons:
    - k 1 refuse `refused: mean C over 1 run vs the active's A over n (+1 needed to continue)`; continue `continue: mean C over 1 run vs the active's A over n (+1 reached; a repeat run follows)`
    - k 2 refuse `refused: mean C over 2 runs vs the active's A over n (+2 needed to pass, +1 to continue)`; continue `continue: mean C over 2 runs vs the active's A over n (+1 reached, +2 needed to pass; a third run follows)`; pass `train passed: mean C over 2 runs vs A (+2 needed)`
    - k 3 refuse `refused: mean C over 3 runs vs the active's A over n (+1.33 needed to pass)`; pass `train passed: mean C over 3 runs vs A (+1.33 needed)`
  - `finalCheck(o: { child: { holdout: number; holdoutTotal: number; minutes: number }; active: { holdout: number; holdoutTotal: number; minutes: number } }): { promote: boolean; reason: string }`
    (§5.2 step 4, promoteCheck's second half): totals differ → `refused: the holdout totals differ (x vs y): not the same task set`;
    `child.holdout < active.holdout` → `refused: holdout c vs the active's a (not worse needed)`; `child.minutes > 1.5 × active.minutes`
    → `refused: engineer x min vs the active's y min (at most 1.5×)`; else promote, `holdout c vs a, engineer x vs y min` (minutes to
    one decimal, as `promoteCheck`'s `fmt`).
  - `poolAggregates(ms: MeanScore, trainTotal: number): { fitness: number; trainSolved: number; trainTotal: number; engineerSeconds: number; runs: number; meanSolved: number }`
    (`fitness = clamp(mean / N)`, `trainSolved = firstSolved`, `engineerSeconds` rounded, `meanSolved = mean`).
  - `oneDecimal(x: number): number` (`Math.round(x * 10) / 10`, for `StrategyBench.meanSolved`/`againstMean`).
  - `rejudgeQueue(members: { version: number; inPool: boolean; active: boolean; score: MeanScore | null; rejudgedAt: string | null }[], activeMean: number): { version: number; d1: number }[]`
    (S8-R11): in pool, not active, `rejudgedAt` null, `score.fullRuns === 1`, `score.repeatRuns === 0` (a child already judged
    by the sequential rule is not re-judged; a member's own `rejudge` runs do not disqualify it), and
    `sequentialStep(1, firstSolved − activeMean) === 'continue'`; `d1 = firstSolved − activeMean`; highest `d1` first, then lower version.
  - `cycleBudget(weekSeconds: number): string | null` (S8-R13): `weekSeconds / 60 + 70 > 240` → `this week's engineer time is m minutes; a cycle reserves 70 more (cap 240)` (m to one decimal).
  - `rejudgeBudget(o: { weekSeconds: number; rejudgeSeconds: number; started: boolean }): { stop: 'week' | 'cap'; reason: string } | null`
    — `started` → null; week + 45 > 240 → `week`, `this week's engineer time is m minutes; a re-judge member reserves 45 more (cap 240)`;
    re-judge + 45 > 60 → `cap`, `the re-judge has used m of its 60 engineer-minutes on this base; a member reserves 45`.
  - `promoteCheck` and `budgetCheck` stay unchanged here (T5 removes `promoteCheck`; `budgetCheck` keeps serving the one-off).

- [ ] **Step 1: failing tests** (fixture train ids `t1..t5`; `BenchRunRow`s built with a local helper):
  - `the sequential rule is calibrate.ts's (one source)`: `assert.equal(population.SEQUENTIAL, calibrate.SEQUENTIAL)` and the same for
    `sequentialStep` (identity: a re-export, not a copy); `the constants are the design's` extended with the three new values.
  - `meanOf`: runs `[{t1✓ t2✓ t3✓ t4✗}, {t2✓ t3✗}]` over `t1..t4` → `2.5`.
  - `meanScore: the active's two A/A runs are averaged`: aa1 `{t1,t2}` solved, aa2 `{t1,t3}` (older aa1) over `t1..t4` → `mean 2`,
    `runs 2`, `fullRuns 2`, `firstSolved 2`; a third, older `aa` run is ignored.
  - `meanScore: a child's run 1 and its repeat runs`: cycle run `{t1,t2,t3}` of `t1..t4`, repeat `[t2,t3]` solving `t2` → `mean 2.5`,
    `runs 2`, `repeatRuns 1`; a second repeat `[t2,t3]` solving `t3` → `mean 1 + 2/3 + 2/3` (±1e-9), `runs 3`.
  - `meanScore: a seed member with rejudge runs` counts `rejudgeRuns`; `ignores another base, a stopped repeat, a raced-out run, a
    repeat with a task outside the train set and a repeat older than the full run`; `one A/A run is the score`; `none → null`.
  - `repeatSubsetOf`: others `{t1✓ t2✓ t3✗ t4✗ t5✓}`, `{t1✓ t2✗ t3✗ t4✗ t5✓}`, first `{t1✓ t2✗ t3✓ t4✗ t5✗}` → `['t2','t3','t5']`;
    no others → `['t1'..'t5']`.
  - `sequentialDecision reasons hold counts and means only`: `{ k: 2, childMean: 6, activeMean: 5.5, activeRuns: 2 }` →
    `refused: mean 6.0 over 2 runs vs the active's 5.5 over 2 (+2 needed to pass, +1 to continue)`; `{ k: 3, childMean: 23 / 3, activeMean: 5.5, activeRuns: 2 }`
    → `train passed: mean 7.7 over 3 runs vs 5.5 (+1.33 needed)`; every template above once; no reason matches `/\bt\d/`.
  - `finalCheck`: holdout 3 vs 2, 20 vs 25 min → promote; 1 vs 2 → refused; 40 vs 25 → refused (1.5×); totals 6 vs 5 → refused.
  - `poolAggregates`: `MeanScore` mean 5.5, firstSolved 5, N 14 → `{ fitness: 5.5 / 14, trainSolved: 5, trainTotal: 14, runs: 2, meanSolved: 5.5, … }`.
  - `rejudgeQueue (S8-R11)`: active mean 5.5; v1 first 7 (1 full run) → `d1 1.5`; v3 6 → out (0.5); v4 7 with a repeat run → out;
    v5 8 rejudged → out; v6 out of the pool → out; v7 7.5 → first; result `[{ version: 7, d1: 2 }, { version: 1, d1: 1.5 }]`; a member
    with one done `rejudge` run still qualifies.
  - `cycleBudget: the 70-minute reserve`: `170 * 60 → null`, `170 * 60 + 1 → reason`; `rejudgeBudget`: week 195 min, re-judge 15 min,
    not started → null; week `195 * 60 + 1` → `week`; re-judge `15 * 60 + 1` → `cap`; `started: true` with both over → null.
- [ ] **Step 2:** `node --test evolve/runner/population.test.ts` fails.
- [ ] **Step 3: implement** (signatures above).
- [ ] **Step 4:** `node --test evolve/runner/*.test.ts` passes (nothing else changed behaviour).
- [ ] **Step 5: commit** `evolve(8): population.ts: the mean score, the sequential decision and reasons, the re-judge queue, the reserves`.

