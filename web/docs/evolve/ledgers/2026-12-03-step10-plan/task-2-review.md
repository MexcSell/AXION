### Spec Compliance
- ✅ Spec compliant. S10-R1, S10-R7 and S10-R8 are implemented as ruled, with no scope creep.
  - S10-R1, `youngLeaver` (popcycle.ts:~181-197) filters `!active && now - joinedAt < evictProtectMs`. Its boundary is the exact complement of `evictee`'s `>=` (population.ts:230).
    - It reuses `evictee` on the young set (joinedAt forced to -inf), so tie order and the 1e-12 score tolerance are the same.
    - The margin is `>= 1/trainTotal - 1e-9`.
    - A null fitness counts as 0 and λ comes from `POPULATION`.
    - `!(trainTotal > 0)` returns null.
  - `joinPool` (popcycle.ts:~243-268) runs the turnover only on `!ok && !force`, so the forced S7-R21 path is untouched.
    - A member of at least 3 days still leaves first through `trimPool`. A stuck old member (refused write) blocks the turnover (`oldStuck`), so nobody young is replaced.
    - `kids.length === poolMax` guarantees the pool stays at P=5 after replacement. The active is never a candidate.
    - The reason is redacted with `ctx.red` and cut to 300 characters. It carries scores only.
    - `pop` stays consistent: the leaver gets `inPool=false` and `joinedAt=null`, and `left` is set, so the cycle's end reason still ends "; v<N> left the pool".
    - Novelty is computed over all `pop.members` (archive included), so a leave does not change anyone's novelty. No recompute is needed. I checked `recomputeNovelty`/`admitChild`.
    - The child's `me.fitness` equals `poolAggregates(ms, N).fitness`, and `pop.novelty` has the child's value, so the compared scores are the ones that would be written.
    - A refused write logs the refusal and falls to "pool full" with nothing else changed.
  - S10-R7, `MISSION_CLAIMABLE` is exported and used by `benchStopReason` (bench.ts:~241, ~271). `stoppedToday` skips a claimable `stopped` line only for `cycle` and `repeat` (oneoff.ts:~100). That matches the controller ruling.
    - The only cycle-rule caller, selfimprove.ts:730, sums `cycle` + `repeat`. Rejudge (rejudge.ts:308) and the one-offs (oneoff.ts:381) are unchanged on purpose.
    - Old lines that named a task id still match, because the phrase is the same.
    - Claimable stops still count toward week minutes (benchUsage is not touched).
  - S10-R8, both between-task stop reasons (deadline and `benchStopReason`) now read `stopped before task ${i+1} of ${n}: ...` (bench.ts:419, 421).
- ⚠️ Cannot verify from the diff: the suite result (740/740 is claimed, not rerun, as instructed).
- ⚠️ The `evolve/runner/*.test.ts` cases that use `fake`/`popFake` helpers were read only in the diff. Their helper semantics (for example, that `T(1,2)` seeded members really tie at 2 of 6 including novelty) are taken from the passing claim.

### Strengths
- The pure helper is small and reuses `evictee`, so ranking and tie rules cannot drift.
- Boundary tests are precise: exactly 1/N in float sixths returns the member, and 1e-6 under, half a task and equal all return null. The active is never returned. Null fitness, novelty and λ symmetry, and the tie order are each covered.
- The cycle test pins the writes (`[[7,false],[child,true]]`), the reason regex and length, the pool size of 5, the active staying, the `left` then `joined` history order and the end reason. It also covers "pool full" with no writes, and an old member leaving by the old reason.
- The anti-gaming assertion (no `t\d{3}` in the population lines) and the no-task-id assertion in the bench reason test are real checks.
- The S10-R7 test covers the cycle path end to end: two claimable stops still run the cycle, and two other stops plus one claimable hold it. It also pins that aa and rejudge keep counting.
- The deviation (limiting the skip to cycle/repeat) is documented in the oneoff.ts comment and matches the controller ruling.

### Issues
#### Critical (Must Fix)
None.

#### Important (Should Fix)
None.

#### Minor (Nice to Have)
1. Task ids remain in two other bench end reasons: `stopped in ${t.id}: ${a.why}` and `${t.id}: ${a.text}` (bench.ts, just below :421, also in the `error` return). These are outside the brief and S10-R8's wording ("stopped before <id>"). They are the same family as the leak S10-R8 closed, since `axion-evolve status` prints recent reasons. Worth a follow-up ruling or a one-line fix in a later task. Not a defect of this diff.
2. No test covers the refused-write branch of the turnover (popcycle.ts:~259, "could not leave" log, then "pool full"). The brief called for that behaviour, and the code reads correctly (`ok` stays false, nothing mutated).
3. The "under the margin" cycle case (c) only exercises a tie. A strictly-between case (more than 0 but less than 1 task above) is covered only by the pure test, which is adequate.
4. The score formula `(fitness ?? 0) + λ·novelty` is now duplicated in `youngLeaver` and `evictee` (population.ts:229). It is harmless, but a shared helper would stop drift.
5. If the pool ever holds more than P non-child members, the turnover is skipped and the result is "pool full". This is conservative and consistent with the stated "never over P", but it is an implicit rule (`kids.length === poolMax`) with no test.

### Assessment
**Task quality:** Approved
**Reasoning:** The implementation matches S10-R1, S10-R7 and S10-R8 and the controller ruling, and keeps the pool invariants (P=5, active never leaves, forced path and old-member precedence unchanged). The tests exercise the real boundaries and behaviour, and the only gaps are minor (a residual task id in other stop reasons, and no refused-write test).
