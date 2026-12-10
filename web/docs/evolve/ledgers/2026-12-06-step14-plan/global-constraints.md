## Global Constraints

- **Anti-gaming** (binding):
  - No task id, task text, check name, per-task result or rate in any reason, CLI line, page, new log line, test name, comment,
    commit message or committed doc.
  - Tests use synthetic fixtures, never the real task files' ids or texts.
  - Error texts never quote a file's content or an id. Never print the contents of `evolve/bench/*.json`.
- **Constants:**
  - `POPULATION.cycleReserveMin = 110`;
  - `EVOLVE_BENCH_WEEKLY = { min: 120, max: 10080, default: 240 }`, with 0 still meaning no limit;
  - screening stays at 3 results per task, chunks of at most 8, and a 200-minute cap (step 13's `SCREENING`, unchanged);
  - the selection keeps 16 train and 8 holdout.
- **Versions:**
  - `reserve-v<k>.json` holds task-set version k + 2 (`reserve-v1.json` is version 3);
  - `reserve.json` is the newest reserve;
  - screening is due only when `reserve.version === set.version` and `reserve.benchBase !== set.benchBase`.
- **Fixed texts:**
  - `OLD_SETS_REASON` is unchanged;
  - the selection's skipped reason is `left out: less informative`;
  - the help states the weekly range from `EVOLVE_BENCH_WEEKLY`, never typed.
- **Process:**
  - No commits to `main`, and never touch `/srv/axion-evolve/*`.
  - No server DB tests by implementers: they write the tests, and the controller runs them with `--maxWorkers=4`.
  - No subagents of your own. Report to the file the controller names.
  - Commit by path only, because other implementers work in the same tree.

