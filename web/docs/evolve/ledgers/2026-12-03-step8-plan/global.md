## Global constraints

- **Inherited:** step 7 §3 and the step 4–7 plans' constraints (`/home/luca/AXION-evolve/.superpowers/sdd/2026-11-29-step4-plan/global.md`).
  The live DB is written only by the live app and the mission CLI; bench code runs only in Workshop containers; judge tests run
  only in the Guard's checks image; secrets never in text, logs or git. No test touches real Docker, `/srv` or a real Guard.
- **GL-1 (install = deploy):** the installed Guard swaps its own `evolve/` into every candidate. Go-live installs and deploys the
  **same** commit back to back with the runner stopped; the owner runs stop, install, the approved deploy and start.
- **Migrations:** expand-only. 0071 widens `evolve_bench_runs.purpose` with the c80 lint exception (`DROP CONSTRAINT x` then
  re-add `CHECK x` on the same table, as 0064 and 0070) and adds four nullable columns.
- **Names:** Docker objects `axion-…`; test objects `axion-t8t-…`.
- **Anti-gaming (binding, step 4 §6.5):** no task id, per-task result or repeat subset in any reason, history line (other than
  the bench's own per-task lines, as today), population row, page, CLI output or proposer evidence. Counts and means only.
  Per-task data lives in runner memory; `calibration.json` holds sorted rates only.
- **Constants (verbatim, design §5.2, §6, S8-R12, S8-R13):** `go = 1`, `pass2 = 2`, `continue2 = 1`, `pass3 = 4/3` (in
  `SEQUENTIAL`, `evolve/runner/calibrate.ts`, nowhere else in the runner); cycle reserve **70** min; re-judge reserve **45** min;
  re-judge cap **60** engineer-minutes of `rejudge` runs per bench base; weekly cap **240** (unchanged); one-off 150 (unchanged).
- **`evolve/bench/calibration.json` (S8-R12; Task 1 writes exactly this, aggregates only, no task ids):**
  `{"benchBase":"b9d4418130c2a42a3c66f7557ce9cc4f2cb09541","runs":6,"rates":[0,0,0,0,0,0.16666666666666666,0.3333333333333333,0.5,0.5,0.5,0.6666666666666666,0.8333333333333334,1,1],"minutesPerTask":1.6428571428571428}`
- **The controller's reference simulation (same model, `Math.random`, 100 000 draws, train part):** worse-by-1 1.2%, equal 9.9%,
  +1 task 35%, +2 tasks 68%, solves-1-nobody-solved 26%, solves-2 49%; 25–36 average minutes. The seeded module will differ
  slightly; tests pin only the exit bounds (worse-by-1 ≤ 2%, +2 tasks ≥ 60%, average train minutes ≤ 40 on every row).
- **Rollout (C6 pattern, added by this plan):** the runner's population path runs only when `config` answers both
  `population: true` and `sequential: true`. `population: true` without `sequential` (a step 7 image after a Guard rollback) fails
  closed: no one-off, re-judge or cycle, one `skipped` line a UTC day (reason `JUDGE_SKIP_REASON`). Without `population` the
  step 4 cycle runs unchanged, as today. Reason: the step 7 image's strict schemas refuse `repeat`, `rejudge`, `runs`,
  `meanSolved` and `strategy-rejudge`.
- **Threshold arithmetic:** every `d` is a multiple of 1/6 (rates over 1–3 runs, means over 2 A/A runs), and float sums miss the
  bars (`19/3 − 5 >= 4/3` is `false` in Node). `sequentialStep` compares `Math.round(6·d)` with `6 × threshold` (6, 12, 6, 8).
- **Protected:** everything here is protected (`evolve/**`, server CLI/store/migration, `web/src/features/evolution/**`). One
  owner-approved go-live.
