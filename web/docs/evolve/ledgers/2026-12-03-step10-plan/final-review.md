# Final review: evolution step 10, fd113e5d..582128e2 (branch evolve-step10)

Reviewer: final whole-branch review (read-only). Date: 2026-12-03.

What I ran (working tree unchanged before and after, `git status --porcelain` empty):
- the whole runner suite: `node --test --experimental-strip-types *.test.ts`: 740/740 pass, 5.7 s wall;
- calibrate.test.ts alone: 17/17, 1.97 s (the two 100 000-draw tables take 0.63 s and 1.03 s);
- `node evolve/runner/calibrate.ts`: both go-1/2 tables match the design's S10-R2b rows to one decimal;
- a scratch script that set `SEQUENTIAL.go = 1` in its own process, to check the design's go-1 comparison row and cost claims.

Not run: web `npx tsc --noEmit -p .` (it can write a tsbuildinfo, and this review must not touch the tree), the server DB tests, and anything live.

## Strengths

- **The run-1 bar has one source.** `SEQUENTIAL.go = 1/2` is compared in sixths (3 sixths, exact). Its three readers are the cycle (`sequentialDecision`), the re-judge queue (`rejudgeQueue`) and the simulation, and all three read the constant. The run-1 texts, the CLI judge line and the help follow it. Nothing in web, server or shared parses the old texts or encodes the old bar. The racing rule (`racedOut`) is an admission bar, separate from `go`, and is unaffected.
- **The calibration is faithful and pinned.**
  - The 'rejudged' active uses the runner's own `repeatSubset` on the active's first run, and its mean per task is its share over the runs that included it.
  - The 'aa' draw order is unchanged, so the old table reproduces.
  - Both tables are pinned to one decimal and to the bounds.
  - The module's output matches the design's go-1/2 rows to one decimal.
  - The runtime is negligible (under 2 s for both tables).
- **Re-judge cap and reserve.** `rejudgeBudget` still runs in `judge(v)` before every member that has not started (rejudge.ts ~296). The queue sorts by highest d1 first, so the newly admitted d1 = 0.5 members go last and cannot crowd out stronger ones under the 60-minute cap. Admitting exactly 0.5 is right: the re-judge must apply the cycle's own run-1 rule (S8-R11, S10-R3).
- **S10-R1 is a narrow, conservative branch.**
  - It runs only when the trim fails and `force` is false.
  - It needs exactly P members besides the child and no stuck member of 3 days or more.
  - The active is filtered out, and ranking and ties reuse `evictee`.
  - The in-memory `pop` is updated as `trimPool` does. `rewriteStored` skips a member whose in-memory `inPool` is false, and in a cycle it runs before `afterScreen` anyway.
  - The next tick's `loadPopulation`, `activeJoinsPool` (which works on stored rows, with its own cap loop) and the re-judge (`!m.inPool`) all read fresh rows.
  - The server's `setPopulationMember` refuses only removing the active (`active_stays`), so the leave write succeeds on live.
  - The pool cannot ping-pong. Only new versions are admitted, a replaced member cannot return (except as a rollback target, on the forced path), and each swap needs a gap of one task in score.
- **S10-R7 is scoped as ruled.** It covers cycle and repeat only, and only `stopped` lines (an `error` is never skipped). Old lines that name an id still match. The week's minutes are untouched. A stopped cycle still takes a day slot (`refusedByTheAccount` exempts only the usage-limit case). The tick will not start a cycle while a mission is claimable (selfimprove.ts:710), so each skipped stop corresponds to a real mission arriving: there is no runaway.
- **Tests check real behaviour.** They cover boundary cases at exactly 1/N, a fixture with a lead of exactly 0.5 driven through a real repeat run on the right subset, writes and history order pinned, and anti-gaming assertions on the population lines and the stop reason.

## Issues

### Critical (Must Fix)

None.

### Important (Should Fix)

**I1. The quota-pause reason names the bench task id, and it reaches a page and the CLI.** This is the same family as S10-R8 and M2-1. Fix it in the same wave, before go-live.

- **Where:** evolve/runner/bench.ts:484, `fx.writeQuotaPause(eng.quota.until, \`Claude 1's usage limit was reached (the engineer, bench ${t.id})\`)`.
- **Path to the page:**
  - `quotaReason` (loop.ts:603) embeds `q.reason.slice(0, 120)`.
  - The tick returns `{ kind: 'paused', reason: q }` (loop.ts:1646) on every tick while the pause lasts (up to hours).
  - `syncIfChanged` (loop.ts:1627) sends it as `runner.paused` through `clean()` (scorecard.ts:42/159). `clean()` only redacts secrets and cuts the text to 200 characters (PAUSE_MAX, scorecard.ts:24). The id fits inside that cut (about 75 + 62 characters).
  - The Evolution Settings page shows it (web/src/features/evolution/EvolutionSettings.tsx:132, `runner.paused`).
