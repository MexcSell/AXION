### Task 3: task set v2 builder (wave 1)

**Files:**
- Modify: `evolve/bench/build-tasks.ts`, `evolve/bench/build-tasks.test.ts`, `evolve/runner/bench.ts` (`parseTaskSet`,
  `BenchTaskSet`), `evolve/runner/effects.ts` (`benchTasksV1()`), `evolve/runner/selfimprove.ts` (`forbiddenOf` callers).
- Create: `evolve/bench/tasks-v1.json` (a byte copy of today's `tasks.json`; `tasks.json` itself is unchanged until Task 7).

**Interfaces:**
- Produces:
  - `build-tasks.ts --from-went-live <path> [--max 20]`: candidates = every `M-n` with n ≥ 161 in that file, minus missions
    whose runner-history has `injected` (pass `--history <path>`), whose origin is `revert`, or whose commit subject starts
    with `Revert` or contains `injected`; plus `CANDIDATES`. Same three rules and stacking as today. More than `--max`
    tasks → keep the hard missions first (`--history`: a mission with an attempt ≥ 2 or a proof `refused` line, S7-R20), then
    fill to `max` by the seeded shuffle; split 70/30 stratified (hard and other tasks each split 70/30).
  - `BenchTaskSet` gains `version?: 2` (absent = 1). `parseTaskSet` accepts it.
  - `RunnerEffects.benchTasksV1(): Promise<unknown | null>` (null when the file is missing).
  - `forbiddenUnion(sets: BenchTaskSet[]): Forbidden` in `selfimprove.ts`; every caller of `forbiddenOf(set)` uses it with
    v2 and v1 (when present).
- [ ] **Step 1: failing tests:** `went-live candidates skip reverts and injected demos`; `more than max tasks keeps hard
  missions first, then the seeded shuffle, deterministic`; `the split is stratified: hard tasks land in both splits`; `parseTaskSet accepts version 2 and a v1 file`; `forbiddenUnion merges and sorts both sets`.
- [ ] **Step 2:** they fail. **Step 3:** implement. **Step 4:** `node --test evolve/bench/*.test.ts evolve/runner/*.test.ts`.
- [ ] **Step 5: commit** `evolve(7): task set v2 builder, tasks-v1.json, forbidden union`.
- [ ] **Step 6 (controller, after the task's review): dry run.** Pause the runner (`axion-evolve pause`), run the builder on
  the current main with `--from-went-live`/`--history` into the scratchpad (it judges through `axion-guard test`, which takes
  the Guard lock; nothing deploys), resume. Record the task count and the hard tasks in the ledger. Fewer than 12 → rethink
  §5.1 before Task 4a.

