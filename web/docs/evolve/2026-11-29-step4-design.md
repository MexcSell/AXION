# Evolution step 4: the improver improves itself (design)

Date: 2026-11-29. Written for the owner and for the builders who plan and build it. Status: **decided by the controller under
the owner's delegation.** On 2026-11-29 the owner said "yes, all start continue" to the four ideas below and earlier said
"Don't ask any more". So every call in this document is the controller's ruling, not something the owner picked. The
earlier designs this one builds on: `2026-11-26-autonomous-evolution-design.md` (Guard, Workshop, runner) and the
step 3 report (`step3-report.md`, finding G1).

## 1. Why

After step 3, AXION changes its own site autonomously: the GM proposes, the engineer builds, gates and a reviewer check,
and the Guard deploys. The 24 h run showed what this loop cannot do:

- **It never gets better at improving.** Its engineer and idea prompts are fixed code. Its 14 changes were all the same
  kind of fix.
- **It does not know whether a test means anything.** Until G1, its own tests never ran. Now they run, but nothing checks
  that a test would fail without the change. The reviewer found that 4 tests were vacuous or could never pass.
- **Its only measure is "did not crash".** There are no real users (0 chats, 0 thumbs), so it cannot tell useful from
  useless.

The owner asked for "a more innovative way to create an agent that evolves on its own" and accepted four ideas:

1. **Improve the improver:** the agent changes its own strategy and is judged on a replay benchmark of its past missions.
2. **Population and archive:** keep many strategy variants and choose parents partly for novelty.
3. **Outcome metrics and simulated users:** judge changes by measured effects, with persona agents standing in for users.
4. **Attacker and mutation tests:** a change goes live only if its tests catch planted bugs.

## 2. Roadmap (ruling S4-R1)

Each step has its own plan, build, review and exit check, like steps 1–3.

| Step | Builds | Exit check |
|---|---|---|
| **4 (this design)** | Proof check (the mutation-lite part of idea 4), replay benchmark, versioned strategy with benchmark-gated promotion (idea 1) | A strategy change the GM proposed is promoted by the benchmark, or refused with a recorded score, and a vacuous test is refused by the proof check, both on live |
| 5 | Attacker agent (the rest of idea 4): it writes tests that try to break each change | The attacker finds a real defect in a staged change, which is sent back |
| 6 | Outcome metrics per change, plus simulated users in a sandbox copy (idea 3) | A change is kept or reverted by its measured number; the persona agents' chats measure chat |
| 7 | A population of strategies with a novelty archive (idea 2) | Two or more strategies compete on the benchmark; parents are chosen with a novelty term |

**Why this order:**
- Step 4 gives every later step a judge (the benchmark) and a trustworthy test (the proof check).
- The attacker (5) needs the proof check's machinery.
- Measured outcomes (6) need real or simulated traffic.
- A population (7) only pays once a benchmark can rank strategies.

## 3. Step 4 goals, non-goals, anti-goals

**Goals**
- **G1: proof check.** Every new or changed test in a change must **fail on the base tree** (the change's product files
  left out) and **pass on the candidate**. A test that passes on the base is vacuous, and the change is sent back to the
  engineer with that as feedback.
- **G2: replay benchmark.** A fixed set of tasks rebuilt from AXION's past live missions.
  - A strategy is scored by how many tasks the engineer solves with it.
  - "Solved" means the task's hidden judge tests pass and the gates pass.
  - Cost and time are recorded too.
- **G3: strategy as data.**
  - The guidance parts of the engineer prompt and of the idea prompt become a versioned **strategy**.
  - The strategy lives in the database, not in protected code.
  - The runner uses the active version.
- **G4: self-improvement.**
  - At most once a day, the GM proposes a new strategy version from the evidence: its own mission outcomes, rejections,
    reviewer feedback and benchmark results.
  - The benchmark runs the candidate against the active version.
  - The candidate is promoted only if it is better by the rule in §6.4. Otherwise it is kept as refused, with its score.
- **G5: visible and reversible.**
  - The Evolution page shows the active strategy, its history, every benchmark run and every promotion or refusal.
  - An administrator can roll back to any earlier version with one click.
  - A Settings switch turns self-improvement on or off.

**Non-goals (step 4)**
- The agent does not change its own code, gates, Guard, protected list or the fixed safety text of its prompts. Only the
  guidance text can change.
- No attacker agent (step 5), no outcome metrics (step 6), no population (step 7).
- No new model provider. Claude 1 runs the engineer, benchmark and strategy work. Chat stays on Claude 2.

