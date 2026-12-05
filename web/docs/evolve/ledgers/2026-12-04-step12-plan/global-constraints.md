## Global Constraints

- Anti-gaming (step 4 §6.5, binding): no task id, task text, check name, per-task result or repeat subset in any reason, line, page, CLI output, log line or committed doc. Tests use synthetic fixtures, never the real task files' ids.
- The engineer never sees a check's code, file or path; only the names of S12-R1, in the one fixed line `Use these exact names: ` followed by each name in backticks, joined by `, `, ending with `.`.
- A v1 or v2 train task (by mission) is never a v3 holdout task.
- Bars: install values `go 1, continue2 3/2, pass2 5/2, pass3 5/3`; bounds against both active shapes: "−0.15 per task" ≤ 2%, "+0.30 per task" ≥ 60%, "the same" ≤ 15% and its train minutes ≤ 45.
- One-off cap 180 engineer-minutes.
- No commits to `main`. Never touch `/srv/axion-evolve/*`. Runner, bench and Guard tests only (no server DB tests); no subagents of your own; report to the file the controller names. Commit by path only (other implementers work in the same tree).

## Review Focus

1. A check name that is already in the request, or already in a product file of the shaped reverted tree, or only in a helper (`web/scripts/_*.mjs`) → not listed; a name in `evolve/bench/tasks.json` or `web/docs/` only (dropped paths) → listed.
2. A revert whose failing judge test is a different test in run 1 and run 2 → skipped; a Guard error on the first reverted run and ok on the retry → kept.
3. A stack containing one mission of a v2 train task → train-only; with 10 train-only tasks qualifying and 30 in all → 16 train (all 10 included only if the order reaches them) and 8 holdout, none train-only.
4. `tasks.json` v3 with `tasks-v2.json` missing → the population tick fails closed with the skip reason; v2 `tasks.json` with only `tasks-v1.json` (today's repo) → works as today.
5. A forbidden check name of one short word ("Retry") is not forbidden; `data-x-y` and "Proposals not refreshed" are.

---
