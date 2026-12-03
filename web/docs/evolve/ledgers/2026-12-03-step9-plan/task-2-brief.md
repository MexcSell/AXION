### Task 2: Runner (limits, loop, workshop, self-improve, budget, scheduling, CLI)

**Files:** `evolve/runner/{limits,loop,ideas,bench,scorecard,workshop,effects,selfimprove,population,rejudge,cli,config}.ts`
and their tests.

**Interfaces — Consumes:** Task 1's contract names (the runner does not import server code; it keeps its own copy in
`DbSettings`: add `benchWeeklyMinutes?: number`). **Produces:**
- `Limits = { changesPerDay: number | null; wallMs: number | null; engineerMs: number | null; rollbacksToPause: number | null;
  ideasEnabled: boolean }`; `effectiveLimits`: stored 0 → null; non-zero → today's min()/floor; negatives → `ConfigError`.
- `underLimit(n, limit)` in `limits.ts`; `HANG_GUARD_MS`; `limitText(limit, unit)` → "no limit" | "N unit".
- `cyclesPerDay(st): number | null | 'off'` — `'off'` when absent/not an integer (S9-R3), `null` when 0 (no limit), else
  min(v, 20). Callers: `'off'` → no cycle; `null` → no day cap.
- `weeklyBudgetMin(st): number | null` — absent → 240; 0 → null. `cycleBudget(weekSeconds, weeklyMin)` and
  `rejudgeBudget({..., weeklyMin})`: `weeklyMin === null` → no week check and no reserve (the re-judge's own 60 cap stays).
- S9-R9 in `loop.ts`' idle branch: with ideas on, `selfImproveTick` also runs when `idea === null` (no round due); a due idea
  round still runs first; a filed idea is claimed as today.
- `axion-evolve self-improve --now`: the day-cap refusal applies only when the tick would start a cycle; a qualifying
  re-judge or the one-off work runs whatever the day count (matches its documented behaviour; step 8 left it refusing).
- Status (`cli.ts`), scorecard sync: carry 0 for null, print "no limit".

- [ ] Tests first, one per Review Focus line 1-5, plus: each of the four limits at 0 (never capped / never paused / no wall
      throw before the hang guard / engineer cap = HANG_GUARD_MS); absent vs 0 for cycles and weekly; 20 cycles honoured;
      weekly 0 → no `budget` line and no reserve; S9-R9 idle tick with ideas on and no round runs self-improve; `--now` runs
      a re-judge at the day cap; status prints "no limit"; sync envelope carries 0.
- [ ] Update the old-semantics tests (recon: `limits.test.ts:13-30`, `selfimprove.test.ts:632-663`, `loop.test.ts:3139,3145`,
      `population.test.ts` budget texts).
- [ ] Full runner suite green; `tsc` clean; commit.

