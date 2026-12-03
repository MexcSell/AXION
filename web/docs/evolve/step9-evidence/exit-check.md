# Step 9 exit-check evidence

Collected by the controller by hand on 2026-12-03 (commands named per section; counts and reasons only, no task id).

## Live state (`axion-guard status`, `axion-evolve status`, 2026-12-03T10:29:23Z)

```
active slot: green
  image:    a1216087766d-20261203T092756Z
  commit:   a1216087766dda1b236437a305d047cacd1613b2
  checks:   5146 passed (the next deploy's test floor, unless baseline.json is higher)
paused: no
quota pause: no
runner lock: held by pid 2733608
guard: idle
limits in force: 48 changes/day, wall 45 min, engineer 30 min, pause after 2 rolled back, ideas on
cycles per day: 20
bench minutes per week: no limit
changes today (UTC): 13 of 48
rolled back in a row: 0 (pauses at 2)
installed (INSTALLED_COMMIT): 11848936dd3b231f23cc5e2fc19361d62e47cba4
```

Live is M-246 (`a1216087`), an agent change on top of the step 9 commit; the installed runner and Guard are the step 9 commit
`11848936` (an agent change never touches `evolve/`).

## Check 1: 0 = "no limit" on the page and in the status; the runner obeys (tests per item)

- Live status above: "bench minutes per week: no limit" for the stored 0; "cycles per day: 20".
- Runner tests named "step 9" / "S9-R…": limits 3, selfimprove 8, cli 11, loop 5, population 2, bench 2, scorecard 1, workshop 1
  (a stored 0 → no limit for changes, wall, engineer, rollbacks, cycles and the weekly budget; status text "no limit"; the
  4 h hang guard; the bench task cap stays 30 minutes). Server `evolve9-no-limit.test.ts` (0 and the ranges through the API).
- Page: the "0 = no limit" hints and "N (no limit)" on the scorecard (`web/src/features/evolution/*`, step 9 Task 3 screenshots
  at 1440×900).

## Check 2: absent values never read as no limit

- `limits.test.ts`: "weeklyBudgetMin: absent → 240 (a step 8 image after a Guard rollback); 0 → null".
- `selfimprove.test.ts`: "cyclesPerDay: absent or invalid → off; 0 → null (no day cap)"; "benchCyclesPerDay 0 → no day cap;
  absent → no cycle at all"; "the weekly budget from benchWeeklyMinutes; absent → 240 (a step 8 config answer)".
- Live: until the 09:25Z save, the stored row had no 0 and the runner showed "cycles per day: 2", "bench minutes per week: 240".

## Check 3: 20 cycles a day accepted end to end (page → API → DB → runner)

- Browser script `web/scripts/api-evolve-strategy.mjs` on a fresh test server (DATA_MODE=api): "Save stores benchCyclesPerDay 20
  and benchWeeklyMinutes 0 on the server" PASS; "after a reload the form shows 20 and 0" PASS; all checks passed.
- Live: `settings-set` {benchCyclesPerDay 20, benchWeeklyMinutes 0} answered ok (audited, 09:25Z, at the owner's instruction);
  the runner's status shows 20 and "no limit"; cycles started back to back afterwards (check 4).

## Check 4: bench minutes per week on the page; the budget uses it; 0 removes the budget and the reserves

- Page field "Bench minutes per week" (default 240, 0 or 60..10080); `selfimprove.test.ts` "0 → no budget line".
- Live: the week had used 155 of the old 240 by 07:44Z; with 0, cycles started at 09:41Z and 10:20Z/10:22Z with no `budget`
  line (a cycle needs 70 minutes of reserve under a number; none was asked).

## Check 5: step 9 went live with golive.sh, in one owner command

- 09:08:20Z `pause` "paused by the owner …: golive 11848936dd3b"; the runner was idle and M-245 already measured (kept 09:07:14Z),
  so no wait; stop; install (`install: done (guard 11848936…)`); approved deploy into axion-blue (`schema at version 72`,
  `{"outcome":"live"}`, checks 5146); start; 09:20:06Z `resume` "PAUSED removed". Exit 0. Installed = live = `11848936`.

## Check 6: the loop kept shipping real changes; no limit that is not a settings item changed

Runner history since go-live (09:20:06Z), counted by hand from `/srv/axion-evolve/runner-history.jsonl` (no per-task line):

| UTC | Line |
|---|---|
| 09:20:50 | idea filed M-246 (the first round after the resume) |
| 09:39:51 / 09:40:59 | M-246 live / outcome **kept** |
| 09:41:37 | cycle `s20261203094124` starts on an idle tick (S9-R9): parent v6, child v8 |
| 10:18:44 | refused after run 1: mean 8.0 over 1 run vs the active's 7.3 over 3 (+1 needed to continue); not admitted: pool full (5 members, none may leave) |
| 10:20:07 | idea round: the idea was judged out by the tester (no mission filed) |
| 10:20:37 / 10:21:24 | cycle `s20261203102023`: the child's guidance **screened out** by the tester (it quoted details that looked drawn from benchmark tasks); no bench run |
| 10:22:25 | cycle `s20261203102210`: parent v3, child v10 |
| 11:07:06 | refused after run 1: mean 6.0 over 1 run vs 7.3 (+1 needed); not admitted: pool full |
| 11:08:26 | idea filed M-247 (the next tick after the cycle) |
| 11:26:18 / 11:27:23 | M-247 live / outcome **kept** |

- Real changes live since go-live: 2 (M-246, M-247), both measured and kept; 0 rolled back. Cycles: 3 started, 2 benchmarked and
  refused after run 1 under the step 8 rule, 1 screened out before any bench work. No `budget` line (weekly 0).
- Host constants at `11848936` vs step 8's `4b1cd026` (`git grep` in `evolve/runner`, tests excluded): SELF_IMPROVE_WALL_MS 3 h,
  re-judge cap 60 and reserve 45, cycle reserve 70, one-off 150, stopped runs 2 a day, MANUAL_BENCH_PER_DAY 2, the engineer
  ceiling 30 min: all unchanged. New: HANG_GUARD_MS 4 h (S9-R4b). The weekly 240 moved from a constant to the setting's default.
- Not seen on live (carried from steps 7 and 8, check 7 there): a real change arriving while a bench run is going. Ideas and
  cycles took turns; no mission became claimable during a bench run.
