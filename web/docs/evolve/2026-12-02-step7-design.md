# Evolution step 7: a population of strategies with a novelty archive (design)

Date: 2026-12-02. Written for the owner and for the builders who plan and build it. Status: **decided by the controller under
the owner's delegation** ("decide yourself, ask no questions", 2026-11-29). Every call here is the controller's ruling (S7-Rn),
not something the owner picked. It builds on `2026-11-29-step4-design.md` (strategy as data, replay benchmark, the
self-improvement cycle; its §6.5 anti-gaming rules stay binding) and `2026-12-01-step6-design.md` (outcome metrics).

## 1. Why

Step 4 made the improver improve itself, one candidate at a time: each day the GM rewrites the **active** strategy's guidance,
the benchmark compares the candidate with the active one, and the candidate is either promoted or thrown away. On live this has
run three times (v2 promoted 2026-11-30; v3 refused 2026-12-01, train 3/6 vs 6/6; the 2026-12-02 cycle hit the account's
weekly limit). Three problems show:

- **Greedy and forgetful.** Only the active strategy can be a parent, and a refused candidate is never used again. A variant
  that is slightly worse overall but solves different tasks is lost, though it could be the stepping stone to a better one.
  This is the case for a **population** and a **novelty archive** (idea 2 of the step 4 roadmap).
- **No headroom.** The task set has 8 tasks (6 train, 2 holdout), and v2 solves all of them. A better strategy cannot score
  higher, so nothing can be promoted any more, whatever the GM proposes.
- **Unknown noise.** No strategy was ever run twice on the same tasks. v3's 3/6 could be a worse strategy or bad luck.

Roadmap exit for step 7 (step 4 design §2): **two or more strategies compete on the benchmark; parents are chosen with a novelty
term.**

## 2. Goals, non-goals, anti-goals

**Goals**
- **G1: a larger task set.** Rebuild `evolve/bench/tasks.json` on a new bench base with the missions that went live since
  step 4 (M-161 to M-219, about 30 usable), so the active strategy no longer solves every task. Target ≥ 16 tasks.
- **G2: noise measured.** Run the active strategy twice on the same split (an A/A run, as in step 6) and set the promotion
  margin from it.
- **G3: a population.** Keep up to 5 strategies in a pool: the active one plus up to 4 others. Each pool member has a
  benchmark score and a novelty score on the current bench base. An **archive** keeps every strategy ever scored on that
  base (pool or not) for the novelty computation.
- **G4: novelty-weighted parent choice.** Each self-improvement cycle picks its parent from the pool, by a weighted draw over
  fitness plus a novelty term. The draw, its weights and its seed are recorded.
- **G5: novelty pressure in proposals.** The proposer gets its parent's text plus the texts of the two archive strategies
  nearest to the parent, and is asked for a change that differs from them.
- **G6: a child can enter the pool without being promoted.** It is promoted to active only by the promotion rule against the
  active strategy (§5.6). Otherwise it can still join the pool when it is good enough or novel enough (§5.5).
- **G7: visible.** The Evolution page shows the pool, the archive, the lineage (who is whose parent) and each cycle's draw.
- **G8: cost caps that hold if the owner changes nothing** (TOKEN1 stays shared with live chat).

**Non-goals (step 7)**
- **No live traffic split.** Only the active strategy builds real changes. Live outcomes (step 6) per strategy version are
  shown on the page but are not a fitness term. Live per-strategy fitness needs a traffic split, which is a later step
  (S7-R2).
- No crossover of two parents: one parent per child.
- No change to what a strategy may hold: `engineer_guidance` only (S4-R12); `idea_guidance` stays the parent's.
- No change to the Guard, the gates, the proof check, the attacker or the outcome check.
- No new model account.

**Anti-goals (a failure even if it works technically)**
- **Benchmark gaming** (step 4 §6.5, unchanged). The per-task results that make a strategy's behaviour descriptor (§5.3) are
  used only by the runner's deterministic code, never shown to the proposer or the screen. The proposer still sees aggregate
  scores only.
