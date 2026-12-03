# Step 8 final fix wave (one implementer, all items; controller rulings included)

Base: 6a6eb83a. Repo /home/luca/AXION-s6, branch evolve-step8. Spec: web/docs/evolve/2026-12-03-step8-design.md; plan web/docs/evolve/2026-12-03-step8-plan.md; global constraints .superpowers/sdd/2026-12-03-step8-plan/global.md.

## Important (from the whole-branch review)

F1 (I1 + M6-2) `evolve/runner/rejudge.ts:112` — `started = first.rejudgeRuns >= 1` counts done runs only, but `bench-usage.rejudgeSeconds` counts `rejudge` runs in any state (a stopped run's seconds count). Two claimable-mission stops during v1's run 2 (~8 min each) leave v1 "not started" with > 15 of the 60 minutes used → the next call hits `cap`, writes `rejudge-ended`, and v1 is never decided. Fix: a member is started once runner-history has a `bench` start line with purpose `rejudge` for its `strategyVersion` on the base (any outcome). Compute it for every queued member, not only the head, and put started members first in the queue (S8-R13: a started member is never cut by a budget). Test: two stopped rejudge runs totalling > 15 minutes, then (next day) v1 continues and is decided; a started member that is no longer the highest d1 is still taken first.

F2 (I2 + M6-3) every way the re-judge can fail to progress must end. Today each blocks cycles indefinitely: a throw inside `step` (rejudge.ts:66-68) returns `skipped` with no wait (retries every tick); a `runBench` error before `bench-start` (165-166; no start line, so `stoppedToday` never counts it) returns `stopped` every tick; the "not in its runs read back" throw (169-172) retries daily forever; a member whose runs keep erroring retries 2 a day forever and, once started, bypasses the cap; an unknown or thrown write refusal retries daily. Controller ruling: (a) any throw or pre-start error in a call ends that call and the re-judge waits for the next UTC day (in memory), like an unknown refusal; (b) a member that has gone 2 UTC days since its first `rejudge` bench start line without a decision is given up durably: write `strategy-rejudge` with outcome `refused` and the counts-only reason `re-judged: refused: the re-judge could not be completed in 2 days (<k> of up to 3 runs done)` (this sets `rejudged_at`, survives restarts), then the queue moves on and cycles run. If that write itself fails, log it and skip the member for the UTC day. Tests for each failure route (a throw in step, a pre-start error, the read-back throw, repeated run errors over 2 days → the durable refusal; cycles then run).

F3 (I3 + M6-1) re-judge holdouts are `rejudge` runs that `bench-cached` never returns, so any exit without a write after the holdouts reruns them (and a started member bypasses the cap). Controller ruling: keep the member's and the active's re-judge holdout outcomes in memory for the UTC day (keyed by version, base, and day) and reuse them within that day; a restart may still rerun them (disclosed in the report, no server change). Test: an owner stop after both holdouts, then the next call the same day runs no holdout and writes.

F4 Server test `server/test/evolve2-runner-bodies.test.ts:1002` ("promote, rollback, and a cooling-off at the decision (the population path)") fails in the full suite: the real CLI now records a `repeat` train run (solved 2, total 2) the step 7 expectation lacks. Update the expected rows, and assert the decide bench carries `runs`, `meanSolved`, `againstMean` there.

## Fix now (from the triage)

F5 (M5-1) `popcycle.ts` `rewriteStored`: redact inside it (its catch logs `msg(e)` unredacted; it is exported and used by the re-judge).
F6 (M5-3) a stopped `repeat` run counts as a stopped `cycle` run for S7-R12 (`stoppedToday(h, 'cycle', …)` must also count `repeat`). Test.
F7 (M5-4) a test of the race against a non-whole active mean (A.mean 5.5 → floor 5, `popcycle.ts:450`): a child is raced out exactly when `solved + remaining < min(ceil(0.5·N), 5 − 2)`. If cheap, also `activeJoinsPool` with an active that already has a score.
F8 Doubled prefix: `evolve/runner/cli.ts:349` and the chip tooltip in `web/src/features/evolution/Population.tsx` print "re-judged: " before a reason that already starts with "re-judged: " ("re-judged: re-judged: refused…"). Drop the outer prefix (keep a label only if the reason lacks it); adjust `cli.test.ts` / `api-evolve-population.mjs` expectations.
F9 Collector `web/docs/evolve/step8-evidence/collect.mjs`: (M8-1) the task-id regex's left boundary must not exclude `-` (drop `-` from the lookbehind: fail closed); (M8-2) print a note when ids in tasks.json do not match the id pattern; (M8-4) git via `execFileSync('git', [...])`, not `sh -c` with interpolated shas; and check 6 must also scan the `detail` of `evolve.strategy.rejudge` audit rows (previousReason, bench) and `evolve_strategies.bench` for task ids (counts only). `node --check` it; do not run it (it reads /srv).
F10 (M6-7) `cli.ts` header text "(it counts toward it)" is stale for a re-judge tick: fix the phrase. (M4-3, M4-4) fix the bench.ts JSDoc placement above BENCH_PURPOSES and the stale population.ts:339 comment.

## Parked (do NOT change): the bar values in reason/CLI texts stay as display text; everything else in the ledger's minor list.

## Verification before committing
- `node --test evolve/runner/*.test.ts` (all pass, output pristine)
- `npx tsc --noEmit -p .` in server/ and in web/
- server: `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve2-runner-bodies.test.ts test/evolve8-judge-store.test.ts test/evolve8-judge-cli.test.ts`
- `cd web && ./scripts/api-e2e.sh api-evolve-population.mjs`
Commit in logical commits (runner re-judge F1–F3,F5–F7,F10; server test F4; UI/CLI F8; collector F9), each by path, messages `evolve(8): final review: …`.