- **Path to the CLI:** `axion-evolve status` prints it ("quota pause: until … (reason)", cli.ts:307).
- **History lines (not traced to an actual write):** any `stopReason` text written during the pause would carry it. That includes bench "stopped before task i of n: …", the cycle gate's "stopped before …" (selfimprove.ts:840 through `ownerStop`), and ideas.ts:341. In practice the bench that writes the pause stops at once, and nothing starts during a pause. The verified paths are the page and `status`.
- **Why it matters:** this breaks the plan's Global Constraint: no task id in any reason, line, page or CLI output. The controller already ruled M2-1 load-bearing for this reason. The bug predates this branch (since step 4, 8a4ddc8d), but the branch's stated aim (S10-R8) is to close exactly this leak.
- **Fix:** `(the engineer, a bench task)`, or `(the engineer, bench run ${c.run})`. The run id is not a task id. Add one assertion to the existing quota test that the written pause reason contains no fixture task id.

### Minor (Nice to Have)

**M1.** popcycle.ts:271: the "pool full" reason still reads "none may leave (the active, or under 3 days in the pool)". After S10-R1, a full pool also refuses when the child does not beat the weakest young member by a task. This reason goes into the cycle's end line (the owner reads it, and it feeds evidence). Fix: when every non-active member is young, append "; the child does not beat the weakest by one task (S10-R1)".

**M2.** S10-R1's wording versus its arithmetic (a spec-level point, not a code defect):
- At N = 14, one task is 0.071 in score, and λ = 0.5, so a novelty gap of about 0.14 alone meets the margin. A child with equal or even lower fitness can replace a member.
- The arithmetic implies this. The test pins only the reverse case: a member's novelty edge protects it ("a member's novelty edge of 0.5 outweighs a task").
- Yet the reason line, the design summary and the help sentence say "by at least one task", and the help sentence (web/src/help/pages/evolve-loop.ts) omits "when no member is 3 days old".
- The novelty of a one-run child is computed from a noisy per-task descriptor, which touches the anti-goal "one lucky run replacing a member it does not clearly beat".
- The code matches the spec's letter (score = f + λn, "the score eviction already ranks by"). Either have the controller rule that it is intended and fix the wording ("by at least one task's worth of fitness + 0.5 × novelty"), or require the fitness part alone to clear 1/N.
- Watch it on live: count turnover lines where the child's fitness ≤ the member's.

**M3.** Design doc numbers (web/docs/evolve/2026-12-03-step10-design.md S10-R2 and S10-R2b). The module run at go 1 gives:
- 3-run row: 0.8 / **9.1** / **37.5** / **73.4** / 27.0 / **51.4** / 36.4, against the design's scratch row 0.8 / 9.2 / 37.6 / 73.6 / 27.0 / 51.1 / 36.4;
- S10-R2's "9.8% instead of 9.2%" is 9.1% from the module;
- "a budgeted week pays at most about 1.6 train minutes per cycle": the per-child cost on the A/A shape is up to +2.2 (solves 1 nobody solved: 32.29 → 34.49; 1 better: +2.0), and up to +1.5 on the 3-run shape.

