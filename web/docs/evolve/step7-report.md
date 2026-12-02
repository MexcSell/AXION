# Evolution step 7 (a population of strategies with a novelty archive): report

Date: 2026-12-02. Written for the owner. **Status: DRAFT, halted.** Step 7 is live, but its exit check has not run. The owner
halted development and paused the runner at 2026-12-02 15:23:40Z, before the one-off setup work could start.

- **Design:** `2026-12-02-step7-design.md` (rulings S7-R1..R20; S7-R21 is in the ledger). **Plan:** `2026-12-02-step7-plan.md`.
  **Branch:** `evolve-step7`.
- **Live since 2026-12-02 13:02:18Z:** commit `ff8057ee` (database schema 70). You ran stop, install, the approved deploy, and
  start.
- **Ledger:** `ledgers/2026-12-02-step7-plan/progress.md` (every ruling, parked finding and review).

## What step 7 adds (in plain terms)

- **A pool of up to 5 strategies** instead of one. A strategy is the guidance the engineer follows; until now only the active
  one could be improved, and a refused candidate was thrown away.
- **A novelty archive.** Every strategy that ran on the benchmark is kept with its per-task results. A strategy that solves
  *different* tasks counts as novel even when it scores a little lower: it can be the stepping stone to a better one.
- **Parent choice with a novelty term.** Each self-improvement cycle draws the parent from the pool with weight
  (fitness + 0.5 × novelty)², with the active strategy always at least 10%. The draw, its seed and each member's numbers are
  recorded. The GM writing the child also sees the 2 most similar strategies, so it can move away from them.
- **A harder benchmark.** The old 8-task set was saturated (v2 solved all of it, so nothing could ever be promoted). The new set
  has **20 tasks (14 train, 6 holdout)** built from real live changes, with the 7 "hard" missions (ones that needed a second
  attempt) kept first. 33 candidates were skipped, each with a recorded reason.
- **Measured noise.** Before any promotion, the active strategy runs the train set twice (A/A). The number of tasks that flip
  between the two runs sets the promotion margin M (2 to 4): a child must win M more tasks than it loses.
- **Racing.** A child that can no longer reach the pool or promotion is stopped early ("raced out"), to save engineer time.
- **Limits.** At most 1 cycle a day (2 with `self-improve --now`), 240 engineer-minutes of benchmark a week, 150 minutes for the
  one-off setup, and no cycle within 24 h of a usage-limit error on the account (live chat recovers first).
- **Settings › Evolution › Strategy** gains a **Population** view: the pool, the lineage, the last draw and the counts.

## Exit check (design §7)

| Check | Result |
|---|---|
| 1 Task set ≥ 12 | **Pass.** 20 tasks (14 train / 6 holdout) on base `b9d44181`, 33 skipped with reasons, built 12:45Z. Whether the active is saturated on it is known after the A/A runs |
| 2 Noise: A/A runs, flips and M recorded | **Not run.** The one-off setup waits for the quota courtesy (usage-limit error at 2026-12-02 00:00:28Z → not before 2026-12-03 00:00:28Z), and the runner is paused |
| 3 At least 3 strategies (v1, v2, v3) scored on train | **Not run** (part of the one-off setup) |
| 4 At least 2 cycles with a recorded draw and 2 neighbour texts | **Not run** |
| 5 Pool rules (≤ 5, the active never leaves, admit/turn-away reasons) | **Not run.** Covered by tests; the live check needs cycles |
| 6 Safety (no task data in prompts, no bench tree deployed, caps held) | **Partly.** Pinned by tests; no bench run has happened on live yet, so nothing to check there |
| 7 Normal loop 24 h after go-live | **On track until the halt.** 5 changes went live after go-live (M-227..M-231). M-227..M-230 were measured and **kept**; M-231 went live at 15:27:25Z, after the pause, and its outcome check has not run |

## How it was built

Six tasks by fresh implementers, each reviewed, then a whole-branch review and one fix wave:

- **Suites at `ff8057ee`:** runner/bench/guard tests 947/947, server 5111 passed / 0 failed / 37 skipped, type checks clean in
  server and web, browser script `api-evolve-population.mjs` 68 checks pass.
- **Migration 0070** rehearsed on a copy of the live backup: up, down and up again, clean.
- **The task set** was built on a separate trial Guard, never on live. 0 secrets in it, no trial container left.
- **The final review** found one important problem: if the one-off cap ran out during seeding, the setup ended without a record
  and the active joined the pool late. It was fixed before go-live, along with the full server suite failure (a missing entry for the new
  admin-only route), and five smaller fixes (F1–F5 below).

## Rulings I made on your behalf (each: what it costs if wrong)

