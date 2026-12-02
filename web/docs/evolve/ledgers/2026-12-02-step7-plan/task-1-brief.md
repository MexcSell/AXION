### Task 1: the pure population logic (wave 1)

**Files:**
- Create: `evolve/runner/population.ts`, `evolve/runner/population.test.ts`

**Interfaces:**
- Consumes: `normalize` from `selfimprove.ts`; `isQuotaError` from `limits.ts`; `HistoryEntry` from `loop.ts`.
- Produces:
  - `POPULATION` (the constants above).
  - `type TaskOutcome = 'solved' | 'judge' | 'gates' | 'other'`; `outcomeOf(r: { solved: boolean; failedStep: string | null }): TaskOutcome`
    (`solved` → solved; failedStep `judge` → judge; `gates` → gates; anything else → other).
  - `wordSet(text: string): Set<string>` (S7-R15): the lower-cased words of `normalize(text)` with punctuation removed
    (`/[^\p{L}\p{N}\s-]/gu` → space); empty → empty set.
  - `textDistance(a: Set<string>, b: Set<string>): number`: `1 − |a∩b| / |a∪b|`; both empty → 0.
  - `type Member = { version: number; parent: number | null; text: Set<string>; behaviour: Map<string, TaskOutcome> | null;
    fitness: number | null; engineerSeconds: number | null; inPool: boolean; joinedAt: number | null; active: boolean }`.
  - `distance(a: Member, b: Member, trainIds: string[]): number`: both behaviours present → `0.5 × share of trainIds whose
    outcome differs + 0.5 × textDistance`; else textDistance.
  - `novelty(m: Member, archive: Member[], trainIds: string[]): number`: mean distance to the `min(k, others)` nearest other
    members (by version ≠ m.version); no others → 1.
  - `drawParent(pool: { version: number; fitness: number | null; novelty: number; active: boolean }[], seed: string):
    { chosen: number; weights: { version: number; fitness: number | null; novelty: number; weight: number }[] }`.
  - `neighbours(parent: Member, archive: Member[], n?: number): number[]`.
  - `nearDuplicate(child: Set<string>, archive: Member[]): { version: number; distance: number } | null`.
  - `racedOut(solved: number, remaining: number, trainTotal: number, activeSolved: number): boolean` (S7-R16):
    `solved + remaining < min(ceil(0.5 × trainTotal), activeSolved − 2)`.
  - `paired(child: Map<string, boolean>, active: Map<string, boolean>): { wins: number; losses: number }` (over the active's keys).
  - `promoteCheck(o: { child: { perTask: Map<string, boolean>; holdout?: number; minutes: number; trainTotal: number };
    active: { perTask: Map<string, boolean>; holdout: number; minutes: number; trainTotal: number }; margin: number }):
    { promote: boolean; trainOk: boolean; reason: string }` (counts only in `reason`).
  - `admit(o: { childFitness: number; childNovelty: number; activeFitness: number; trainTotal: number; poolNovelties: number[] }): { admit: boolean; reason: string }`.
  - `evictee(pool: { version: number; fitness: number | null; novelty: number; active: boolean; joinedAt: number }[], now: number): number | null`.
  - `nextMargin(flips: number, current: number | null): number` = `min(4, max(2, flips, current ?? 0))`.
  - `mergeAA(a: Map<string, boolean>, b: Map<string, boolean>): Map<string, boolean>` (solved in either);
    `flips(a, b): number`.
  - `quotaCourtesy(h: HistoryEntry[], now: number): string | null` (a line in the last 24 h with `isQuotaError` on its
    `reason` or `error`, or `event: 'quota'` → the reason text).
  - `budgetCheck(o: { weekSeconds: number; oneOffSeconds: number; oneOff: boolean }): string | null` (over 240 or 150
    engineer-minutes → the reason, recorded as outcome `budget`; S7-R17: `oneOffSeconds` counts completed one-off runs only).
  - `membersOf(runs: BenchRunRow[], benchBase: string): BenchRunRow[]` (only that base's runs; `BenchRunRow` from `bench.ts`).
  - Fitness ties (equal `f + λn` in `evictee`, equal text distance in `neighbours`) break by fewer engineer seconds, then lower
    version.

- [ ] **Step 1: write the failing tests** in `population.test.ts`. Names and assertions:
  - `the constants are the design's`: `assert.deepEqual(POPULATION, {…every value above…})`.
  - `textDistance: identical 0, disjoint 1, both empty 0`; `wordSet: case, spacing and punctuation do not matter`
    (`wordSet('Make ONE  small change.')` equals `wordSet('make one small change')`);
    `the live calibration`: fixture texts with known word sets give the S7-R15 numbers to 2 decimals (use two short made-up
    texts with a hand-computed distance; do not copy live strategy text into the repo).
  - `distance: behaviour and text weigh half each` (4 train ids, 2 differ, text distance 0.5 → 0.5); `distance: text only when
    a behaviour is missing`.
  - `novelty: k nearest, alone is 1` (archive of 5 with known distances → the mean of the 3 smallest).
  - `drawParent: deterministic for a seed`, `drawParent: the active gets at least 10%` (active score 0, others 1 → active
    weight ≥ 0.10, weights sum to 1 ± 1e-9), `drawParent: all fitness null or 0 is uniform` (no NaN),
    `drawParent: weights are proportional to (f + 0.5n)²`.
  - `neighbours: the two nearest by text, the parent excluded, ties by lower version`.
  - `nearDuplicate: below 0.15 refuses, at 0.15 does not`.
  - `racedOut: N 12, active 10: 4 solved 1 left → raced out (bar min(6, 8) = 6); 5 solved 1 left → not`;
    `racedOut: N 12, active 7: bar min(6, 5) = 5, 4 solved 0 left → out, 4 solved 1 left → not`;
    `racedOut: active 2 → never`.
  - `promoteCheck: wins − losses ≥ margin`: wins 3 losses 1 margin 2 → trainOk; wins 2 losses 1 → not; then holdout and the
    1.5× minutes as in step 4's `decide`; `promoteCheck: different train totals refuse`.
  - `admit: at most 2 behind`, `admit: novel above the median and ≥ 50%`, `admit: 40% and novel is refused`.
  - `evictee: a full pool with every member under 3 days gives null` (S7-R18: the caller then refuses admission, "pool full").
  - `evictee: never the active, never younger than 3 days, lowest f + 0.5n; none → null`.
  - `nextMargin: 2..4 and raise-only` (flips 0 → 2; flips 7 → 4; current 3 flips 2 → 3).
  - `mergeAA and flips` (a solved in either; flips counts differing ids).
  - `quotaCourtesy: a usage-limit error 23 h ago blocks, 25 h ago does not`.
  - `budgetCheck: 240 and 150 minutes`.
  - `scores of another base are ignored`: a helper `membersOf(runs, benchBase)` (exported, input `BenchRunRow[]`) keeps only
    runs whose `benchBase` matches.
- [ ] **Step 2:** `node --test evolve/runner/population.test.ts` fails (module missing).
- [ ] **Step 3: implement.** The draw: `score = (fitness ?? 0) + λ × novelty`, `raw = score²`; all raw 0 → uniform. Normalise,
  then if the active's weight is below 0.10, set it to 0.10 and scale the others to 0.90. Random number: the first 6 bytes of
  `sha256(seed)` as an integer / 2⁴⁸; pick by the cumulative weights in ascending version order.
- [ ] **Step 4:** the tests pass; `node --test evolve/runner/*.test.ts` still passes.
- [ ] **Step 5: commit** `evolve(7): population.ts, the pure population logic`.

