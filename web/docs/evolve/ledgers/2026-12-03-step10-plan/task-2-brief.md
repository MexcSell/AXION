### Task 2: pool turnover (S10-R1), a claimable-mission stop is not a fault (S10-R7), no task id in a stop reason (S10-R8)

**Files:**
- Modify: `evolve/runner/bench.ts`, `evolve/runner/oneoff.ts` (S10-R7, S10-R8; tests in `bench.test.ts` / `selfimprove.test.ts`)
- Modify: `evolve/runner/popcycle.ts` (`joinPool`: after `trimPool` returns `ok: false` and `force` is false, the turnover branch; export a pure helper `youngLeaver(pool: PoolEntry[], now: number, child: { fitness: number; novelty: number }, trainTotal: number): { version: number; childScore: number; memberScore: number } | null`)
- Test: `evolve/runner/selfimprove.test.ts` (next to "step 7: a child 2 behind joins the pool; … none may leave → pool full") and/or `evolve/runner/population.test.ts` for the pure helper

**Interfaces:**
- Consumes: `evictee`, `leaver`, `POPULATION` (λ, poolMax, evictProtectMs), the existing `populationSet` write and `line()`.
- Produces: `youngLeaver` (above): among non-active members under `evictProtectMs`, the lowest `f + λn` (null fitness 0; ties as `evictee`); returns it only when `childScore − memberScore ≥ 1/trainTotal − 1e-9`; else null.

- [ ] **Step 1: failing tests:** (a) pure: 4 young non-active members + the active; a child beating the weakest by exactly 1/N → that member; by less → null; the active is never returned; an empty young set → null. (b) cycle: every member under 3 days, the child admitted and 1 task (or more) above the weakest young member's score → `left` line with reason matching `/replaced by v\d+: .*S10-R1/`, the child `joined`, the pool size 5; (c) the same with the child under the margin → "pool full" as today, nobody leaves; (d) one member ≥ 3 days old present → it leaves (old reason), not the young one; (e) the cycle's end reason ends with "; v<N> left the pool" as today.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement** in `joinPool` (non-force only): if `!t.ok`, compute the child's score from `pop` (fitness from `pop.members`, novelty from `pop.novelty`), call `youngLeaver`; when it returns a member: `populationSet` inPool false with the reason `left the pool (replaced by v<child>: fitness + 0.5 × novelty <c.toFixed(2)> beats <m.toFixed(2)> by at least one task, S10-R1)` (redacted, ≤ 300), update `pop`, write the `left` line, then join as today. A refused write → "pool full" path with the refusal in the log, nothing else changes.
- [ ] **Step 3b (S10-R7, S10-R8):** in `evolve/runner/bench.ts` export `MISSION_CLAIMABLE = 'a mission is claimable'` and build the claimable reason from it (bench.ts:268); the two stop reasons at bench.ts:416/418 become `stopped before task ${i + 1} of ${tasks.length}: …` (no `t.id`). In `evolve/runner/oneoff.ts` `stoppedToday` skips a `stopped` bench line whose reason includes `MISSION_CLAIMABLE` (old lines with an id included: the phrase is the same). Tests: `stoppedToday` with one claimable stop + one other stop → 1; two claimable stops → 0 (cycles still run that day: a `selfimprove.test.ts` case); the bench's stop reason matches `/^stopped before task \d+ of \d+: /` and contains no task id of the fixture set.
- [ ] **Step 4: runner suite** all pass.
- [ ] **Step 5: commit by path.** `git commit -m "evolve(10): S10-R1 a child that beats the weakest young member by one task replaces it" -- <files>`
