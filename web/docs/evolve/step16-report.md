# Evolution step 16 (steps continue from the website on their own): report

Date: 2026-12-18. Written for the owner.

- **Design:** `2026-12-11-step16-design.md` (rulings S16-R1..R12). **Plan:** `2026-12-11-step16-plan.md`. **Branch:** `evolve-step16`.
- **Live:** one go-live, `72dd04ca`, at 2026-12-15 20:13Z. It was the third try:
  - The first try (`55372e85`) failed because a host-only rehearsal script ran inside the Guard.
  - The second try (`9bc22d9d`) failed because the runner imported a bench file that images do not carry.
  - The Guard rolled back by itself both times.
- **Freeze and close:**
  - The step was frozen at 20:20Z, and nobody acted on it until it was ready, at 2026-12-17 14:35Z.
  - The step was closed at 2026-12-17 23:05Z.
- **Evidence:** `step16-evidence/exit-check.md`. **Ledger:** `ledgers/2026-12-11-step16-plan/progress.md`.

## Result

**Step 16 is done. Seven of the eight exit checks pass. Check 6 fails on one item: a forbidden id in a text stored before the build.**

A frozen step now runs to its end without anyone. The runner followed step 16's plan by itself and filed every request:

1. It built the tasks in a trial Guard, in their own systemd unit.
2. It pinned the pool into the rules.
3. It screened batches A and B, made the selection, and wrote the result.
4. It stopped at "ready" for the owner's close.

In the 42 hours between the freeze and ready, the controller wrote nothing to the step.

The measurement found what steps 14 and 15 found: the candidate task set **does not ship**. The pool has too few tasks with a
mid-range solve rate. Only 3 were found, and about 12 are needed.

| Exit check (design §5) | Result |
|---|---|
| 1 Tests per ruling | **Pass.** At 385e0b59: runner 1171/0 fail/1 skip, bench 87/87, Guard 321/321, outcomes 41/41, egress 24/24, both type checks clean, server 5321 passed with 0 failed, browser scripts 533 PASS and 0 FAIL. The Guard's checks on live 72dd04ca: 5322 passed |
| 2 Whole-step rehearsal | **Pass.** Host rehearsal at 72dd04ca: 55 PASS lines, ALL PASS. It covers draft, freeze, ready with no action, a dead build, Retry, Abandon and stop |
| 3 The freeze on live | **Pass.** Rules v1 frozen 20:20:35Z, before the build (20:30:58Z). The runner wrote v2 at 23:58:55Z, and it differs from v1 only in the three pool fields. The first stamped run started at 00:02:03Z, after v2 |
| 4 Hands-off | **Pass.** From freeze to ready: 45 events, all by the runner, and all 3 requests by the runner. The step's only controller rows are the freeze itself and the close note |
| 5 The build | **Pass.** It ran in its own unit on the runner's trial root and reported counts: 41 qualified of 87 candidates. No trial container or image is left. No runner restart fell inside the build, so that case is shown by the unit test only. The runner's first tick after the close removed the trial root (23:16:37Z) |
| 6 The measurement | **Fails on one item.** Batches A and B finished within their caps (390 of 720 engineer-minutes, at most 210 a day against 240). The select event and the F6 result text exist. The API refuses without a session (401). But 1 of the 140 strings the Steps tab shows holds a forbidden id: the step's goal names a mission that the build later turned into a task source. The admin view was not checked on live (no admin login, as in step 15) |
| 7 The loop kept shipping | **Pass.** From freeze to ready, 27 agent changes went live, all 27 were measured kept, and none was rolled back |
| 8 Measured (not a gate) | See below |

## What the numbers say

- **The build:** 87 candidates (missions not in any earlier set), 41 qualified tasks, 0 leftovers.
- **Batch A screened all 41:**
  - 27 tasks were always solved, 5 were never solved, and 3 had a mid-range rate.
  - Batch B confirmed all 3 mid-range tasks.
- **The candidate set does not ship.** Measured against the 50% target:

  | Child better by | Passes (A/A) | Passes (re-judged) |
  |---|---|---|
  | 0.15 per task | 31.3% | 29.4% |
  | 0.30 per task | 61.0% | 63.0% |

  The set has 7 constant tasks, and 9 more mid-range tasks are needed.
- **Growth estimate:**
  - 47 qualified tasks and 3.4 mid-range tasks come from every 100 missions.
  - At the current pace of 8.7 agent changes a day, one more mid-range task takes about 3.3 days.
  - The 9 missing ones would take about 30 days.
  - This is optimistic: recent missions are small wording fixes, and tasks built from them are solved every time.
- **What this means:** the step machinery works without hands. The benchmark still cannot see a modestly better strategy.
  More of today's missions will not fix that. The owner's power decision (FUTURE-PLAN §6, item 1) is still open.

## Found during the close

- **The forbidden id (check 6).** Step texts are scrubbed when they are stored, never again. A goal or design written before
  a build can therefore name a mission that the build later makes a task source. Follow-up: re-scrub a step's texts after its
  pool is pinned, or scrub when a step is read.
- **The owner's close did not register.** The step stayed frozen until the controller ran
  `axion-evolve step close --number 16 --outcome closed` at 23:05Z.
- **The watcher stopped.** The controller's watcher died at 08:25Z on 2026-12-17 when its session ended, so "ready" waited
  about 8.5 hours before anyone saw it. The watcher was restarted at the close.
- **F6 `release` after the close.** It refuses once the step is closed ("no step is a draft or frozen"). The 1.13.0 texts
  come from its `--fixture` form with the same facts, so no F6 release event is recorded. The only edit to them is that the
  Unreleased section says step 17 is built. Follow-up: let `release` name a closed step.

## Next

1. Step 17, which is built: patrol, artifact lineage, and hotfix H1 for the false usage-limit pause. It goes live next.
2. Step 18 follows after step 17 has been live for 24 hours.
