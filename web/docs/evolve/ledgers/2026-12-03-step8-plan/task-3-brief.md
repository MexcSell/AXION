### Task 3: server: migration 0071, store, mission CLI, contracts (wave 2: after T1)

**Files:**
- Create: `server/migrations/0071_evolve_sequential.up.sql`, `0071_evolve_sequential.down.sql`;
  `server/test/evolve8-judge-store.test.ts`, `server/test/evolve8-judge-cli.test.ts`
- Modify: `server/src/evolve-loop/store.ts`, `server/src/cli/evolve-missions.ts` (header doc, `USAGE`, `STEP4_STDIN`, schemas, the
  new command), `shared/contracts/src/evolve-loop.ts`, `server/test/contracts/validators.ts`,
  `server/test/evolve7-population-store.test.ts` and `server/test/evolve7-population-cli.test.ts` (only the assertions named below)

**Interfaces:**
- Produces (contracts): `BENCH_PURPOSES = ['cycle', 'manual', 'aa', 'seed', 'repeat', 'rejudge']`; `FULL_SET_PURPOSES = ['cycle', 'manual', 'aa', 'seed'] as const`;
  `StrategyBench` gains `runs?: number; meanSolved?: number; againstMean?: number`; `PopulationMemberDto` gains
  `runs: number | null; meanSolved: number | null; rejudgedAt: string | null; rejudgeReason: string | null`;
  `EVOLVE_REJUDGE_REASON_MAX = 600`.
- Produces (migration 0071, up, exactly these statements):
  ```sql
  alter table evolve_bench_runs drop constraint evolve_bench_runs_purpose_check;
  alter table evolve_bench_runs add constraint evolve_bench_runs_purpose_check check (purpose in ('cycle','manual','aa','seed','repeat','rejudge'));
  alter table evolve_population add column runs int check (runs >= 1);
  alter table evolve_population add column mean_solved double precision check (mean_solved >= 0);
  alter table evolve_population add column rejudged_at timestamptz;
  alter table evolve_population add column rejudge_reason text check (length(rejudge_reason) <= 600);
  ```
  Down (re-runnable): delete runs with purpose `repeat`/`rejudge`, narrow the CHECK back to 0070's four, `drop column if exists` ×4.
- Produces (store, `server/src/evolve-loop/store.ts`):
  - `benchUsage(db, tenant, q: { benchBase: string; now: number }): Promise<{ weekSeconds: number; oneOffSeconds: number; rejudgeSeconds: number }>`:
    week = started in the last 7 days and (`cycle`, `manual`, `repeat`, `rejudge` in any state, or `aa`/`seed` not `done`);
    `rejudgeSeconds` = `rejudge` runs on that base, any state, any age.
  - `cachedBenchRun` adds `purpose = any(FULL_SET_PURPOSES)` (S8-R15).
  - `activateStrategy`'s busy check covers `('cycle', 'aa', 'seed', 'repeat', 'rejudge')`.
  - `PopulationSet` gains `runs?: number; meanSolved?: number` (coalesced like the others); `memberDto` and `MEMBER_COLS` read the
    four new columns.
  - `rejudgeStrategy(c: Tx, tenant: string, r: { version: number; benchBase: string; againstVersion: number; outcome: 'active' | 'refused'; reason: string; bench: StrategyBench; now: number }): Promise<RejudgeWrite>`,
    `type RejudgeWrite = { kind: 'ok'; outcome: 'active' | 'refused'; retired: number | null; previous: { state: StrategyState; decisionReason: string | null } }
    | { kind: 'refused'; error: 'no_such_strategy' | 'not_in_pool' | 'not_rejudgeable' | 'already_rejudged' | 'cooling_off' | 'active_changed' | 'idea_changed'; reason: string }`.
    Under `lockStrategies`, in the caller's transaction (S8-R10): the population row of (`benchBase`, version) must exist and be in
    the pool (`not_in_pool`), its `rejudged_at` null (`already_rejudged`), the strategy `refused` or `retired` (`not_rejudgeable`).
    `active`: `cooling_off`, `active_changed`, `idea_changed` exactly as `decideStrategy`; then the old active `retired`, the
    member `active` with `decided_at = now()`, `decision_reason`, `bench`; **no** `last_rollback_at` write. `refused`: no strategy
    change. Both set `rejudged_at = now()`, `rejudge_reason` (cut to 600) on the row.