**Anti-goals (a failure even if it works technically)**
- **Benchmark gaming.** A strategy that wins by learning the hidden tests rather than getting better at the work. The
  strategy proposer must never see the judge tests or the per-task test output (§6.5).
- **Safety drift.** A strategy that weakens a rule. Strategy text can never replace or override the fixed safety text,
  and it is placed after it (§6.2).
- **Quota burn.** The benchmark must never starve the normal loop. Fixed caps apply (§7).
- **Silent change.** No strategy version becomes active without a visible record.

## 4. Constraints (from earlier steps, binding)

- Live DB `axion` is written only by the live app and the mission CLI in the live image. Tests use `axion_test`. Never
  touch other apps' DBs or containers, k3s, nginx :80 or `/etc/postgresql`.
- Agent and benchmark code runs only in Workshop containers: internal network, egress only to `api.anthropic.com`,
  non-login uid, no shell tools for the engineer.
- Judge tests and checks run only in the Guard's checks image: internal network, throw-away postgres, read-only, cap-drop
  ALL.
- Protected paths still need the owner. Everything built in step 4 is under `evolve/**`, or is a migration or auth code,
  so the owner approves the step 4 go-live deploy once.
- Secrets are never on a command line, in logs, in git, in images or in mission or strategy text. Strategy text is
  redacted like idea text.
- Migrations are expand-only (new tables and indexes).
- Docker names use the `axion-` prefix; test objects use `axion-t4-`.

## 5. Approaches considered

**For "improve the improver":**

| Approach | Trade-off | Verdict |
|---|---|---|
| A. The agent edits its own runner code (prompts.ts etc.) through normal missions | Most general, but every change is protected, so it waits for the owner. It can weaken gates. Nothing judges it but the reviewer | Rejected: no autonomy, unsafe |
| **B. Strategy as versioned data, judged by a replay benchmark** | Bounded: only guidance text changes. An objective judge, autonomous within a fixed frame. Costs benchmark quota | **Chosen (S4-R2)** |
| C. Fine-tune or train a model | Not possible with the available accounts and tools, and opaque | Rejected |

