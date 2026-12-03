# Step 10 exit-check evidence

Collected by the controller by hand on 2026-12-03 (commands named per section; counts and reasons only, no task id).

## Go-live (design §4 check 3, first half)

- **Attempt 1, 12:25:45Z, `cc811fec`: rejected at the Guard's checks (12:39:13Z).** Two browser scripts failed the admin sign-in
  with an empty (non-JSON) reply. golive took its exit 7 path: it re-installed the live `292e8d5b`, started the runner and kept
  it paused. Nothing on live changed.
- **Cause (reproduced with `axion-guard test`, which deploys nothing):** `web/scripts/api-evolve-strategy.mjs` (step 9's last
  commit `948207a8`, first deployed in this go-live) saves 20 cycles a day into its lane's e2e database. The next script on that
  lane starts its API by migrating the database down to 0, and migration 0072's down step refuses a stored cycles value above 2
  on purpose (it protects a rollback to the step 8 image). That API never came up within its 40 s wait, so the next script's
  sign-in got the dev server's error page. Proof: the two scripts pass alone on `cc811fec` (7 s each) and on live `292e8d5b`, and
  fail after `api-evolve-strategy.mjs` (41 s each, the wait running out).
- **Fix `40a76223`:** the script puts the bench numbers back to 1 and 240 at its end, pass or fail, and checks that it did. The
  failing order (`api-evolve-strategy` → the two) passes on `40a76223`. The migration is unchanged.
- **Attempt 2, `40a76223`:** the owner's one line (`axion-evolve resume && evolve/golive.sh …`; the resume lifts attempt 1's
  pause, which golive leaves alone because it names another commit). Paused 14:34:29Z, installed, approved deploy live
  14:45:48Z (image `40a76223913a-20261203T143433Z`, slot green), runner started, golive's own pause resumed 14:45:51Z;
  **exit 0**. Installed = live = `40a76223`.

## Check 1: calibration (both tables from the committed module, bounds met, pinned by tests)

`node --experimental-strip-types evolve/runner/calibrate.ts` on `40a76223` (base `b9d4418130c2`, 14 train tasks, 100 000 draws,
seed 20261203):

| active | 1 task worse | the same | 1 better | 2 better | solves 1 nobody solved | solves 2 | train min (max) |
|---|---|---|---|---|---|---|---|
| 2 full runs (A/A) | 1.7% | 12.5% | 41.0% | 74.1% | 31.2% | 54.1% | 38.1 |
| 1 full + 2 repeat runs (as on live) | 0.9% | 9.8% | 39.9% | 76.4% | 29.0% | 53.6% | 37.8 |

Bounds: worse ≤ 2% (1.7, 0.9), 2 better ≥ 60% (74.1, 76.4), train part ≤ 40 minutes (max 38.1, 37.8). Identical to the design
table. Tests: `calibrate.test.ts` ("the exit bounds hold" for both shapes, `sequentialStep: run 1..3`, `barText`).

## Check 2: turnover rules (tests)

Runner suite on `40a76223`: 742/742 (Guard 304/304, bench and outcomes 57/57, server and web type checks clean). The step 10
tests:

- S10-R1: youngLeaver is the weakest young non-active member by f + λn; it leaves only when the child is one task fitter (1e-9
  epsilon) AND scores higher (the active is never returned; an empty young set → none).
- S10-R1: every member under 3 days old: a child at least one task above the weakest one replaces it; under the margin → pool
  full; an old member leaves first; the pool stays at 5.
- S10-R1: the turnover's leave write refused → "pool full", the child not joined, nothing else written, the refusal logged.
- S10-R2: a run-1 lead of exactly half a task continues to a repeat run; under +0.5 refused, no repeat run.
- S10-R7: a bench run stopped because a mission was claimable is not a stopped run of the day; other stops still count.
- S10-R8: stop, quota-pause and error reasons name "task i of n", never a task id of the fixture set.

## Check 5: overlap (S10-R5)

M-248 was filed 11:40:55Z while child v11's train run was going. 11:43:43Z the bench stopped between tasks ("a mission is
claimable", 4 of 5 done); M-248 was claimed 11:44:16Z (33 s), passed its proof and attack, went live 12:02:42Z and was kept
12:03:48Z. The overlap works as designed: a run stops and later starts again from the beginning (S7-R12). Two defects found and
fixed in step 10: such a stop counted toward the "2 stopped runs hold the day's cycles" rule (S10-R7), and the stop reason named
the next task (S10-R8). Both are pinned by the tests above.

## Check 3 (second half) and check 4: the first cycle on step 10 (runner history, `axion-evolve population`)

Cycle `s20261203150618`, started 15:06:34Z (the first idle tick after M-250 was measured), child v13:

- 15:07:16Z train run start, 14 tasks; 15:46:08Z done, **6 of 14** (1365 s).
- 15:46:10Z `left` v4: "left the pool (replaced by v13: it solves at least one task more on average (fitness 0.43 vs 0.36) and
  scores higher with novelty, S10-R1)". 6/14 against 5/14: exactly one task, the margin's edge.
- 15:46:11Z `joined` v13 ("admitted: at most 2 tasks behind the active").
- 15:46:11Z cycle end: "refused: mean 6.0 over 1 run vs the active's 7.3 over 3 **(+0.5 needed to continue)** (engineer 23 vs
  25 min on train); admitted: at most 2 tasks behind the active; v4 left the pool".

`axion-evolve population` after it: "pool (5 of 5)": v1 (active, 7.3 over 3 runs), v2, v3, v6, v13; the judge line reads
"+0.5 to continue after run 1; +2 passes after run 2, under +1 refused; +1.33 passes after run 3".

- **Check 3:** a run-1 reason states the new bar. **Pass.**
- **Check 4:** a turnover line (S10-R1) on live within the first hour. **Pass** (the turnover). A repeat run after a run-1 lead
  between 1/2 and 1 has not happened yet: v13's lead was negative.

S10-R7 on live: the cycle started although today already had two stopped bench runs (11:43 stopped for a claimable mission,
12:27 stopped by golive's pause); under step 9 the two would have held cycles for the rest of the UTC day.

## Check 6: the loop kept shipping

M-250 (an idea, filed 14:46:49Z, a minute after golive's resume): proof passed, live 15:04:49Z, kept 15:05:54Z ("no journey got
worse"). Then the cycle above on the next idle tick.

## Check 4, added at 17:55Z: the repeat run at the new bar, and two more turnovers

- Cycle `s20261203160814`, child v14: train run 16:09:08Z–16:45:48Z, **8 of 14** (+0.67 over the active's 7.33: continue under
  S10-R2, refused under step 9's +1); repeat run 16:45:53Z–17:08:33Z on the subset, 6 of 9; 17:08:36Z `left` v2 ("replaced by
  v14: … (fitness 0.54 vs 0.39) …, S10-R1"), `joined` v14 (2 runs, mean 7.5); end "refused: mean 7.5 over 2 runs vs the
  active's 7.3 over 3 (+2 needed to pass, +1 to continue)".
- Cycle `s20261203171136`, child v15: 7 of 14; 17:52:24Z `left` v13 ("replaced by v15: … (fitness 0.50 vs 0.43) …, S10-R1");
  end "refused: mean 7.0 over 1 run vs the active's 7.3 over 3 (+0.5 needed to continue)".
- Meanwhile M-251 live 16:06:51Z and kept 16:07:55Z (check 6).
