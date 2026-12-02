**How to run tests:**
- Runner: `node --test evolve/runner/*.test.ts`; bench builder: `node --test evolve/bench/*.test.ts`
- Server: `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts <files>`; the full suite only with
  `--maxWorkers=4`.
- Typecheck: `npx tsc --noEmit -p .` inside `server/` and inside `web/` (never at the repo root).
- Browser scripts: `cd web && ./scripts/api-e2e.sh <name>.mjs`.

---
## Global constraints

- **Inherited:** step 4's `global.md` (`/home/luca/AXION-evolve/.superpowers/sdd/2026-11-29-step4-plan/global.md`) and the
  step 5 and step 6 plans' constraints. Test objects use the prefix `axion-t7t-`. No test touches real Docker, `/srv` or a
  real Guard.
- **Constants (`POPULATION` in `evolve/runner/population.ts`, every value from the design):** `poolMax: 5`, `k: 3`,
  `lambda: 0.5`, `activeMinWeight: 0.10`, `nearDuplicate: 0.15`, `admitBehind: 2`, `admitNovelFitness: 0.5`,
  `evictProtectMs: 3 days`, `marginMin: 2`, `marginMax: 4`, `weeklyEngineerMin: 240`, `oneOffEngineerMin: 150`,
  `quotaCourtesyMs: 24 h`, `stoppedPerPurposePerDay: 2`, `neighbours: 2`. A test pins each value.
- **Anti-gaming (binding):** behaviour descriptors, per-task results and task ids never reach a model prompt (proposer or
  screen), a history `reason`, or `evolve_population`. Neighbour texts go through `cleanText(…, scrubber(forbidden), true)`
  like the parent's. `forbidden` = the union of `forbiddenOf(v2)` and `forbiddenOf(v1)`.
- **Rollout (C6 pattern):** the runner uses the new CLI commands, purposes and `againstVersion` only when `config` reports
  `population: true`. Otherwise it runs the step 4 cycle unchanged (an older live image after a rollback).
- **Migrations:** 0070 is expand-only. The CHECK widening uses the c80 lint exception (`DROP CONSTRAINT x` then re-add
  `CHECK x` on the same table), pinned by `server/test/c80-migration-lint.test.ts`.
- **Protected:** everything here is protected (`evolve/**`, server CLI/store/migration, `web/src/features/evolution/**`).
  One owner-approved go-live.

- Host rules: never touch /srv, real Docker, the live database `axion`, or other apps' databases. Server tests use the
  `axion_test` database through the existing vitest config. Never run the full server suite with more than 4 workers.
- Never print secret values. No `pkill -f`; kill by port if ever needed.
- Commit only your own paths: `git add <paths> && git commit -m "…" -- <paths>`; another implementer may be committing in
  the same worktree at the same time: if git reports index.lock, wait a few seconds and retry.
- Design (the authority the plan argues from): web/docs/evolve/2026-12-02-step7-design.md; §10 and §11 rulings override
  its earlier sections.
