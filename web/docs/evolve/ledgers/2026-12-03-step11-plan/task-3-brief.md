### Task 3: golive one at a time, its own earlier pause, every line logged (S11-R4, R5); the Guard's test cap (S11-R6)

**Files:** Modify `evolve/golive.sh`, `evolve/guard/effects-docker.ts` (scripts-mode timeout), `evolve/guard/config.ts` if a helper belongs there; Tests `evolve/guard/golive.test.ts`, the Guard test file that covers `test` / effects-docker timeouts.

**Interfaces:** Produces: `testCapMs(scripts: number, serverTests: number): number` = clamp(10 min + 60 s × scripts + 120 s × serverTests, 30 min, 120 min), used only when `o.mode === 'scripts'`.

- [ ] **Step 1: failing tests:** golive with the lock held by another process → exit 2, no `axion-evolve pause` call; paused with reason `paused by the owner at …: golive 0123456789ab` and quota pause no → golive pauses with its own reason, and on success resumes (exit 0, "took over the pause of an earlier golive (0123456789ab)"); the same with an active quota pause → left alone (as today); a pause with any other reason → left alone; the exit 7 path after a takeover → still paused; every `golive:` line (including the final one) is in the log file; `testCapMs(68, 0)` = 78 min, `(4, 0)` = 30 min, `(200, 10)` = 120 min; the deploy checks keep `cfg.checksTimeoutMs`.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement.** golive: `exec 9>"$ROOT/golive.lock"; flock -n 9 || { echo …; exit 2; }` before step 1; choose `LOG` at the start (keep the `GOLIVE_LOG` override and the mktemp fallback); `say`/`finish` append to it. The takeover regex: the paused line ends with `: golive [0-9a-f]{12})`.
- [ ] **Step 4:** Guard suite green (golive tests included).
- [ ] **Step 5: commit by path.** `evolve(11): S11-R4/R5 golive lock, takes over its own earlier pause, logs every line; S11-R6 the test cap scales`