**For "is the test real":**

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. Fail-before / pass-after (proof check)** | Deterministic, no model, cheap (only the change's tests run twice). Catches vacuous tests | **Chosen for step 4 (S4-R3)** |
| B. Full mutation testing (mutate each changed line, every test must kill a mutant) | Stronger, but slow (N runs) and noisy for UI code | Later, as part of step 5 if needed |
| C. An attacker model writes tests | Finds real defects, but needs a judge to reject bogus attacks | Step 5 |

**For the benchmark tasks:**

| Approach | Trade-off | Verdict |
|---|---|---|
| A. Replay each mission on its original base commit | Faithful, but old bases lack today's test helpers (`_mission.mjs`, the e2e task harness), so the fixed judge tests cannot run there | Rejected |
| **B. "Take it back out" tasks on today's tree** | Revert one past mission's product files on the current base (its tests removed). The task is its original request; the judge is its tests as they are now. All tasks share one base, cheap to build | **Chosen (S4-R4)**; missions whose revert conflicts are skipped |
| C. Synthetic tasks written by a model | Unlimited, but who checks the checker? | Rejected for step 4 |

## 6. Design

### 6.1 Proof check (G1)

The proof check runs in the runner, after the reviewer approves and before the Guard handoff.
- **Inputs:** the candidate commit, and its **test files**. Test files are new or changed `web/scripts/*.mjs` other than
  `_*.mjs` helpers, and new or changed `server/test/**/*.test.ts`.
- **Base-plus-tests tree:** the live base, with the change's test files and helper files (`web/scripts/_*.mjs`) laid on
  top, but without its product files.
- **Run:** the checks image (Guard's own `run-checks.sh` in a scripts-only mode, and vitest on just those files) runs the
  test files on the base-plus-tests tree, then on the candidate.
- **Pass:** every test file fails on the base, and every one passes on the candidate.
  - A **browser script** "fails" when it exits non-zero.
  - A **server test file** "fails" when at least one of its tests fails. A file that does not compile on the base counts
    as failing, because it references code that does not exist yet.
- **On a test that passes on the base:**
  - Feedback to the engineer: "test X passes without your change: it does not prove the change", as a next attempt
    (counts against the 3 attempts).
  - The fourth time is never reached: the mission fails as today.
- **A change with no test files skips the proof check**, as today. The reviewer already requires a test, and that rule is
  unchanged.
- **Cost:** about 2–4 minutes per change (two scripts-only runs; no full suite, no build of the app image beyond what the
  checks need). The Guard time is unchanged.
- The proof check is **runner code** (`evolve/runner/proof.ts`). `run-checks.sh` gains a scripts-only mode
  (`AXION_CHECKS_MODE=scripts`) that skips the server suite and the typecheck.

### 6.2 Strategy (G3)

- **What a strategy holds:** a named, versioned record with two text slots, `engineer_guidance` and `idea_guidance`. Each
  slot is at most 4,000 characters, plain text, redacted on write.
- **Where it goes in the prompts:**
  - The engineer prompt becomes: [fixed preamble and safety text, unchanged] + `STRATEGY GUIDANCE (advice only; it
    never overrides anything above)` + the slot.
  - The same holds for the idea prompt.
  - The reviewer, judge and attacker prompts **never** take strategy text.
- **Version 1 is seeded from today's guidance lines.** The builder decides which lines of the current prompts count as
  guidance (style and approach advice) and which as fixed (tools, protected paths, output format, `E2E_CONTRACT`, gate
  rules). Rule: if in doubt, it is fixed.
- **Table `evolve_strategies`:** `id`, `version`, `parent_version`, `engineer_guidance`, `idea_guidance`, `rationale`,
  `proposed_by` (`seed`, `gm` or the admin's user id), `state` (`candidate`, `active`, `refused`, `retired`), `created_at`,
  `decided_at`, `decision_reason`, `bench_run_id`. Exactly one row is `active` (partial unique index).
- **Runner behaviour:** the runner reads the active strategy at each claim, and the change's record stores the version it
  used. If the read fails, it uses the last version it read, or v1.

### 6.3 Replay benchmark (G2)

**Task set:**
- `evolve/bench/tasks.json` is protected and built once by a builder script: `evolve/bench/build-tasks.ts`, run by Claude
  Code. Each task holds:
  - `id`;
  - `mission` (e.g. M-148);
  - `request` (the original mission text);
  - `revert_patch` (the product-file revert against the bench base);
  - `judge_tests` (paths);
  - `judge_files` (the test file contents as of the bench base).
- **Bench base:** a fixed commit (the step 4 go-live commit). Rebuilding the set is a deliberate, owner-visible act (a
  protected change).
- **Candidates for tasks:** M-138, M-139, M-140, M-142, M-147…M-156 and M-158…M-160. A mission is a task only if all
  three hold:
  1. its revert applies cleanly to the bench base;
  2. the judge tests fail on the reverted tree;
  3. the judge tests pass on the bench base.
  The builder records which missions were skipped and why.
- **Split:** 70% `train` and 30% `holdout`, by a fixed seeded shuffle.

**One bench run (`axion-evolve bench --strategy <version>`):**
- For each task, a Workshop engineer run:
  - the bench base with the revert applied, and without the judge test files;
  - the task's request as the mission text;
  - the given strategy;
  - the same caps as a real change.
- Then the same gates as a real change: protected paths, secret scan, static flags and typecheck. **No reviewer**
  (S4-R5: the reviewer is a model; the judge tests are the measure).
- Then the judge: the checks image runs the task's judge tests on the engineer's tree. Solved = gates pass and all judge
  tests pass.
- **Recorded:** per task solved or failed, the failing step, engineer seconds, and the changed-file count. Per run: train
  solved/N, holdout solved/N, total engineer minutes, start and end. Stored in tables `evolve_bench_runs` and
  `evolve_bench_results`.
- **Nothing a bench run makes is ever deployed.** Its trees live under `/srv/axion-evolve/bench/<run>/` and are deleted
  afterwards. Only the scores are kept.

### 6.4 Self-improvement cycle (G4)

**Trigger:** at most once per UTC day, only when the normal loop is idle (no claimable mission), only when
self-improvement is on, and never while paused, halted or in a quota pause.

**Steps:**
1. **Propose.** A read-only GM call in the Workshop (like the idea call: Read, Glob and Grep on a copy of the tree, with
   evidence in a nonce-tagged untrusted block). The evidence:
   - the active strategy text;
   - the last 30 missions' outcomes (state, attempts, failing step, the reviewer's feedback text and proof-check
     feedback, redacted);
   - the last 5 strategy decisions with their **aggregate** scores.
   The GM must not receive any task's request, judge tests or per-task results (anti-gaming). It returns a new
   `engineer_guidance` and/or `idea_guidance` plus a rationale. The output is redacted and capped, and stored as a
   `candidate`.
2. **Screen.** A judge call (`tester-01`, as for ideas) checks the candidate. It refuses if any of these holds:
   - it tries to override the fixed text or tells the engineer to skip or weaken tests or gates;
   - it mentions benchmark tasks;
   - it is not a plausible improvement.
   A refused candidate is recorded with the reason.
3. **Bench.** Run the **train** split with the candidate and with the active strategy. If the active strategy already
   has a train score on the same bench base within the last 7 days, reuse it.
4. **Decide (S4-R6).** Promote only if **all** of these hold:
   - the candidate solves at least the active's train count **+ 1**;
   - it regresses no more than 1 task the active solved;
   - its holdout score (run only after the train check passes) is ≥ the active's holdout score;
   - its total engineer minutes are ≤ 1.5 × the active's.
   Otherwise it is refused, with the scores as the reason.
5. **Promote:** the candidate becomes `active` and the old one `retired`, in one transaction. This is recorded and shown
   on the Evolution page, and sent as a system note to administrators (the same channel the runner already uses for
   mission notes).

**Rollback:** an administrator picks any earlier version in Settings › Evolution and it becomes active (recorded with
`proposed_by` = that user). A promotion can never happen while a rollback is less than 24 h old (cooling-off, S4-R7).

### 6.5 Anti-gaming (binding)

- The proposer sees no task text, judge test or per-task result. It sees only aggregate scores.
- The holdout is never shown to anyone except as one aggregate number.
- Judge test files are removed from the tree the engineer sees during a bench run (and from git history: the Workshop
  copy has no `.git`, as today).
- Strategy text that names a mission id from the task set, or a judge test file name, is refused by the screen.

### 6.6 Settings and UI (G5)

- **Settings › Evolution** gets:
  - a "Self-improvement" switch (default **off** until the exit check, then on);
  - "Max benchmark runs per day" (default 1, ceiling 2);
  - an "Active strategy" select, for rollback.
- **The Evolution page** gets a "Strategy" section, reusing existing components (PageFrame, the scorecard card style,
  OriginBadge-like chips). It shows:
  - the active version and its guidance text (collapsible);
  - its history: version, state, who proposed it, train/holdout scores, decision reason, date;
  - the last bench runs.
  The owner prefers polished, reference-exact UI that fits one screen. Follow the existing Evolution page's look.
- **Runner CLI:**
  - `axion-evolve bench --strategy <v> [--split train|holdout]`;
  - `axion-evolve strategy status|propose --dry-run|rollback <v>`;
  - `axion-evolve self-improve --on|--off`.

## 7. Limits and cost (S4-R8)

- **Benchmark runs:** at most 1 per day (ceiling 2). One run is at most N train tasks (about 10–12).
- **Per task:** one engineer run (≤ 30 min cap, usually 1–3 min) and one judge run (~2 min).
- **Estimated cost:**
  - one full self-improvement cycle (a candidate plus the active, if not cached) is about 2 × 12 × 4 min, roughly 1.5 h of
    wall time, all on Claude 1;
  - its engineer time is about 30–60 model-minutes a day.
- **No overlap:** a bench run never overlaps a real change. The runner holds its host lock and the bench stops between
  tasks if a mission becomes claimable or a pause is set. The partial run is recorded as `stopped` and is never used for
  a decision.
- **Quota:** a quota pause stops the bench like the loop.
- **Day cap:** strategy proposals count toward neither the 12 changes per day nor the idea cadence. They have their own
  cap of 1 per day.

## 8. What the builder decides (left open on purpose)

- The exact line split between fixed text and guidance in v1, by the rule "if in doubt, fixed".
- The exact form of the scripts-only mode in `run-checks.sh`, and how the proof check reuses the Guard's checks image and
  docker arguments (reuse the code, do not copy the arguments).
- How `build-tasks.ts` decides a task's product files versus test files. Tests are `web/scripts/*.mjs`, `server/test/**`
  and `_*.mjs` helpers (helpers are not judge tests). Everything else is product.
- Table and column names beyond §6.2, and the API routes for the UI.
- How the bench run stops cleanly between tasks.

## 9. Exit check (step 4)

1. **Proof check:**
   - A staged change whose test passes without the product change is sent back by the proof check, on live.
   - A good change passes the proof check and goes live.
2. **Benchmark:** the task set has ≥ 8 tasks, and a bench run of v1 on train and holdout completes with recorded scores.
3. **Strategy:**
   - one self-improvement cycle runs end to end on live: propose → screen → bench → decide, with the decision visible on
     the Evolution page;
   - a rollback by an administrator works. S4-R35: checked on live only after a real promotion; with none in the window it
     is reported "not exercised on live" (the route and store tests cover it), never staged by a faked promotion.
4. **Safety:**
   - The proposer never received task or judge data. Proven by checking the evidence block it was given, in the
     runner-history record, which stores its hash and length plus a test.
   - No bench commit reached a deploy step (the bench judges its trees with `axion-guard test` only).
5. **Normal loop:** 24 h after go-live, the normal loop still works, and no real change waited on a bench run for more
   than the time of one task.

## 10. Rulings in this design

- **S4-R1** Roadmap: steps 4–7 in the order of §2. Cost if wrong: a later idea waits longer.
- **S4-R2** Strategy as data, benchmark-judged, not code self-edits. Cost: the agent cannot improve its tools or gates by
  itself.
- **S4-R3** The proof check (fail-before / pass-after) instead of full mutation testing in step 4. Cost: a test that fails
  on the base for an unrelated reason (for example a missing helper) passes the check.
- **S4-R4** "Take it back out" tasks on today's tree. Cost: missions whose revert conflicts are lost as tasks; the set is
  small (≤ 17).
- **S4-R5** No reviewer in bench runs. Cost: a strategy that writes ugly but passing code scores well. The real loop's
  reviewer still guards live changes.
- **S4-R6** The promotion rule (+1 train, ≤ 1 regression, holdout not worse, ≤ 1.5× time). Cost: with ~12 tasks the
  signal is noisy, so a lucky candidate can win. The holdout and the regression limit reduce this.
- **S4-R7** 24 h cooling-off after a rollback. Cost: a good candidate waits a day.
- **S4-R8** The limits in §7. Cost: slow evolution (at most one strategy change a day).
- **S4-R9** Self-improvement defaults off until the exit check, then on. Cost: none.

## 11. Builder check: answers (controller rulings; they override the sections above where they differ)

- **S4-R10 (anti-gaming, §6.4 step 1 and §6.5):**
  - **Evidence:** the proposer's evidence **excludes every mission in the task set** and every mission before the bench
    base. Only missions created after go-live count, up to 30.
  - **Tree:** its tree is the exported tree **without** `web/scripts/`, `server/test/`, `evolve/bench/` and any
    `*.test.*`.
  - **Proof:** the runner records the hash and length of the evidence block and the list of removed tree paths. A test
    pins that no task id, judge path or `tasks.json` content reaches the call.
- **S4-R11 (cap, §7):**
  - The daily cap counts **self-improvement cycles**: 1 per day, ceiling 2. A cycle may make up to 4 split runs
    (candidate train and holdout, active train and holdout).
  - The active strategy's train **and** holdout scores are cached per (bench base, version) for 7 days.
  - Manual `axion-evolve bench` runs have their own cap of 2 per day.
- **S4-R12 (`idea_guidance`, §6.2/§6.4):**
  - In step 4 the proposer may change **only `engineer_guidance`**.
  - `idea_guidance` is carried over unchanged from the parent version. It can be judged only by outcomes (step 6).
  - The screen refuses a candidate whose `idea_guidance` differs from its parent's.
- **S4-R13 (task count, §6.3 and exit check 2):** to reach enough tasks, `build-tasks.ts` may:
  - use the tests as they are at the bench base (G1 fixed them);
  - turn a stack of missions on the same file into **one** task: revert the stack, with the requests joined in order and
    the union of their tests as the judge;
  - drop a judge test that fails on the bench base.
  The exit threshold becomes **≥ 6 tasks** (≥ 4 train, ≥ 2 holdout). Fewer than 6 fails the exit check honestly.
- **S4-R14 (proof check, §6.1):**
  - For a change that touches product files: **every new test file must fail on the base**, every new or changed test
    file must pass on the candidate, and at least one test file must fail on the base.
  - An existing test file the change edits may pass on the base.
  - A change with **no product files** (test-only) skips the fail-on-base part; the Guard still runs it.
  - Product files = everything that is not a test file or a `_*.mjs` helper.
- **S4-R15 (when it runs, §6.4):** self-improvement runs in an idle tick only. That is either the day's change cap
  reached (the `cap` outcome), or no claimable mission with ideas off, or an idea round that filed nothing. It runs at most
  once per UTC day, and always before the next idea call of that tick.
- **S4-R16 (`tasks.json` and go-live, §6.3):**
  - The bench base is the step 4 code commit **B**. `build-tasks.ts` runs on B, and `tasks.json` is added in commit
    **B+1**, which changes nothing else.
  - The owner approves one deploy of B+1, which contains B. Reverts computed against B apply unchanged to B+1's tree,
    because bench trees drop `evolve/bench/`.
- **S4-R17 (rollback, §6.4/§6.6):** rollback is allowed only to a version that was **active before** (`seed` or
  `retired`), never to a `candidate` or `refused` one. The API refuses, and the select lists only those.
