### Task 2: approve waits, the runner yields (S11-R2)

**Files:** Modify `evolve/runner/cli.ts` (`approve <mission> [--wait <minutes>]`, 0..240, default 60), `evolve/runner/loop.ts` (`approve` lock wait; the tick's yield at its start), `evolve/runner/effects.ts` (marker read/write/remove in the runner root, mode 0600), `evolve/runner/bench.ts` (stop reason), `evolve/runner/oneoff.ts` (`stoppedToday` skips it); Tests `loop.test.ts` or `cli.test.ts`, `bench.test.ts`, `selfimprove.test.ts`.

**Interfaces:** Produces: `APPROVE_WAITING = 'an approve is waiting'` exported from `bench.ts`; effects `approveWaiting(): Promise<{ mission: string; pid: number; since: string } | null>` (null when absent, unparsable, pid dead or `since` older than 3 h; removes such a stale file), `markApproveWaiting(m: { mission; pid; since }): Promise<void>`, `clearApproveWaiting(pid: number): Promise<void>` (removes only a file naming that pid); `approve(fx, id, o?: { waitMs?: number })`.

- [ ] **Step 1: failing tests:** approve with the lock held and `waitMs` 0 → exit 4 as today; with `waitMs` and the lock freed after 2 polls → proceeds; with the lock never freed → exit 4 "waited N min", marker removed, history unchanged; the tick with a live marker → `{ kind: 'halted', reason: 'an approve of M-x is waiting' }` before any claim/idea/cycle; with a stale marker (dead pid; `since` 4 h ago) → the tick goes on and the file is gone; the bench between tasks with a live marker → stopped, reason contains `APPROVE_WAITING`, "task i of n" form, no task id; `stoppedToday` with one approve-stop + one other stop → 1; parse: `approve M-1 --wait 0`, `--wait 240`, `--wait 241` → usage error.
- [ ] **Step 2: run, see them fail.**
- [ ] **Step 3: implement.** The CLI writes the marker before waiting and removes it in `finally` and on SIGINT/SIGTERM. Poll every 5 s; print one line when it starts waiting and one every 5 minutes ("waiting for the runner to finish its current step (a cycle can take up to an hour; Ctrl-C leaves the change held)"). The tick check sits right after the PAUSED/quota checks in `tickBody`. The bench checks the marker where it checks for a claimable mission.
- [ ] **Step 4:** whole runner suite green.
- [ ] **Step 5: commit by path.** `evolve(11): S11-R2 approve waits for the runner (marker, tick and bench yield; not a counted stop)`