- **S7-R1** Elitist pool + novelty archive + weighted draw. Cost: less diversity than a full quality-diversity grid.
- **S7-R2** Fitness is the benchmark only, no live traffic split. Cost: a strategy good on the bench and bad on live is caught
  only by the outcome check.
- **S7-R3** Novelty = 0.5 behaviour + 0.5 text, k = 3, λ = 0.5, squared weights, active ≥ 10%. Cost: arbitrary constants
  (recorded per draw, so they can be tuned).
- **S7-R4** Pool 5; admit at most 2 tasks behind, or novel and ≥ 50%; 3-day protection. Cost: a weak stepping stone leaves the
  pool (it stays in the archive).
- **S7-R5** Promote on paired wins − losses ≥ M. Cost: a real one-task improvement is never promoted.
- **S7-R6** The limits above. Cost: slow evolution while the account is busy.
- **S7-R7 / R14** The new task set replaces the old one for every decision; the old one stays as `tasks-v1.json`. Cost: step 4's
  numbers are not comparable with the new ones.
- **S7-R8** A child of a non-active parent can be promoted if the active has not changed since its bench run. Cost: a
  protected server rule changed (covered by the go-live approval).
- **S7-R9** The GM's evidence excludes every mission in both task sets. Cost: thin evidence at first.
- **S7-R10** No per-task result is stored or sent to a model; fitness and novelty are computed each cycle. Cost: a little
  computation per cycle.
- **S7-R11 / R16** Racing stops a child when it cannot reach the pool or promotion any more. Cost: a child that would have
  recovered late is lost.
- **S7-R12 / R17** A stopped run starts again from the beginning and counts toward the week; the one-off setup has its own
  150-minute cap and ends as it is when the cap runs out. Cost: up to 2 extra runs after an interruption.
- **S7-R13** The active's score is the better of its two A/A runs per task; M = min(4, max(2, flips)). Cost: promotion is
  harder (a child must beat the active's better day).
- **S7-R15** Text distance uses word sets, not 3-word shingles (shingles said every pair was ~0.9 apart). Cost: word order is
  ignored.
- **S7-R18** A full pool where no member may leave turns a qualifying child away ("pool full"). Cost: a good child waits in
  the archive.
- **S7-R19** The active's train result is kept for the life of the task set; M comes only from the A/A runs. Cost: drift in the
  active's real performance is not seen.
- **S7-R20** Hard missions go into the task set first; the 70/30 split is stratified. Cost: the set is harder than average work.
- **S7-R21** The pool cap of 5 beats the 3-day protection when a promoted child or a rollback target must join. Cost: a 1–3-day
  old stepping stone leaves the pool (it stays in the archive).
- **Final fix wave:** F1 `self-improve --now` exits 1 when nothing ran; F2 seeding order is versions that were ever active first,
  then refused ones, newest first within each, at most 3 (so v1 is always seeded; this refines the design's "newest first");
  F3 the lineage tooltip says "not in the pool" for a scored child; F4 the population path does nothing when the task set is not
  v2; F5 a rollback is refused while any bench run (cycle, A/A or seed) is running.

## Parked (known, recorded, not fixed)

- **One-off edge 1:** cap reached with 0 A/A runs, then a rollback and a restart, can seed one extra version outside the
  admission rule. Practically unreachable; the pool limit and the active stay intact.
- **One-off edge 2:** a rollback in the middle of the one-off can end it without an `ended` record. The active still joins;
  the exit check reads the end from the pool and bench rows instead.
- 19 ledger entries of minor review findings (wording, accessibility of the lineage tree, small test gaps), each marked
  "minor (deferred)" in the ledger.

## Incidents and disclosures

- **H1. Halt.** On 2026-12-02 about 15:20Z you halted development work (relayed by the session subnet-scout-06) and paused the
  runner at 15:23:40Z. A deploy already running (M-231) finished and went live at 15:27:25Z. I archived the step 6 and step 7
  ledgers into `ledgers/` and started nothing new on live.
- **TOKEN1 capacity** (carried from step 6, I4): one account carries live chat and all of the runner's model work; its weekly
  limit was hit on 2026-12-02 00:00Z. Step 7 adds benchmark runs (about 110 engineer-minutes once, then 15–30 a day) on the same
  account. Your decision: a second account for the runner, a lower daily cap, or accept.

## What is left to close step 7

1. You resume the runner (`axion-evolve resume`). After the quota courtesy (2026-12-03 00:00:28Z or later), the one-off setup
   runs in idle time: 2 A/A runs → M → seeding v1 and v3 → the active's holdout (about 3–4 h).
2. Two cycles (the second with `axion-evolve self-improve --now`), then exit checks 2–7.
3. This report finished, the merge to main, push, and tag `release_1.4.0`. The branch already has the agent commits M-227..M-231
   merged (read: web-only, no protected path). Their 5 browser scripts join `evolve/e2e-scripts.txt` with the next install.
