## Global Constraints

- **Anti-gaming** (binding): no task id, task text, check name, per-task result, rate or repeat subset in any reason, CLI line, page, new log line or committed doc.
  - The existing bench `task` history lines and tree-removal log line are the only exceptions.
  - Tests use synthetic fixtures, never the real task files' ids.
  - Error texts never quote a file's content or an id.
- **Constants:**
  - a screening result is 3 results per reserve task;
  - a chunk is at most 8 tasks;
  - the cap is 200 engineer-minutes of `screen` runs on R in any state;
  - 2 stopped or failed `screen` runs a UTC day, not counting stops for a claimable mission or a waiting approve.
- **Purposes:** `screen` is appended last to every purpose list. It is in `SELF_IMPROVE_PURPOSES` and the rollback busy list. It is not in `FULL_PURPOSES`, `FULL_SET_PURPOSES`, `cachedBenchRun`, `weekSeconds` or the manual cap.
- **Generic data attributes** never derived as a bare forbidden name: exactly `data-testid` and `data-stale`.
- **Fixed texts:**
  - population line: `screening: <k> of <3n> task results on <base 12 hex> (<m> of 200 engineer-minutes)`;
  - skipped reason: `left out: less informative`;
  - page label: `Screening run`.
- **Bar sets:**
  - (a) is the literal `go 1, continue2 3/2, pass2 5/2, pass3 5/3`;
  - (e) is `go 1, continue2 3/2, pass2 2, pass3 3/2`, appended as `BAR_SETS[4]`;
  - `CALIBRATION_BOUNDS.betterPass15 = 0.5`.
- **Process:**
  - No commits to `main`, and never touch `/srv/axion-evolve/*`.
  - No server DB tests by implementers: they write the tests, and the controller runs them with `--maxWorkers=4`.
  - No subagents of your own. Report to the file the controller names.
  - Commit by path only, because other implementers work in the same tree.

## Review Focus

1. A reserve with 32 tasks at 3 results and 2 at 1 → a chunk of 2. Minutes on R at exactly 200 → no chunk starts. A chunk that crosses 200 is never cut (Task 4).
2. `config` without `screening: true` (an older image after a Guard rollback) → no screening run, the cycles unchanged, one log line a day (Task 4).
3. A `stopped` screen run with 3 judged tasks → those 3 results count; an `error` run's results do not (Task 1's query, Task 4's use).
4. `reserve.json` present but torn → the population tick fails closed with the generic reason. Absent with a v3 set → no screening, cycles run. Absent with a v4 set → fail closed (Task 3).
5. A candidate id in both v3's train set and the reserve, or a candidate with no counts → `selectV4` throws a text with no id (Task 6).