- **Quota burn.** A population multiplies benchmark runs. Live chat for real users shares the account, so the caps in §6 are
  hard limits, not targets.
- **A pool of near copies.** Novelty that only rewards reworded text. Text distance alone is not novelty: behaviour counts
  equally (§5.3), and a near duplicate is refused before any benchmark run (§5.4).
- **Silent change.** No strategy becomes active without the existing visible record (step 4 G5).

## 3. Constraints (binding, from earlier steps)

- Everything step 4 §4 lists: the live DB is written only by the live app and the mission CLI; agent and bench code run only
  in Workshop containers; judge tests run only in the Guard's checks image; secrets never in text, logs or git;
  migrations expand-only; Docker names `axion-…`, test objects `axion-t7t-…`.
- The installed Guard swaps its own `evolve/` into every candidate. Install and deploy the **same** commit back to back with
  the runner stopped (GL-1). The owner runs stop, install, the approved deploy and start.
- Rebuilding `tasks.json` is a protected, owner-visible act (S4-R16): built on the step 7 code commit **B7**, added in
  **B7+1**, which changes nothing else; the owner approves one deploy of B7+1.
- Server vitest on this host: `--maxWorkers=4` (role `axion` is capped at 45 connections, shared with live).

## 4. Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. Elitist pool + novelty archive; parent by a weighted draw over fitness + novelty; fitness from the benchmark only** | Small (pool of 5), cheap, deterministic and recorded. Novelty from two cheap signals (which tasks are solved, and text distance). Fits the step 4 cycle: one child a day | **Chosen (S7-R1)** |
| B. MAP-Elites (a grid of cells by behaviour features, the best per cell) | Strong diversity in the literature, but needs meaningful feature axes and many evaluations to fill cells; at one child a day the grid stays almost empty | Rejected |
| C. Live A/B: split real missions across pool strategies | Real fitness, but sparse (nearly every live change is `kept`), slow (days per comparison), and a weaker strategy builds real changes | Rejected for step 7 (S7-R2) |
| D. Several islands (separate populations, occasional migration) | Robust exploration, but multiplies benchmark cost | Rejected: cost |

## 5. Design

### 5.1 The task set, version 2 (G1)

- `build-tasks.ts` runs on **B7** with candidates: every mission in `went-live.jsonl` from M-161 on, minus reverts, injected
  demos (`evolve.injected`, `KNOWN_INJECTED_MISSIONS`, missions whose commit subject starts `Revert` or contains `injected`),
  plus the step 4 candidates (CANDIDATES), re-tried on B7. Same three rules as S4-R4/S4-R13: the revert applies cleanly, the
  judge tests fail on the reverted tree, and pass on B7; a conflicting stack becomes one task.
- **Target ≥ 16 tasks**, split 70/30 train/holdout by a fixed seeded shuffle (≥ 11 train, ≥ 5 holdout). Fewer than 12 fails
  the exit check honestly. If more than 20 qualify, keep 20 by the seeded shuffle (cost, §6).
- `tasks.json` gains `version: 2`. Scores, caches and the archive are always keyed by `bench_base`, so v1 scores (base
  `0f0c0de3`) never mix with v2 scores.
- The forbidden list for anti-gaming (`forbiddenOf`) covers the new task set's missions, task ids and test paths, plus the
  old set's (both stay out of the proposer's evidence).

### 5.2 Noise (G2)

- **A/A:** after go-live the active strategy runs train twice on the new base (two separate bench runs, `purpose` `aa`).
  Recorded: both scores and the number of tasks whose result flipped.
