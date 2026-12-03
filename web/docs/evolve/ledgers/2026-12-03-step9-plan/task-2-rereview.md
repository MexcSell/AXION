# Task 2 re-review (fix round 1, 5feb0ba6..0b4ae776)

- I1 (bench cap never follows a 0 to the 4 h hang guard): ADDRESSED. bench.ts benchCapMs = max(60 s, min(engineerMs ?? CAPS.engineerMs, wallMs ?? CAPS.engineerMs, CAPS.engineerMs)); the noEngineerLimit spread is gone from the runBench call, runTask's parameter and its fx.engineer call; HANG_GUARD_MS import removed; benchCapMs has no other caller. loop.ts (real changes) untouched, keeps the hang guard. bench.test pins 30/30/30/10 (+20 with a set wall) and asserts the flag is absent on every bench engineer call.
- I2 (over weekly budget, no CLI call per idle tick): ADDRESSED. selfimprove.ts populationTick: budgetHeld {base, at, weeklyMin} is set whenever cycleBudget refuses, deleted when it passes; the new early return (known === 'done' && rejudgeKnown === 'none' && budgetKnown) sits before cooling-off, benchStopReason, oneOffStep, rejudgeStep and bench-usage. Keyed by base and weeklyMin, 15 min window, overwritten on each fresh read. New test asserts calls.length unchanged over two idle ticks within 15 min, a re-read at 15 min (one budget line), and a changed benchWeeklyMinutes read at once.
- Exit-check addition (status lines): ADDRESSED. cli.ts selfImproveLimitLines prints "cycles per day: N | no limit | off" and "bench minutes per week: N | no limit" (absent 240; bad value or unreadable config prints "?"); cli.test covers 20/600, 0/0, off, absent, null row, negative, unreadable.

New breakage in the fix diff: none Critical/Important.
- Memo cannot suppress a re-judge (requires rejudgeKnown === 'none', same quiet window logic) or a one-off (requires known === 'done'). It cannot survive a base change (base is in the key) nor a budget-setting change. It is in-memory per runner, so a restart reads again. A cooling-off after a rollback also returns null, so no conflict.
- Minor: after the week frees, a cycle can start up to 15 min late (disclosed, tested). Minor: the memo can delay the new UTC day's budget line by up to 15 min across midnight (harmless).

Out-of-scope observations: none.

Fix round: all findings addressed, no new Critical/Important breakage.