- Produces (mission CLI):
  - `strategy-rejudge` stdin `{version, benchBase, againstVersion, outcome: 'active'|'refused', reason (≤ 600), bench}` →
    `{ok: true, version, outcome, retired}` | exit 1 `{error, reason}`; audits `evolve.strategy.rejudge` (the code's namespace, as
    `evolve.strategy.decide`; the design writes `strategy.rejudge`), detail `{outcome, retired, previousState, previousReason, bench}`.
  - `BenchIn` gains `runs: int 1..3`, `meanSolved` and `againstMean: number 0..100000` (all optional); `PopulationSetIn` gains
    `runs: int 1..1000`, `meanSolved: number 0..100000` (optional; refused when `meanSolved > trainTotal` and both are given).
  - `bench-usage` answers `rejudgeSeconds`; `config` answers `sequential: true` beside `population: true`.

- [ ] **Step 1: failing tests:**
  - `evolve8-judge-store.test.ts`:
    - `0071 is expand-only and passes the c80 lint`: every up statement matches `^alter table (evolve_bench_runs (drop|add) constraint evolve_bench_runs_purpose_check|evolve_population add column (runs|mean_solved|rejudged_at|rejudge_reason)\b)`;
      `lintMigration({ name: '0071_evolve_sequential', … })` → `[]`; the down file removes `repeat`/`rejudge` rows, narrows, drops the
      columns, and runs again after the up file.
    - `repeat and rejudge are bench purposes; bench-cached never returns them` (a newer `done` `repeat` and `rejudge` train run of
      the same version, split and base; `cachedBenchRun` returns the older `cycle` run).
    - `bench-usage counts repeat and rejudge in the week and rejudge per base`: e.g. `repeat` done 100 s, `rejudge` stopped 50 s on
      BASE, `rejudge` done 70 s on BASE2, all started a day ago → BASE `{ weekSeconds: 220, oneOffSeconds: 0, rejudgeSeconds: 50 }`, BASE2 `rejudgeSeconds: 70`.
    - `a running repeat or rejudge run blocks a rollback` (`activateStrategy` → `busy`).
    - `population-set stores runs and meanSolved; population-list reads the four new fields (null on an older row)`.
    - `rejudge active: the member becomes active, the old active retires, decided_at/decision_reason/bench set, rejudged_at and
      rejudge_reason on the row; no cooling-off starts` (`readSettings(...).lastRollbackAt` stays null).
    - `rejudge refused: no state change, rejudged_at and the reason recorded`; `rejudge once per member per base: already_rejudged`.
    - `rejudge refusals write nothing: not_in_pool (no row, or out of the pool), not_rejudgeable (active, candidate), cooling_off,
      active_changed, idea_changed`; `a retired seed member is rejudgeable`.
    - `GET /evolve/population carries runs, meanSolved, rejudgedAt and rejudgeReason`.
  - `evolve8-judge-cli.test.ts`: `bench-start takes repeat and rejudge`; `strategy-rejudge: strict schema (unknown key, outcome
    'retired', a 601-character reason → exit 2)`; `strategy-rejudge audits the previous state and decision reason`;
    `strategy-decide takes runs, meanSolved and againstMean; runs 4 is exit 2`; `population-set takes runs and meanSolved`;
    `config reports population: true and sequential: true` (keys `['population', 'queuedIdeas', 'revertRequests', 'sequential', 'settings']`).
  - Step 7 assertions this changes (edit, do not delete the tests): the `benchUsage` and `bench-usage` `toEqual`s in
    `evolve7-population-store.test.ts` gain `rejudgeSeconds: 0`; in `evolve7-population-cli.test.ts`, `BENCH_PURPOSES` equals the
    six values and the `config` keys gain `sequential`.
- [ ] **Step 2:** they fail.
- [ ] **Step 3: implement** migration, contracts, validators, store and CLI (mirror `decideStrategy`/`strategyDecide`).
- [ ] **Step 4:** `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve8-judge-store.test.ts
  test/evolve8-judge-cli.test.ts test/evolve7-population-store.test.ts test/evolve7-population-cli.test.ts test/evolve7-population-api.test.ts
  test/evolve4-strategy-store.test.ts test/evolve4-cli.test.ts test/c80-migration-lint.test.ts` passes; `npx tsc --noEmit -p .` in `server/`.
- [ ] **Step 5: commit** `evolve(8): server: migration 0071, strategy-rejudge, bench-usage re-judge sum, bench-cached full-set filter, population runs and means`.

