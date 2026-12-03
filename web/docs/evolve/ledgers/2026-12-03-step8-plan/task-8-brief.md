### Task 8: the step 8 evidence collector (wave 3: after T1)

**Files:**
- Create: `web/docs/evolve/step8-evidence/collect.mjs`, `web/docs/evolve/step8-evidence/calibration.md`
- Modify: `web/docs/improve/STATE.md` (a step 8 "in progress" line and S8-R8: a task-set rebuild re-runs the calibration;
  `calibrate.test.ts` fails until `calibration.json` names the new base)

**Interfaces:**
- Consumes: T1's script (`node evolve/runner/calibrate.ts`); `/srv/axion-evolve/runner-history.jsonl`, `history.jsonl`, `outcomes.jsonl`;
  `axion-evolve population`; read-only `psql` as step 7's (`sudo -u postgres psql -d axion -Atc …`).
- Produces: `node web/docs/evolve/step8-evidence/collect.mjs [since ISO] > web/docs/evolve/step8-evidence/exit-check.md`. Read-only
  like step 7's collector (same helpers `jsonl`, `after`, `sh`, `pick`); one section per design §7 check, in order:
  1. Calibration: the script's table (`calibrate.ts` resolved from the collector's own URL) and the three bounds as PASS/CHECK; the
     runner files that define `pass3` (expected: `calibrate.ts` only, by `grep -l` over `evolve/runner/*.ts` minus tests).
  2. Fair score: `axion-evolve population`; `select version, in_pool, runs, mean_solved, train_solved, rejudged_at from evolve_population` on the current base.
  3. Re-judge: `population` lines `rejudge`/`rejudge-ended`; `evolve.strategy.rejudge` audit rows (at, subject, `detail->>'outcome'`).
  4. Cycles: `self-improve` lines since go-live with `scores`, `repeatRuns` and the reason.
  5. Limits: engineer minutes per purpose over the last 7 days and the re-judge sum on the base (`evolve_bench_runs`); per cycle the
     end line's `repeatRuns` and the `repeat` bench starts between its start and end lines (both ≤ 2).
  6. Safety: the **count** of task ids (from the installed `tasks.json`) found in `self-improve`/`population` reasons,
     `evolve_strategies.decision_reason`, `evolve_population.left_reason`/`rejudge_reason`; it prints counts and field names only,
     never a match (the output is committed). Switched commits as step 7's.
  7. Overlap: bench runs that ended `stopped` with "a mission is claimable" (run id, purpose and time only: a bench end reason can
     name a task) and the mission end lines that followed; missions
     ended and live, outcome verdicts, pause/resume (as step 7's check 7).
  `calibration.md` = the script's output on this commit (G6: the report includes it).
- [ ] **Step 1:** write `collect.mjs`; `node --check web/docs/evolve/step8-evidence/collect.mjs` passes. It is not run here (it reads `/srv`).
- [ ] **Step 2:** `node evolve/runner/calibrate.ts > web/docs/evolve/step8-evidence/calibration.md`; read it: no task id, the bounds hold.
- [ ] **Step 3: commit** `docs(evolve/8): evidence collector, the calibration table, STATE`.

