### Task 6: the re-judge (wave 4: after T5, T7)

**Files:**
- Create: `evolve/runner/rejudge.ts`
- Modify: `evolve/runner/selfimprove.ts` (the tick), `evolve/runner/selfimprove.test.ts`, `evolve/runner/cli.ts` (`self-improve --now`)

**Interfaces:**
- Consumes: T2 (`rejudgeQueue`, `rejudgeBudget`, `sequentialDecision`, `repeatSubsetOf`, `meanOf`, `finalCheck`, `poolAggregates`,
  `oneDecimal`), T4 (`strategyRejudge`, `rejudgeSeconds`, purpose `rejudge`, `tasks`), T5 (`loadPopulation`, `rewriteStored`).
- Produces:
  - `type RejudgeResult = 'none' | 'decided' | 'stopped' | 'skipped'`.
  - `rejudgeStep(fx: RunnerEffects, set: BenchTaskSet, o: { ownerStop: () => Promise<string | null> }): Promise<RejudgeResult>` —
    never throws. One member per call, its whole sequence in this call (like a cycle; S8-R13's "a started member is never cut"):
    1. `loadPopulation`, then `rewriteStored(…, { tag: 'rejudge' })` (exit check 2: rows show runs and means before any cycle).
    2. `rejudgeQueue` against the active's mean. Empty → `'none'`. The head member is **started** when it has ≥ 1 done `rejudge`
       train run. `rejudgeBudget` with `bench-usage` (`started`): `cap` → one `population` line `rejudge-ended` per base (reason, no
       version), `'none'`; `week` → `'none'` (the cycle's own 70-minute reserve then records `budget`).
    3. Two stopped or failed `rejudge` runs today (`stoppedToday(h, 'rejudge', now)`) → `'skipped'` (waits for tomorrow; cycles wait too).
    4. `k = 1 + rejudgeRuns`; subset = `repeatSubsetOf` with the member's `first` and `others` = `pop.fullRuns` minus its `firstRun` (by id); decide as T5 step 3 with purpose `rejudge`, a
       3 h deadline from this call; a run not `done` → `'stopped'` (no write; done runs are kept and counted next time).
    5. Pass → the 1.5× rule (member's first full run vs `A.engineerSeconds`) → the member's holdout (`bench-cached` full-set, else a
       `rejudge` run) and the active's (`bench-cached`, else a `rejudge` run) in this call (a holdout cannot be read back later:
       `bench-results` is train-only and `bench-cached` excludes `rejudge`) → `finalCheck`.
    6. `o.ownerStop()` right before an `active` write (S4-R30) → `'skipped'`. `strategy-rejudge` with reason `re-judged: <reason as T5>`,
       bench as T5 step 5. `cooling_off`/`active_changed` → `'skipped'`, nothing written (the tick waits out a cooling-off; the next
       tick judges the member from its done runs against the new active); `idea_changed` → write `refused` with that reason.
    7. Written → `population-set` with `poolAggregates` (the member stays in the pool; after `active`, the old active stays too); one
       `population` line `{ outcome: 'rejudge', version, runs, mean: oneDecimal(mean), reason }`; `'decided'`.
  - `rejudgeKnown(fx: RunnerEffects, base: string): 'none' | null` — `'none'` for `REJUDGE_QUIET_MS = 3_600_000` after a call that
    returned `'none'` (in memory), so idle ticks with the day's cycle used read no CLI.
  - `selfimprove.ts`: `SelfImproveOutcome` gains `'rejudge'`; `SelfImproveResult` gains `rejudge?: RejudgeResult`. Tick order:
    fail-closed checks → pre-join → (one-off known done, day cap used **and** `rejudgeKnown === 'none'`) → null → cooling-off and
    bench stops → one-off → `rejudgeStep` (not `'none'` → return `{ outcome: 'rejudge', rejudge }`, never a `self-improve` line,
    never the day's slot) → day cap → cycle waits → `cycleBudget` → cycle.
  - `cli.ts`: `self-improve --now` counts `outcome 'rejudge'` with `rejudge 'skipped'` as "nothing ran" (exit 1).
- [ ] **Step 1: failing tests** (same fixture as T5; v1 seeded `{t201..t204}` → first 4, d1 2; v3 seeded `{t201,t202,t203}` → d1 1;
  both in the pool, `rejudgedAt` null; `usage` returns `rejudgeSeconds`):
  - `step 8: re-judge: v1 first (highest d1), repeat runs of purpose rejudge on its subset, then the decision; no self-improve line`:
    v1's subset is `[t202, t203, t204]` (others: the A/A runs and v3's seed run); run 2 solves all → d 2 → holdouts → `strategyRejudge`
    `{ version: 1, outcome: 'active', againstVersion: 2, bench: { runs: 2, meanSolved: 4, againstMean: 2 } }`; a `population` line
    `rejudge` with `runs 2, mean 4`; `cyclesToday` is 0; the next tick re-judges v3 against v1's mean 4 (no longer qualifies → a cycle runs).
  - `step 8: the re-judge rewrites the stored rows first` (Review Focus): the active's row `runs 2, meanSolved 2` before any bench run.
  - `step 8: re-judge refused after run 2 under +1 is written refused; the member never qualifies again (rejudgedAt set)`.
  - `step 8: re-judge continues after a restart` (Review Focus): one done `rejudge` run of v1 in the CLI state and a fresh fake (new
    process) → the next call runs only run 3 or the holdouts; never run 2 again; one `strategyRejudge` call.
  - `step 8: re-judge cap and reserve`: `rejudgeSeconds 15 * 60 + 1` and not started → no bench run, one `rejudge-ended` line, the
    cycle runs; week `195 * 60 + 1` → `'none'` and the cycle records `budget`; a started member runs whatever the budget.
  - `step 8: active_changed at the write writes nothing; the next tick judges against the new active` (Review Focus).
  - `step 8: cycles wait while a member qualifies; with the day's cycle used, the re-judge still runs, and an idle tick after a 'none' reads no CLI for an hour`.
  - `step 8: two stopped rejudge runs today wait for tomorrow`; `self-improve --now prints a re-judge tick; exit 1 when it was skipped`.
- [ ] **Step 2:** fail. **Step 3:** implement. **Step 4:** `node --test evolve/runner/*.test.ts`; `npx tsc --noEmit -p .` in `server/`.
- [ ] **Step 5: commit** `evolve(8): the re-judge: one pool member per idle tick, sequential runs, strategy-rejudge, 60 minutes per base`.