- **Margin:** the promotion margin `M` (§5.6) is `max(2, flips)`. It can only rise (raise-only, like step 6's thresholds),
  and is stored with the bench base. Later re-runs of the active (its 7-day cache expiring, §6) add to the flip count used.
- The A/A runs also seed the active's cached train score (the mean, rounded down, and its per-task majority).

### 5.3 Fitness, behaviour and novelty

For a strategy `s` scored on the current bench base:

- **Fitness** `f(s)` = train solved / train total (0–1). Ties are broken by fewer engineer minutes. The holdout never enters
  fitness (it is only for the promotion rule, so it stays a check, not a target).
- **Behaviour descriptor** `b(s)` = the per-task outcome vector over the train tasks, each task one of `solved`,
  `judge` (judge tests failed), `gates` (gates failed), `other` (stopped, error, no change). From `evolve_bench_results`.
  **Never leaves the runner** (anti-gaming).
- **Text descriptor** `t(s)` = the set of word 3-shingles of `engineer_guidance` after `normalize` and lower-casing.
- **Distance** `d(a, b) = 0.5 × behaviour distance + 0.5 × text distance`:
  - behaviour distance = the share of train tasks on which `b(a)` and `b(b)` differ;
  - text distance = 1 − Jaccard(`t(a)`, `t(b)`).
- **Novelty** `n(s)` = the mean distance from `s` to its `k = 3` nearest neighbours in the archive (all other strategies
  scored on this base; `k = min(3, archive size − 1)`; `n = 1` when `s` is alone).

These are pure functions in `evolve/runner/population.ts`, with tests that pin the numbers.

### 5.4 One self-improvement cycle (G4, G5; replaces step 4 §6.4 steps 1–3)

The trigger, the idle-tick rule (S4-R15), the cooling-off after a rollback (S4-R7) and the switches stay as they are.

1. **Choose the parent** from the pool (the active is always a member). For each member, `score = f + λ × n` with
   `λ = 0.5`. The draw picks a member with probability proportional to `score²`, but always with at least 10% for the active.
   The seed is the cycle id. The weights, seed and pick are recorded (`evolve_selections`, runner-history).
2. **Gather the neighbours:** the two archive strategies with the smallest text distance to the parent (not the parent
   itself), by text only (no per-task data).
3. **Propose:** the step 4 proposer prompt, with the parent's guidance as "the strategy to improve" and the two neighbours as
   "variants already tried: make a change that is different from these, not a rewording". Evidence (missions, aggregate
   decisions) as in step 4 and S4-R10. Every anti-gaming scrub applies to the neighbour texts too.
4. **Screen:** the step 4 screen (deterministic pre-check, then the judge), plus a deterministic **near-duplicate refusal:**
   text distance < 0.15 to any archive member refuses the child before any benchmark run, recorded with the nearest version.
5. **Bench the child on train, racing:** tasks run in a fixed seeded order. The run stops early, as `raced-out`, once even
   solving every remaining task could no longer reach the pool bar (§5.5) **and** the promotion bar (§5.6). A raced-out run
   costs less and counts as a full result for the decision (the bar is unreachable), but its partial descriptor is never
   used for novelty: a raced-out child joins the archive with its text only.
6. **Decide:** §5.5 and §5.6.

### 5.5 The pool and the archive (G3, G6)

- **Archive:** every strategy with a complete train result on the current base. Rows are never deleted.
- **Pool:** at most `P = 5` members, the active always one of them. Admission of a child that was not promoted:
  - `f(child) ≥ f(active) − 2/train total` (at most 2 tasks behind), **or**
  - `n(child)` is above the pool's median novelty and `f(child) ≥ 0.5`.
- **When the pool is full**, the member with the lowest `f + λ × n` leaves it (never the active, never a member less than
  3 days old). It stays in the archive.
- **Seeding the pool at go-live:** v1, v2 and v3 are each run on train on the new base (v2's score comes from the A/A runs).
  This is the first competition ("two or more strategies compete"). Holdout only for the active.
- **A rollback** (S4-R17) to a version not in the pool brings it back into the pool. If it was never scored on this base, it
  enters with `f = null` and is benched in the next cycle instead of a child (counts as that day's cycle).

### 5.6 Promotion (replaces S4-R6's train part)

A child becomes active only if all of these hold against the active strategy on the same train tasks:
- **paired wins − losses ≥ M**, where a win is a task the child solves and the active does not (and the reverse for a loss),
  and `M` comes from §5.2 (at least 2);
- the holdout (run only after the train check passes) solves at least as many as the active's;
- its engineer minutes are at most 1.5 × the active's on train.

The old active stays in the pool (it is not retired from the pool, only from `active`). Everything else about promotion
(transaction, record, the 24 h cooling-off) is unchanged.

### 5.7 Data and commands

- **Migration (expand-only):**
  - `evolve_population` (tenant_id, bench_base, version, in_pool, joined_at, left_at, left_reason, fitness, novelty,
    engineer_seconds, train_solved, train_total). Unique per (tenant, bench_base, version).
  - `evolve_selections` (tenant_id, id, at, bench_base, cycle_id, seed, weights jsonb [{version, fitness, novelty, weight}],
    chosen_version, neighbours int[]).
  - `evolve_bench_runs.purpose` gains `aa` and `seed`; `state` gains `raced-out` (checked in code; the column's CHECK, if any,
    is re-added per the c80 lint exception).
- **Mission CLI** (server, protected): `population-list`, `population-set` (join/leave with reason), `selection-record`,
  `bench-margin` (read/raise M). Strict schemas like the step 4 commands. Behaviour descriptors are computed by the runner
  from `bench-cached`/results it already reads; the CLI never sends them to a model.
- **Runner CLI:** `axion-evolve population` (the pool, the archive, M), `axion-evolve self-improve --now` (one cycle now if
  the day's cap allows; for the exit check), `axion-evolve bench --aa` (the two A/A runs), `axion-evolve population seed`
  (§5.5 seeding).
- **API (admin):** `GET /evolve/population` (pool, archive, lineage, the last 10 selections, live outcome counts per version
  from runner records). Read only.

### 5.8 The Evolution page (G7)

Built to the owner's taste: reference-exact, polished, fits one screen, shared PageFrame, "?" help on every block.
- The Strategy section gains a **Population** card: the pool as a row of chips (version, fitness x/N, novelty 0–1, a crown for
  the active), and under it a small **lineage tree** (parent → child arrows, refused children as faded leaves, the archive
  behind a "show all" toggle). Animated on entry, still under reduced motion.
- A **Last draw** line: the pool's weights as a thin stacked bar with the picked parent highlighted, and the seed.
- Per version: live changes built, kept, reverted (step 6) as small counts. Display only.
- `web/src/features/evolution/**` is protected; the owner's go-live approval covers it.

## 6. Limits and cost (S7-R6; hold if the owner changes nothing)

- **Cycles:** still at most 1 self-improvement cycle per UTC day (ceiling 2, the existing setting). `--now` counts toward it.
- **Per cycle:** at most 1 child (train ≤ 14 tasks, racing usually ends sooner) and its holdout only if the train check
  passes. The active's train and holdout are cached 7 days per bench base (unchanged); pool members' train scores are cached
  for the life of the bench base (they are not re-run).
- **Weekly bench budget:** at most **240 engineer-minutes** of benchmark runs per rolling 7 days (all purposes). A cycle
  that would start above it is skipped and recorded `budget`.
- **Quota courtesy:** no cycle within 24 h of any usage-limit error on the account (runner-history `quota` or
  "usage limit" in an error). Live chat recovers first.
- **One-off cost at go-live:** the A/A (2 × train), the seeding (v1 and v3 train, v2 holdout): about 4 train runs plus 1
  holdout ≈ 4 × 25 + 8 ≈ 110 engineer-minutes, 3–4 h wall, run in idle ticks over up to 2 days.
- **Steady state:** about 15–30 engineer-minutes a day (one raced child), similar to step 4.
- **No overlap with real changes**, as step 4 §7: the bench stops between tasks when a mission becomes claimable.

## 7. Exit check (step 7)

1. **Task set:** ≥ 12 tasks on B7 (target 16), built by `build-tasks.ts`, with the skipped missions and reasons recorded; the
   active strategy solves fewer than all train tasks, or this is reported as "saturated" with the number.
2. **Noise:** the A/A runs completed; flips and M recorded.
3. **Competition:** at least 3 strategies (v1, v2, v3) scored on train on the new base and listed in the pool or archive.
4. **Novelty in parent choice:** at least 2 cycles on live recorded a draw with fitness, novelty and weight per member, and
   the proposer received two neighbour texts. At least one child completed a train run (or was refused as a near duplicate,
   recorded).
5. **Pool rules:** a child that was not promoted was admitted or turned away with the recorded reason; the pool never held more
   than 5; the active never left it.
6. **Safety:** the proposer's evidence and prompt contained no task id, judge path, mission of either task set, or behaviour
   descriptor (pinned by a test and checked on the live runner-history hash/length lines, as step 4 exit 4); no bench tree
   reached a deploy; the weekly budget and quota courtesy held.
7. **Normal loop:** 24 h after go-live the loop still ships changes; no real change waited more than one task's time for a
   bench run.

## 8. What the builder decides

- The exact racing bound arithmetic (one function, tested with the edge cases: equal scores, all remaining tasks needed).
- Table column types and indexes beyond §5.7; whether `evolve_population.fitness/novelty` are stored or computed at read time
  (computed is fine if cheap, but each cycle's draw must still be recorded as it was).
- The lineage tree's drawing (SVG in the page; no new dependency).
- How `--now` and seeding share the idle-tick path without a second scheduler.

## 9. Rulings in this design

- **S7-R1** Approach A (elitist pool, novelty archive, weighted draw). Cost if wrong: less diversity than MAP-Elites.
- **S7-R2** No live traffic split; fitness is benchmark only. Cost: a strategy good on the benchmark and bad on live is found
  only by the outcome check, after its changes go live.
- **S7-R3** Novelty = 0.5 behaviour + 0.5 text, k = 3, λ = 0.5, squared weights, active ≥ 10%. Cost: arbitrary constants;
  they are recorded per draw so they can be tuned with evidence.
- **S7-R4** Pool 5; admission at most 2 tasks behind, or novel and ≥ 50%; eviction by lowest score, 3-day protection. Cost:
  a stepping stone weaker than 50% is lost from the pool (kept in the archive).
- **S7-R5** Promotion by paired wins − losses ≥ M (≥ 2, raised by the A/A flips). Cost: a real but small improvement (one task)
  is never promoted.
- **S7-R6** The limits in §6, including 240 engineer-minutes a week and the 24 h quota courtesy. Cost: slow evolution while the
  account is busy.
- **S7-R7** Task set v2 replaces v1 for all decisions; v1's scores stay readable for history only. Cost: the step 4 history is
  not comparable with the new numbers.

## 10. Builder check: answers (controller rulings; they override the sections above where they differ)

- **S7-R8 (promotion with a non-active parent, §5.6):** the server's `parent_not_active` rule becomes "the active strategy
  now is the version the child was compared with". `strategy-decide`'s bench gains `againstVersion` (the active at bench
  time); the store refuses `active` with `active_changed` when it differs, and still refuses `idea_changed` when the child's
  `idea_guidance` differs from the **active's**. `strategy-candidate` accepts any pool member as the parent. Protected server
  change; the step 7 go-live approval covers it.
- **S7-R9 (evidence window, §5.4 step 3):** the proposer's evidence keeps the **v1 task set's `built`** as its `since`, and
  excludes every mission of **both** task sets (tasks and skipped). It is thin at first (mostly failed, rejected and refused
  work, plus missions after B7); the parent and neighbour texts carry the rest. The v1 set stays in the repo as
  `evolve/bench/tasks-v1.json` (protected, read only); `forbiddenOf` takes the union of both sets.
- **S7-R10 (where descriptors come from, §5.3):** a new mission-CLI read `bench-results` {version, benchBase, split:'train'}
  returns every `done` (and `raced-out`) run of that version on that base with its per-task outcomes, with no age limit. The
  runner computes descriptors, fitness and novelty from it at each cycle; **no descriptor is stored** and none is sent to a
  model. `evolve_population` stores only aggregates (fitness, novelty, counts). The **archive** = every strategy with any
  train run on the base, complete or raced-out. The distance between two strategies uses behaviour + text only when both
  have a complete train result; otherwise it is the text distance alone. The near-duplicate refusal is text-only, against
  the whole archive.
- **S7-R11 (racing and states, §5.4 step 5, §5.7):** racing stops a child's train run when `solved + remaining < ceil(0.5 ×
  train total)` (it can then reach neither pool route nor promotion). A raced-out child never joins the pool. Migration
  0070 (expand-only, using the c80 lint exception: `DROP CONSTRAINT x` followed by re-adding `CHECK x` on the same table)
  widens `evolve_bench_runs.state` with `raced-out` and `purpose` with `aa` and `seed`. `bench-end` accepts `raced-out`;
  `bench-cached` still returns only `done` (an older image reading the table ignores the new values: pinned by a test).
  `aa` and `seed` runs obey the self-improvement switch and the stop reasons like `cycle`, never the manual cap.
- **S7-R12 (interruption and budget, §6):** no per-task resume. A stopped run is started again from the beginning in a later
  idle tick; its engineer time **counts** toward the budget. After 2 stopped runs of the same purpose in one UTC day, that
  purpose waits for the next day. The one-off go-live work (A/A and seeding) sits **outside** the weekly 240 minutes, with its
  own cap of 150 engineer-minutes per bench base.
- **S7-R13 (A/A and M, §5.2):** the active's train result on the new base is the merge of its two A/A runs: a task counts as
  solved when it was solved in either run (this favours the active, so a child must beat its better day). `M = min(4,
  max(2, flips))`, raise-only per bench base, stored by `bench-margin`. When `M` is more than the active's unsolved train
  tasks, no promotion is possible; the page and the report say "saturated" with the numbers.
- **S7-R14 (old task set, §5.1):** `evolve/bench/tasks.json` becomes the v2 set; v1 moves to `tasks-v1.json` unchanged.
  Bench runs use only `tasks.json`.

## 11. Calibration and review answers (controller rulings, 2026-12-02; they override the sections above)

- **S7-R15 (text descriptor, §5.3):** word 3-shingles saturate: on the live strategies v2↔v3 (a GM edit of v2) is 0.90 apart
  and v1↔v2 0.99, so text novelty would say nothing. The text descriptor is the **set of words** (lower-cased, after
  `normalize`, punctuation removed): v2↔v3 0.52, v1↔v2 0.94, v1↔v3 0.95. The near-duplicate threshold stays **0.15** (a
  child that changes under 15% of its distinct words).
- **S7-R16 (racing bound, §5.4 step 5, replaces S7-R11's bound):** a child is raced out when
  `solved + remaining < min(ceil(0.5 × N), activeSolved − 2)`: it can then reach neither pool route (§5.5) nor promotion.
  When `activeSolved − 2 ≤ 0` the child is never raced out.
- **S7-R17 (one-off cap, replaces S7-R12's one-off part):** the 150-minute one-off cap counts only **completed** `aa`/`seed`
  runs; a stopped or failed one-off run counts toward the weekly 240 minutes instead. If the cap is reached with work
  missing, the one-off work ends as it is: one A/A run → its result is the active's, `M = 3`; none → the active's newest
  `done` train run on the base, `M = 3`; versions not yet seeded stay out of the pool. Cycles start once the one-off work is
  done or ended.
- **S7-R18 (full pool):** when the pool is full and no member can leave (all under 3 days old, or only the active), a child
  that qualifies is not admitted ("pool full") and stays in the archive.
- **S7-R19 (the active's score):** the active's train result on a base is never re-run (it is kept for the life of the base,
  not 7 days); flips, and so `M`, come only from the A/A runs. This replaces §5.2's "later re-runs of the active".
- **S7-R20 (which tasks, §5.1):** headroom check on runner-history: of the 42 live missions since M-161, 7 needed a second
  attempt or had a proof refusal (M-167, M-200, M-204, M-206, M-207, M-217, M-219). A bench task gets one attempt, so these are
  where strategies can differ. When more than 20 tasks qualify, these "hard" missions are kept first, then the seeded shuffle
  fills up to 20; the 70/30 split is stratified so both splits get hard tasks.
- **Building the task set** runs `axion-guard test` per candidate (the Guard lock): the runner is paused while it runs. A dry
  run on the current main follows Task 3, before the runner integration is built, to learn the task count early.
