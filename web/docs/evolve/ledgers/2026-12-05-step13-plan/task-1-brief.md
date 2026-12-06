### Task 1: the `screen` purpose on the server, contract and page (S13-R2; protected paths, approved by go-live 1)

**Files:**
- Create `server/migrations/0073_evolve_screen.up.sql` and `.down.sql`.
- Modify:
  - `shared/contracts/src/evolve-loop.ts` (`BENCH_PURPOSES` += `'screen'`);
  - `server/src/evolve-loop/store.ts` (`currentBenchBase`, the rollback busy list in `activateStrategy`, new `benchTaskCounts`, doc comments of `benchUsage`);
  - `server/src/cli/evolve-missions.ts` (command `bench-task-counts`, `config` gains `screening: true`);
  - `web/src/features/evolution/StrategyPanel.tsx:175` (label);
  - `web/scripts/api-evolve-strategy.mjs` (one check).
- Test: `server/test/evolve13-screen.test.ts`.

**Interfaces:** Produces:
- CLI `bench-task-counts`, input `{benchBase: 40hex, purpose: BenchPurpose}` (strict zod). Output `{tasks: {taskId: string; solved: number; of: number}[]; seconds: number}`:
  - `tasks` are per-task counts over train runs of that base and purpose in state `done` or `stopped`, ordered by `taskId`;
  - `seconds` = Σ `engineer_seconds` of runs of that base and purpose in any state.
- `config` output gains `screening: true`.

- [ ] **Step 1: failing tests** in `evolve13-screen.test.ts`:
  - the migration accepts `purpose = 'screen'`; the down migration deletes `screen` runs and restores 0071's list;
  - `bench-start` with `screen` succeeds a third time in a UTC day (no manual cap);
  - `benchUsage.weekSeconds` leaves a `screen` run out;
  - `currentBenchBase` returns the newest non-`screen` run's base when a newer `screen` run exists, and null when only `screen` runs exist;
  - `activateStrategy` answers `busy` while a `screen` run is `running`;
  - `bench-task-counts`: `done` and `stopped` runs counted, `error` and `running` not, another base or purpose not; `seconds` includes the error run's seconds; a non-40-hex base or an unknown key → refused;
  - `config` has `screening: true`.
- [ ] **Step 2:** `cd server && npx tsc --noEmit -p .` clean. The tests are written, and the controller runs them (they fail before Step 3).
- [ ] **Step 3: implement.**
  - The migration has a header comment like 0071's (expand-only: drop and re-add `evolve_bench_runs_purpose_check` with `screen` appended).
  - The down migration is re-runnable: delete `screen` runs, then restore 0071's six purposes.
  - `currentBenchBase` adds `and purpose <> 'screen'`, and the busy list adds `'screen'`.
- [ ] **Step 4: the page.**
  - The title is `Manual run` for `manual`, `Screening run` for `screen`, else `Self-improvement cycle`.
  - `api-evolve-strategy.mjs` gains one check: a stubbed `screen` run's title starts with `Screening run`.
  - `cd web && npx tsc --noEmit -p .` is clean.
- [ ] **Step 5: commit by path.** Message: `evolve(13): S13-R2 the screen purpose: migration 0073, bench-task-counts, config screening, currentBenchBase and the busy list, the page label`