The bounds still hold, so the ruling stands. Update the numbers so the committed doc comes from the module (exit check 1's spirit).

**M4.** oneoff.ts:91: `e.reason.includes(MISSION_CLAIMABLE)` is unanchored. I checked every free-text source that can reach a bench stop reason: the PAUSED file, the Settings pause reason, the run-halt reason, the quota text, and the CLI error texts in "the claimable check failed (…)". None is agent-controlled, so nobody can spoof the skip in practice. Truncation (300 characters, phrase within the first ~40) and redaction cannot hide the phrase. If you want the match tighter, use `/^stopped (before|in) [^:]+: a mission is claimable/`, which still matches old lines.

**M5.** The run-2/3 texts are literals (population.ts:408-411 and 414-415, cli.ts:383 `+4/3`), and `known` in calibrate.ts:118 is rebuilt on every draw. These are T1's deferred minors and are correct today.

**M6.** Test gaps M2-2 (refused leave write), M2-3 (a strictly-between margin in the cycle path) and M2-5 (`kids.length === poolMax`). M2-2 is the one worth adding: the branch mutates pool state only on success, and a one-case test pins that.

### Ledger triage (what must be fixed before go-live)

| item | verdict |
|---|---|
| M2-1 (`stopped in ${t.id}: …`, `${t.id}: ${a.text}` in the end line and the returned error text, bench.ts:428-429) | **before go-live** (already decided) |
| I1 (quota-pause reason with `bench ${t.id}`, bench.ts:484) | **before go-live**, same wave, same reason |
| M2-2 refused-write test | in the same wave if open (cheap); not blocking |
| M1 "pool full" wording, M2 S10-R1 wording/ruling, M3 design numbers | soon; not blocking (M2 needs a controller ruling) |
| T1 minors (run-2/3 literals, hoist `known`, no literal 7⅓ test) | later (`sequentialStep(1, 2/3)` and `(1, -1/3)` cover the 7⅓ arithmetic) |
| M2-3, M2-4 (score formula duplicated), M2-5 | later |
| T2 concern 1 (the re-judge still counts a claimable stop) | accepted as ruled (once per base, rare) |
| T2 concern 2 (S10-R1 only at exactly P and with no old member left) | accepted (conservative, keeps P) |
| M4 unanchored match | later / optional |

## Declined to judge

- Exit checks 3, 4, 5 (live part) and 6: these are live observations (golive, a run-1 reason on live, a turnover or repeat run in the watched hours, M-248, the loop shipping). Not observable in a read-only review.
- Journal-only `fx.log` lines that name a task id (bench.ts: "removing the tree of <id>", "bench <id>: secret gate hit", "the engineer wrote N file(s)…", "deleting <ref>"): the journal is not in the anti-gaming list (reason, line, page, CLI output, doc), and they predate this branch.
- Per-task bench history lines (`task: <id>`, reason = the failed step) in runner-history: by design since step 4, host-only. `status` prints `reason` and `mission`, never `task`.
- `axion-evolve bench` (manual) printing `perTask` and the error text through `benchLine` (cli.ts:480-483): the owner's manual measurement tool by design since step 4. Outside S10-R8's scope; a possible later ruling.
- The legacy non-population cycle path's `failed: ${r.text}` (selfimprove.ts:987): unreachable from the live tick (`population: true` always).
- The empty-repeat-subset branch (popcycle.ts:541-544, its comment "unreachable" reasons from go = 1): reachable only if every full run on the base agrees on every task. Impossible on live (6 of the 14 recorded rates are strictly between 0 and 1). Its "over 3 runs" text would be wrong there, but that predates this branch.
- The calibration's 'rejudged' active is drawn from the base rates, not conditioned on having passed (the live active is a winner: its mean is biased upward). That is a modelling choice outside S10-R2b's text. It makes live behaviour slightly stricter than the table (fewer false passes), so the bounds are conservative on the worse side.
- S10-R7 for the re-judge and the one-offs: kept counting by the controller's ruling.
- A leave followed by a refused join write leaves the pool at 4: the same pattern as `trimPool` since step 7.
- Fixture ids in selfimprove.test.ts: one fixture name added on this branch coincides with a real task id, and 4 real ids already appear as fixture names at the base. This is test code, not a reason, line, page, CLI output or doc. The design, the plan and the help contain no real task id (checked against evolve/bench/tasks.json, counts only).
- "task i of n" on a repeat or re-judge run states the size of the repeat subset. That size was already in the run's start line ("<n> tasks on <base>") and its end totals, and which tasks are in the subset is not disclosed. I take this as compliant with "no repeat subset".
- The task-id sweep: I grepped every non-test runner file for `t\.id|task\.id|taskId|benchRef`. Besides M2-1 and I1, every hit is parsing, an in-memory map, the per-task DB write (`bench-result`, by design), tree and ref names, or journal logs. The `benchRef` ref (`incoming/evolve-bench-<run>-<task>`) goes to `guardTest`. I did not trace whether the Guard's own history keeps it. `scorecardRows` builds page rows from runner `deploy` commits, and bench commits are never deployed, so I expect no page row.
- Web `tsc` and the server tests: not run (see above). The implementers report tsc 0.

## Recommendations

1. In one small fix wave: M2-1 plus I1 (one-line text changes), one assertion each that no fixture task id appears in the bench end reasons and in the written quota-pause reason, and optionally the M2-2 refused-write test.
2. Get a controller ruling on M2 (novelty counting toward "one task") before or right after go-live. Then fix the reason, help and design wording to match whichever is chosen. On live, record for the step report how many turnover lines had a child with fitness ≤ the member's.
3. Refresh the design's go-1 row and the two cost sentences from the module (M3).
4. In the step report, note that a claimable-stopped cycle still takes a day slot and its proposer cost. That is now the only cost of an overlap: there is no 2-a-day hold for it.

## Assessment

**Ready to merge?** With fixes

**Reasoning:** The run-1 bar, the live-shaped calibration, S10-R1 turnover, S10-R7 and S10-R8 match the design and keep the pool invariants. The full suite passes and the module reproduces the design tables. Before going live, the task-id leaks of the S10-R8 family must be closed: M2-1 and the quota-pause reason (I1), which reaches the Evolution Settings page and `axion-evolve status`.
