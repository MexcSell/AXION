# SDD ledger — plan: /home/luca/AXION-s15/web/docs/evolve/2026-12-10-step15-plan.md

Spec: web/docs/evolve/2026-12-10-step15-design.md (S15-R1..R11). Branch evolve-step15, worktree /home/luca/AXION-s15 (from 84dbe939; design 0c9edf19, plan 60bc8623). Controller notes: .superpowers/step15-controller-notes.md.

## Pre-flight scan
| Pair / task | Shared | Finding | Ruling |
|---|---|---|---|
| T1 → T2 | contract types, tables | consistent | T2 after T1 |
| T2 × T3 | T3's command.ts calls effects wrappers T2 adds (fx.missions.step*) | T3 cannot type-check before T2 lands | R1: wave 2 = T2 + T11 in parallel; T3 after T2 |
| T2 → T4 | benchStart stamp (bench.ts, effects.ts) | consistent | T4 in wave 3 |
| T3 → T4..T9 | stub modules + run() signature; PINNED paths | PINNED names steps/f3-calibrate.ts and steps/select.ts, created by T5/T4 | consistent (pins computed at freeze, after go-live) |
| T4 × T10 | selfimprove.ts | only T10 modifies it | ok |
| T6 | workshop.ts | only T6 | ok |
| T1 × T11 | contract + routes | consistent; StepDto.golive derived by server | R2: server builds StepDto.golive from the newest F5 event (textMd = line, summary = checks/stale) |
| T1 self | StepDto.golive | source not stated | R2 |
| T5 self | fixture b14-runs.json | controller must supply, permuted by rate | R3: controller writes it before dispatching T5 (read-only psql) |
| T7 self | the step 14 go-live 2 line | controller must supply | R4: controller gives the exact line in the dispatch |
| T11 self | FORBIDDEN_FILE | controller supplies at run time | ok |

Rulings:
- R1: wave 2 is T2 + T11 in parallel, then T3 — T3 type-checks against T2's wrappers — cost: about one task's time.
- R2: StepDto.golive is derived by the server from the newest F5 event — keeps F5 the only writer — cost if wrong: a small server change.
- R3: the F3 reproduction fixture's columns are permuted into ascending rate order (ties seeded), so positions never map to the task file order — anti-gaming — cost: none.
- R4: the controller hands T7 the exact golive14b line.
- Plan ruling (in plan T2): stamping via bench-start in one write; no step-run-stamp command.

## Progress
- R5: `step-train-runs`' engineerSeconds = the sum of the run's per-task result engineer seconds (evolve_bench_results), as calib-b14.py's minutesPerTask = mean per-task seconds / 60 — the run row's engineer_seconds can differ — cost if wrong: F3 fails reproduction (caught by its test).
- Fixture evolve/runner/steps/fixtures/b14-runs.json written by the controller (uncommitted; Task 5 commits it): 16 runs, columns in ascending rate order (ties seeded 20261210); verified: rates == calibration.json rates, minutesPerTask equal.
Task 1 dispatched (opus) at BASE 60bc8623.
Task 1 implemented: b9249b9f (opus). Controller DB tests: evolve15-steps 29/29; contracts+tenant+migrations 138 pass, 1 FAIL (c81-swap: POST /evolve/steps/:n/freeze answer differs with a foreign tenant id in body/all). Review dispatched (opus).
- R6 (concern 3, site freeze has no code pins): the site's Freeze becomes a request — POST /evolve/steps/:n/freeze files an `F1` request {rules} (validated by parseStepRules; owner only) instead of writing a rules version; the runner's tick (Task 10) claims it, computes the pool hash/count and code pins from its installed tree, and calls step-freeze with by = the requesting owner. Every rules version then carries pins; binding functions refuse empty pins anyway — S15-R2 says the runner records pins at the freeze — cost: freeze from the site takes up to one tick.
- R7 (concern 4): `step-create` (CLI, controller) stores the design as `published` after the runner command scrubs it locally; only the site's PUT stores `pending-scrub` — cost: none.
Task 1 review (opus, task-1-review.md): spec ✅, quality needs fixes: 1 Critical (swap.ts:102 freeze fixture {rules:{}} → MR2 body/all mismatch), 6 Minor.
- Ruling: Minor 1 (pending title/goal visible to non-authors) and Minor 2 (stamped run deletable → rules re-openable) enter fix round 1 — both break a design guarantee (S15-R3 / S15-R2) — cost: small.
- Task 1: minor (deferred): GET /evolve/steps makes 4 queries per step (≤200 round trips).
- Task 1: minor (deferred): the stamp guard does not check the step's state (closed/abandoned steps can be stamped).
- Minor 3 resolved by R6; Minor 6 handled by R7 (Task 2 dispatch note).
Task 1: fix round 1 dispatched (resume implementer): Critical + R6 (freeze route → F1 request; freezeRules requires pins) + Minors 1, 2.
Task 1 fix round 1: 0540f933. Controller DB tests: evolve15-steps + contracts + tenant + migrations: 24 files, 171 passed, 0 failed. Scoped re-review dispatched (sonnet).
- Ruling: wave 2 (Task 2 sonnet, Task 11 sonnet) dispatched while Task 1's re-review runs — the fix passed every DB test and both interfaces are final — cost if the re-review finds breakage: a follow-up fix to Task 1 that Tasks 2/11 may need to absorb.
Wave 2 BASE 0540f933: Task 2 (CLI) and Task 11 (web) in parallel; Task 3 after Task 2 (R1).
Task 1 re-review (sonnet, task-1-rereview.md): 4/4 ADDRESSED; new: 0 Critical, 0 Important, 2 Minor.
- Task 1: minor (deferred): requestFreeze does not dedupe against pending F1 requests (≤10 queue; runner's 'unchanged' makes it harmless).
- Task 1: minor (deferred): the stamped-run delete guard also blocks a tenant delete cascade (no delete path today).
Task 1: fix round 1/5 (4 addressed, 0 open; commits b9249b9..0540f93)
Task 1: complete (commits 60bc862..0540f93, review clean)
Task 2 implemented: 230327cb, ac267f5e (sonnet). Runner 857/857; tsc 0. Controller DB tests (evolve15-step-cli + evolve15-steps + 5 touched server tests): 7 files, 158 passed.
- R8 (Task 2 concern 1): install.sh ships only evolve/ (git archive evolve), so runner code never value-imports shared/: host copies of parseStepRules/parseStepRequest/canonicalJson live in evolve/runner/stepcli.ts, pinned to the contract by a parity test. Tasks 3-10 import from stepcli.ts, never from shared/ (types only) — changing install.sh (protected, risky) not worth it — cost: one parity test to keep.
- R9 (concern 5): a request claimed before a runner crash must not hang: Task 10 makes step-state also return `claimed` requests and refuses any claimed more than 1 h ago with reason "the runner restarted while serving it" — cost: a small CLI change in Task 10.
- Accepted: step-requests-text uses trajectory/redact.ts scrubString (cut at 20 000); step-train-runs restricts to full-set purposes (cycle, manual, aa, seed) and refuses task_sets_differ — both consistent with the hand calibration.
Task 11 implemented: 762cbf04, 8a33ac61 (sonnet); tsc 0; stub-stack browser run 41/41 (real stack unrun). Review dispatched (sonnet) on web/ diff.
Task 3 implemented: 02b8b22b (sonnet). Runner 875/875; server tsc 0; parity test evolve15-runner-copies (non-DB) 4/4.
- Accepted: poolSha256 = sha256 of sorted ids joined by "\n" (no trailing newline); checkPool also requires reserve.benchBase = rules.pool.benchBase; PINNED uses steps/f3-calibrate.ts (plan) where the design says steps/calibrate.ts — same module, plan name wins; `step freeze` fails until steps/select.ts exists (Task 4).
Task 11 review (sonnet, task-11-review.md): spec ✅ (⚠️ one-screen fit and real-stack script parts: controller runs the browser script before go-live), quality Approved; 0 Critical, 0 Important, 6 Minor.
- Task 11: minor (deferred): Copy stays enabled on a stale golive line (badge shows stale).
- Task 11: minor (deferred): F3 form defaults not reseeded when rules arrive late; timeline rows show 2 numbers; markdown cosmetics; link text may differ from URL; owner flag client-side (server 403 is authority).
Task 11: complete (commits 762cbf0..8a33ac6, review clean)
Wave 3 dispatched at 02b8b22b in own worktrees /home/luca/AXION-s15-t4..t9 (branches s15-t4..t9): T4 opus, T5-T9 sonnet. T4 owns the bench-task-counts step filter (server CLI).

Task 2 review (opus, acdbb312): spec ✅, quality needs fixes: 0 Critical, 1 Important (I1 shared/-import test too narrow: line-based, 4 files), 7 Minor. Fix round 1 includes I1 + M1 (bound before scrubString) + M5 (unused import). Deferred: M2 parity samples, M3 freeze actor, M4 wrapper checks, M6 header wording, M7 no wrapper↔CLI round trip (covered by final review / go-live smoke).
Task 3 review (sonnet, a98be340): spec ✅ (⚠️ select.ts missing until T4), quality needs fixes: 0 Critical, 2 Important (I1 stepScrubber not normalized; I2 --git-dir validation), 8 Minor. Fix round 1 includes I1, I2, M1, M6, M8. Deferred: M2 frozen-line order, M3 union depth, M4 title/goal controls, M5 (T4 lands select.ts), M7 parity samples.
Task 8 implemented: 735d24a3 on s15-t8 (DONE_WITH_CONCERNS): command.test.ts:63 "not built" assertion must relax at merge; live F6 takes facts from flags (no events reader); --fixture records no event.
- Ruling: fix rounds for Task 2 and Task 3 run in parallel in /home/luca/AXION-s15 — disjoint files, commits by path, retry on index.lock — cost if wrong: one retried commit.
Task 8 review dispatched (sonnet, a1430ac1) on review-task8.diff (02b8b22b..735d24a3).
- Ruling (T8 concern 2): F6 live mode taking facts from flags is accepted for step 15; a read-only `step-events` CLI command (aggregates only) goes into Task 10's dispatch so F6 can derive the first event time — cost if wrong: F6 needs one flag more at step 15 close.
Task 3 fix round 1: 69e581cc (I1, I2, M1, M6, M8); runner steps 59/59, tsc 0.
Task 2 fix round 1: 588de1ad (I1 whole-tree import guard, M1, M5); controller DB run evolve15-step-cli/steps/runner-imports/runner-copies: 4 files, 60 passed.
Task 3 re-review (sonnet): I1, I2, M1, M6, M8 all ✅, no new Critical/Important; verdict clean. Minor noted: catch-all could echo an id-like error name/code (none thrown today) — deferred to final review.
Task 3: complete (commits 8a33ac6..69e581c, review clean)
Task 8 review (sonnet): spec ✅ (3 ⚠️ accepted: facts from flags, no event in --fixture, suite by report), quality Approved, 0 Critical/Important, 5 Minor. Polish round (no loop trigger): M1 <notes>/<sha> placeholder injection via title, M2 live-flag validation, M3 installed-tree scrubber test on the fixture, M4 redactSecrets on --item/--failed. M5 (atomic write) deferred.
Task 5 implemented: 68a988cd on s15-t5 (DONE): F3 + 6 tests, runner 881/881, tsc 0; calibration.json rewritten by F3 (formatting only: 1.0 → 1, same values); command.test.ts stub loop edited (merge conflict expected).
Task 7 implemented: ce834879, 70a102bd on s15-t7 (DONE_WITH_CONCERNS): runner 889/889, tsc 0; goliveLine byte-equal to step 14's line.
- Ruling (T7): F5 checks stricter than golive.sh (both live and evolve/main ancestors of staged; reverted/revert_filed outcome fails) accepted — a false refusal costs one manual check, a false pass costs a bad go-live.
Task 8 polish: fd5684d0 (M1–M4); f6-release 16/16, tsc 0. Note for final review: redactSecrets is skipped if fx.secrets() fails (fail-open on that extra layer only; step scrubber still runs).
Task 8: complete (commits 02b8b22..fd5684d on s15-t8, review clean; merge pending with the wave)
Task 2 re-review round 1 (sonnet): M1 ✅, M5 ✅, I1 ❌ partly — new Important N1: regex comment stripping hides real imports (scrub.ts:5 `/*` in a line comment blanks lines 6–14). Fix round 2: parse with the TypeScript AST (no regex stripping), add @contracts alias, cover .mjs.
Task 9 implemented: b193b3fd on s15-t9 (DONE_WITH_CONCERNS): 12 tests (1 skips as root), tsc 0. build-tasks refuses --version with --missions, so version mode uses --from-went-live/--history (floor + fixed candidates apply).
- Finding from T9 (concern 3, confirmed by controller): build-tasks --qualified-out writes key `qualifying`; scrub.ts union reads only `tasks`|`qualified` → unselected candidates escape the scrubber. Task 3 fix round 2 (Important): read all three keys, concatenated.
Task 2 fix round 2: 84a42997 (AST guard via oxc `rolldown/utils` parseSync — repo typescript is 7.0.2 native, no createSourceFile); 5/5 non-DB, tsc 0.
- Ruling: accept the transitive oxc parser — if a vite upgrade drops it, the import fails and the test goes red (fails closed) — cost: one test rewrite on that upgrade.
Task 3 fix round 2: eed254e1 (scrub union concatenates tasks|qualified|qualifying); runner steps 60/60, tsc 0.
Task 6 implemented: 05648dbd, 06cc796b on s15-t6 (DONE_WITH_CONCERNS): F4 + runStepReviewer, 14 tests, runner 889/889; edited loop.ts/effects.ts (stepReview wiring) and command.test.ts stub loop; model-call cap counts a local ledger file, not events.
- Ruling (T6 c1 + T8 c2): Task 10 adds a read-only `step-events` mission-CLI command (aggregates only, by step number, optional kind/since) plus its effects wrapper; F4's 3/day cap then counts F4 model events (ledger kept as a second floor, max of both) and F6 derives --since from the first event — cost: Task 10 grows by one CLI command.
Task 2 re-review 2 (sonnet): N1 fixed, clean (nits: createRequire/(require)() forms not flagged; no function-nested self-test case).
Task 2: complete (commits 0540f93..84a4299 incl. fix rounds 588de1ad, 84a42997; review clean)
Task 3 re-review 2: qualifying fix clean.
Task 3: complete (commits 8a33ac6..eed254e, review clean)
Task 4 implemented: fbbdd995 on s15-t4 (DONE): runner 887/887, tsc 0; controller DB run evolve15-screen-counts + evolve15-step-cli in t4: 2 files, 26 passed. Touched selfimprove.ts (populationTick passes steps flag); F2-refusal-per-day dedupe in memory; population CLI shows no step screening line.
Merged s15-t8 into evolve-step15; stub loop drops F6 (controller commit). Runner cli+steps 76/76. Rule for later merges: each merge drops its F from the stub loop; loop removed after the last.
Task 5 review (opus): spec ✅ (⚠️ suite by report), quality Approved, 0 Critical/Important, 7 Minor; step 14 figures reproduced exactly.
- Ruling (T5 rates): the F3 event drops the sorted per-task `rates` array; it keeps counts by band (always / mid 0.2–0.85 / never) and the table figures — the global rule says no rate in any event and events reach the DB and the Steps tab; the committed calibration.json keeps its array (accepted in step 12) — cost: the Steps tab shows bands, not the curve.
- Ruling (T5 fixture): keep b14-runs.json under evolve/runner/steps/fixtures (tests need it in the runner tree); relabel strategy versions to synthetic labels if no code reads their real values — cost: none.
- Ruling (T5 trainRuns): summary gains `binding: n === rules.calibration.trainRuns`.
Task 5 polish round: rates drop, fixture labels, binding, M1 (write file after the event is stored, or unlink on refusal), M3 (pin set (a) figures), M5 (refuse unless step state frozen).
Task 7 review (opus): spec ✅ with 4 ⚠️, quality Needs fixes: 0 Critical, 3 Important (I1 stale lasts one event; I2 outcome passes on unreadable history; I3 runner lock free on read error), 6 Minor.
- Ruling (T7 I1): both A and B — `stale` = true while the shown line cannot go live as is (staged ref missing, or live or evolve/main not an ancestor of staged, or sha not a commit in the named git dir); separate `changed` flag when the (live, evolve/main, staged) triple moved since the last F5 run — Task 11's card strikes through only on stale — cost: one more summary key.
- Ruling (T7 check 1): follow the brief (a held runner lock fails check 1; informational only).
- Ruling (T7 "each tick recomputes"): Task 10's tick runs F5 when the step's newest go-live request is open — cost: one F5 run per tick while waiting.
Task 7 fix round 1: I1 (as ruled), I2, I3, M1 (GOLIVE_DIR mirror), M2, M3 (cat-file -e in git dir, read-only), M4, M5 (unique temp), M6 tests.
Task 5 polish: 9d50e3ad (counts not rates, binding, relabelled fixture strategy versions, no leftover file on refusal, pinned set (a) figures, frozen-only); 40/40, runner 882/882, tsc 0.
Task 5: complete (commits 02b8b22..9d50e3a on s15-t5, review clean). Merged into evolve-step15 (conflict in the stub loop resolved: F3 out); full runner suite on the merge 903/903.
Task 7 fix round 1: 5b28d73b on s15-t7 (I1 as ruled + changed flag, I2, I3, M1–M6); runner 893/893, tsc 0.
Task 9 review (opus): spec ❌ (2 small deviations), quality Needs fixes: 0 Critical, 3 Important (I1 version-mode counts inflated / sub-floor missions vanish; I2 no email scan of outputs + EMAIL regex matches version pins; I3 cleanup failure leaves no evidence, no -v, no signal cleanup), 9 Minor. Isolation and argv hold.
Task 9 fix round 1: I1 (exit 2 for --version with missions below the floor; count only candidate skips), I2 (alphabetic TLD; outputs email scan, count-only stop), I3 (re-list after cleanup, report left counts + cleanupOk, exit 1 if left, rm -f -v, pre-spawn cleanup, SIGINT/SIGTERM cleanup), M1 candidates.json, M2 chmod 0600, M5, M6, M7 (per-step lock file), M8.
Task 7 re-review (sonnet): I1–I3, M1–M6 ✅, no new findings; f5 18/18.
Task 7: complete (commits 02b8b22..5b28d73 on s15-t7, review clean). Merged into evolve-step15 (stub loop: F2, F4 left); runner suite on the merge 921/921.
Task 4 review (opus): spec ❌, Needs fixes: 1 Critical (C1 restart mid-chunk: stale `running` stamped run with engineer_seconds 0 never reaches either cap → unbounded spend in a restart loop), 1 Important (I1 a chunk can overshoot caps by up to 240 min), 5 Minor.
- Ruling (T4 I1): a chunk takes floor(room / per-task cap) tasks, room = min(total room, daily room); none fit → capped/daily-cap refusal; a run crossing 00:00 UTC counts to the day it started (documented) — cost: up to 29 min of each cap left unused.
- Ruling (T4 C1): a stamped run counts max(run engineer_seconds, sum of its result seconds); a stamped run still `running` with no live process (older than the per-chunk wall, or runner restarted) counts as its full chunk cap and blocks new step screening until closed by the runner as `stopped` via the CLI — cost: a crash wastes up to one chunk's budget on paper.
Task 4 fix round 1: C1, I1, M1, M2 (persist the refusal-day marker in <stepsDir>/<n>/), M3, M4, M5.
Task 6 review (opus): spec ❌, Needs fixes: 1 Critical (C1 the diff reaches the model unscrubbed; withholdBench matches header text — quoted paths and copy+move escape; tracked files outside evolve/bench hold forbidden names), 3 Important (I1 webOnly ignores rename old path; I2 bare-repo HEAD .gitattributes `-diff` blanks content → need -c attr.tree=<empty tree>; I3 all-or-nothing cap vs exit check 6 — release diffs already 3 parts), 6 Minor.
- Ruling (T6 I3): add `--part <k>` (review one part; the cap counts parts), and skip parts already reviewed for the same range and part today — cost: a full review of a big range spans days.
Task 6 fix round 1: C1 (per-section decision from -z name-status; withhold if either path under evolve/bench or the scrubber changes the section; scrub the rest; withheld count; pinned prefixes), I1, I2, I3 as ruled, M1 clamp, M2, M3, M4, M5.
Task 9 fix round 1: ac62ab5a (I1–I3, M1, M2, M5–M8; images listed as repo:tag id, untagged prefixed images removed by id); f2 17/17, runner 890 + known stub fail, tsc 0.
Task 9 re-review 1 (sonnet): I1, I2, M1, M2, M5–M8 ✅; I3 ⚠️; new Important N1 (signal handler: double cleanup, child not killed, exit code race, untested), N2 (rmi -f by id can untag a live tag sharing the id). Fix round 2: N1, N2, stale-lock reclaim race (rename-based takeover).
Task 6 fix round 1: 1118f4a8 (C1 per-file sections + scrubber gate + -C, I1, I2, I3 --part, M1–M5); f4 21/21, runner 897/897, tsc 0.
Task 9 fix round 2: b030fb3b (N1 signal flow, N2 rmi without -f by id, stale-lock reclaim); f2 20/20, tsc 0.
Task 9 re-review 2 (sonnet): N1, N2, stale lock ✅ (residual compare-then-unlink window accepted: hand-run single-operator command); minors noted (grandchild Guard CLI survives a parent-only kill — next F2 pre-cleans; docker cleanup has no timeout) for final review.
Task 9: complete (commits 02b8b22..b030fb3 on s15-t9, review clean). Merged into evolve-step15; stub loop now F4 only.
Task 4 fix round 1: 43d54405 (C1, I1, M1–M5; touched bench.ts, cli.ts, cli.test.ts); runner 893/893, tsc 0; controller DB run evolve15-screen-counts + evolve13-screen + evolve15-step-cli: 3 files, 40 passed.
Task 6 re-review 1 (opus): C1, I1–I3, M1–M5 ✅ (≈20 probes, 0 leaks except N3); new Important N1 (-C leaked into the scope diff: counts and modify rules no longer match the Guard's -M); Minors N2–N6; N3 (withheld header path not normalized before scrub) re-rated Important by controller — it is on the C1 path.
- Ruling (T6 residual a): withhold any sent section whose new blob sha equals a blob under evolve/bench/ at the range's from or to commit (git ls-tree, fixed argv) — closes verbatim copies of id-less bench files — cost: one ls-tree per run.
- Ruling (T6 residual b): accept id-less task text passing the gate — the prompt goes to a separate reviewer call whose output is scrubbed and stored as aggregates; the engineer never sees it; verbatim copies are covered by (a) — cost if wrong: a paraphrase of task text reaches the reviewer model only.
Task 6 fix round 2: N1, N3, residual a, N2, N4 (rename-based takeover), N5, N6 (key by part content sha).
Task 6 fix round 2: ea22b63a (N1–N6, residual a, --part bound before events); f4 28/28, runner 904/904, tsc 0.
Task 4 re-review 1 (opus): C1, I1, M1–M5 ✅; new Critical N1 (benchRun's stop/error/throw exits call end() before the in-flight task's engineer seconds are added → uncharged spend; claimable-mission stops are exempt from the daily stop limit → unbounded), Minors N2–N5.
- Ruling (T4 N1): for step-stamped runs, every exit path charges the in-flight task before end(): its measured engineer seconds when the engineer call returned, else the per-task cap (host ceiling) — cost: an interrupted call is over-charged up to one task cap.
- Ruling (T4 N4): accept — container remove/kill overhead is not engineer time; ≤8 × overhead per chunk.
Task 4 fix round 2: N1 (tests: Guard error, claimable-mission stop, SIGTERM mid-call), N2 (size with CAPS.engineerMs), N3 (host ceiling fallback; validate stepRun, NaN → charge ceiling not block forever), N5 (no duplicate stopped line).
Task 4 fix round 2: b84e9e74 (N1 in-flight charge on every exit, N2, N3, N5); runner 901/901, tsc 0; no server change.
Task 4 re-review 2 (opus): N1, N2, N3, N5 ✅; bound holds (600 / 240 per UTC start day, beyond the accepted N4 margin); minors m1 (two stamped exits untested), m2 accepted.
Task 4: complete (commits 02b8b22..b84e9e7 on s15-t4, review clean). Merged into evolve-step15; runner 966/967 (1 root skip), tsc 0, DB evolve15-* + evolve13-screen: 6 files, 80 passed.
Task 6 re-review 2 (opus): N1–N6, residual a, --part bound ✅; 0 verbatim leaks over ≈80 probes. Residual for the final fix wave: also check the OLD blob of a modified/deleted/renamed section against the bench blob set (copies left by an earlier range). Near copies accepted (id-less, reviewer model only).
Task 6: complete (commits 02b8b22..ea22b63 on s15-t6, review clean).
Merged s15-t6 into evolve-step15 (stub loop removed: F3/F4 usage checks kept). Runner 995/996 (1 root skip), tsc 0. All of Tasks 1–9, 11 merged; Task 10 next.
Task 10 BASE 27aad191
Task 10 implemented: f2625834, 239a7977, 5c65e7f8 (DONE_WITH_CONCERNS): runner 1020/1021 (1 root skip), tsc 0; controller DB run evolve15-* + evolve2-runner-bodies + evolve13-screen: 8 files, 112 passed.
- Ruling (T10 c1): step-events answers {id, kind, at, actor, summary} + firstAt; no invented `outcome` — accepted.
- Ruling (T10 c3): an F6 request from the site is refused ("run it from the command line"); F6 runs at close from the CLI in step 15; step 16 gives F6 typed params — cost: none for step 15.
- Ruling (T10 c6): F5's tick refresh writes an event only when stale, changed, the line text or the check results differ from the last F5 event — else nothing (log line only) — the Steps tab must not be flooded by 144 identical events/day. Goes into the Task 10 review fix round if the reviewer does not raise it.
- c2, c4, c5, c7: left to the reviewer.
Merged live evolve/main fd1cbe4a ([task], [task]; read: web-only Job Search fixes + 2 demo scripts).
Task 10 review (opus): spec ✅ (⚠️ F5 cadence; ❌ c6 not done = I1), quality Needs fixes: 0 Critical, 2 Important (I1 F5 event flood; I2 tick behind every populationTick gate: self-improve off → no publish/freeze ever, rollback → 24 h wait), 10 Minor.
- Ruling (T10 F5 cadence): the brief's 10-minute refresh while golive is set stands; the earlier T7 wording is superseded.
- Ruling (T10 I2): split the tick — an early part (R9 stale-claim refusals, publish, F2/invalid/F6 refusals, F1 freeze, F5 refresh: no bench time, no model quota) runs before populationTick's gates whenever config.steps is true, even with self-improvement off or paused, the courtesy or cooling-off active; the late part (F3, F4) stays behind the gates, F4 keeps the courtesy — cost: the early part runs during cooling-off (read-only or text-only work).
Task 10 fix round 1: I1 (F5 digest in golive.state, write only on change for the timed refresh), I2 (split), M1, M2, M3, M5, M7, M10.
Task 10 fix round 1: 37a50e4e, a32d2d0e, d4a06d40, ae953908 (I1, I2 split, M1, M2, M3, M5, M7, M10); runner 1029/1030 (root skip), tsc 0; controller DB run 10 files, 136 passed.
Task 10 re-review (opus): I1, M1, M2, M3, M5, M7, M10 ✅; I2 ✅ except the pause case (N1).
- Ruling (T10 N1): accept — an owner pause (Settings pause, PAUSED, quota pause, halt, waiting approve, Guard deploy) holds the early part like every other loop stop; the owner paused on purpose — cost: no publish/freeze/refresh while paused. Reword the ruling text, selfImproveTick comment and test name in the final fix wave.
- N2 (early part's no-step cache: 5-minute window, not 1 h) and N3 (comments) go to the final fix wave.
Task 10: complete (commits 27aad19..ae95390, review clean with N1 ruled)
All tasks complete. Final whole-branch review next (base 84dbe939).
Browser: web/scripts/api-evolve-steps.mjs against a real e2e stack (DATA_MODE=api, axion_e2e15, ports 5292/5293) with FORBIDDEN_FILE of 461 strings built from evolve/bench: all 46 checks PASS, 0 forbidden strings found, no page errors (earlier failures were my missing DATA_MODE=api).
Final review (opus): fix first — 1 Critical (C1 step golive refuses a worktree gitfile; only the main checkout passes → wrong line), 1 Important (I1 a newer draft silently takes over the governing step; no close/abandon path), 9 Minor; boundary, anti-gaming, installed runner, spend, migration, exactly-once, steps-off all hold.
- Ruling (final M1): the site shows event numbers only in step 15 (the plan's choice); F4/F6 texts stay in files and the CLI; step 16 may render them — cost: the owner reads review/release text from files this step.
- Ruling (final M2, M3, M6): accepted as is (restart-cut done mark shows as refused; F3/F4 wait behind batches; transient scrubber fail-closed).
- Ruling (final M5): the rules file is written and checked against S15-R10 by the controller before the freeze.
Final fix wave dispatched (FIX_BASE ae953908): final-fix-wave.md items 1–6.
Final fix wave: a2047727, ef167e17, af5d286d, 8793429c, 6f2ce9ec (items 1–6); runner 1036/1037 (root skip), tsc 0; controller DB run 10 files, 138 passed.
- Ruling (final-fix c2): requests on a closed step that never get answered are cosmetic (nothing runs) — step 16 makes fileRequest/step-close refuse them.
- Ruling (final-fix c3, c4, c5): accepted (early part during a never-saved-settings run halt spends no bench time; freezing a newer step is a deliberate controller act; stamping follows the governing step).
Pre-go-live (11:40Z): runner PAUSED since 05:29Z by its own safety pause (M-x deploy: Guard switch failed, rollback to blue failed on docker update NotFound); Guard shows UNFINISHED DEPLOY of 2f0bba83 (never live); site front 200 on blue fd1cbe4a; green holds the M-x candidate. golive exits 4 on an unfinished deploy → the owner line starts with `axion-guard rollback &&` and ends with `&& axion-evolve resume` (golive leaves a pause it did not make alone). Old tmux session golive14b to be killed in the line. evolve/main fd1cbe4a merged.
Final fix re-review (opus): items 1–6 ✅; new Important N1: any worktree's .git of the repo passes (incl. the main checkout on improve-30h) → a typo would build a line running golive.sh from the wrong tree.
- Ruling (final N1): fix now, as a one-item addendum to the single fix wave (not a second wave) — `step golive` and F5 both require `git --git-dir <g> symbolic-ref --short HEAD` == `evolve-step<n>` (F5: stale + no line otherwise) — the check ships in go-live 1's installed runner, so later = a second root go-live — cost: the worktree must stay on its step branch until go-live.
- Ruling (final re-review minors): run F6 before `step close` (close order recorded for the close); the freeze help text wording and the closed-step residuals wait for step 16.
Branch-check addendum: 503ee42a (step golive + F5 require evolve-step<n> checked out; real paths: s15 accepted, main and s14 refused).
Full suites (controller): runner 1037/1038 (root skip), bench 81/81, outcomes+egress 65/65, guard 317/319 → fixed f3a3ec21 (classify test pins the two step 15 protected rules) → 319/319; server tsc 0, web tsc 0; full server vitest 5237/5239 → 2 stale tests fixed (c65 no-new-allowlist-line: PUT steps route gets a draft contract instead; Evolution tabs test names Steps) → rerun 62/62.
Advisor pre-handover checks: Evolution-page regression scripts (attacker, outcomes, population, strategy, journey-markers) via api-e2e: outcomes FAILED on the 3-tab pin → fixed (now 4 tabs) → all pass; production vite build OK; [task] has its outcome line (kept); M-x (2f0bba83) is web-only.
INCIDENT (found 12:00Z): the front serves GREEN = 2f0bba83 (M-x, recorded "never live"); blue's process is gone (docker still lists it running; pid missing; docker update → "task not found"); Guard state says active blue fd1cbe4a + UNFINISHED DEPLOY at step switch. A plain `axion-guard rollback` fails the same way (switchTo(blue) starts with docker update on blue).
- Ruling (incident): recovery in the owner's line = `docker restart axion-blue` (gives blue a live process from its own image fd1cbe4a; blue serves nothing now, so no downtime) → `axion-guard rollback` (switch the front back to blue, retire green, clear deploying) → golive → `axion-evolve resume` only on golive exit 0 — every step chained with && so a failure stops before anything else changes — cost if wrong: the line stops at the first failing command with the site still on green (serving).
- F4 scope report: the F4 code exists only after go-live 1 installs it; it runs right after go-live 1 over the step 15 range (agent commits merged during step 15), recorded as the step's first F4 event.
Staged b321fbc84171d6f3c81b9ecf00f43a9dfd2906a7 as refs/heads/evolve-step15 in the agent repo; go-live 1 line (with blue restart + rollback + gated resume) handed over.
Rules file for the freeze: .superpowers/step15-rules.json (S15-R10 values; pool 26, sha256 6aa22409..., reserve v4, exclude tasks v5 train+holdout; resolvePool on b321fbc8's tree, checkPool ok).
Go-live 1: b321fbc8 live 2026-12-10T22:08Z (checks 5240 passed vs baseline 5164, outcome live); runner resumed.
Step 15 created (published draft; scrubber changed 1 of 3 texts), rules v1 frozen sha256 72c9cbc6... pool 26 ok, 5 code pins ok; golive dir recorded (evolve-step15). Before any batch data.
- 22:09Z F4 scope report (default range live..evolve/main): 0 commits (nothing new since go-live 1).
- Trial Guard set up: /var/lib/axion-trial/15 (700) with repo.git = bare --no-local clone of the live repo.git (read-only use of live). Ruling: base of the F2 build = live b321fbc8, missions [task]..M-x (since T14), plain mode (no --version) — the exit check asks for one trial build with counts and no image left; a v6 reserve commit only if batches say v6 ships — cost if wrong: one rebuild (~3-4 h, trial only).
- F2 build started 22:09Z in tmux f2build15: requested 60, went live 54, excluded 0, candidates 54.
- F2 build 1 exit 1 (trial repo.git lacked info/attributes, which install.sh writes for the live repo; cleanup ok, 0 left). Fixed (same file as live) and restarted 22:11Z.
- Follow-up (step 16): F2's trial-Guard preflight checks only repo.git exists; it should also check info/attributes (or set the trial root up itself) so a build doesn't fail after the revert phase.
- 22:2xZ F5 timed refresh: stale (check_merged false: agent landed M-x 52df86a0, web-only). Read and merged into evolve-step15 (52df86a0).
- 23:09Z F2 build 2 exit 0: candidates 54, qualified tasks 25, skipped 21 (revert 17, other 4, merge 0), hard 0; cleanup removed 2 images, 0 left (checked docker: 0 trial containers/images).
- 23:45Z merged M-x 25c9ccec (live, kept; read: web-only) into evolve-step15 (ff).
- 00:03Z merged M-x c8006108 (live; read: web-only) into evolve-step15 (ff).
- 04:50Z merged M-x..M-x bb3950e5..9f948515 (all live, outcome kept; read: web-only, Job Search page + jobs store + demo scripts) into evolve-step15 (ff).
- 04:50Z batch A status: 9 stamped screening runs (2×8, 4×7, 3×6 tasks), run 10 in flight since 04:26Z; ~40 min cadence.
- 04:55Z F4 scope report (b321fbc8..9f948515): 9 commits, 11 files, web only, 0 protected hits — agrees with the controller's read of M-x..M-x (exit check 6).
- 05:00Z exit check 3 PASS: F3 --base B14 (ca2daf17) --n 16 → steps/15/calibration.json equal to committed evolve/bench/calibration.json once parsed; chooser set (a), 4 not met = boundsMet(2) + powerMet(2), as calibrate.test.ts/f3-calibrate.test.ts pin.
- 05:50Z exit check 5 PASS: F6 --fixture step14-events.json → 5 files in steps/14/release (no event); facts equal VERSION.md 1.11.0 (date, 7/8, power failed, 38 reserve v2, 114/114 under 200 min, v5 16+8, weekly min 120/0074, cycle reserve 110, 45 changes kept), README line + commands equal; no ids/paths (scrubbed).
- 05:50Z exit check 6b DONE: F4 --model on go-live 1's diff (fd1cbe4a..b321fbc8, 60 commits, 112 files) → 3 parts, 3 model events stored scrubbed (withheld 23 files each, none cut); verdicts part 1 "do not merge", parts 2/3 "merge after fixes". Today's 3 F4 calls used.
- Triage of the F4 findings (controller, checked against code + live DB):
  - FALSE: b14-runs.json "ordered by sorted task id" — columns are in ascending-rate order (R3), no ids; equal in content to calibration.json's sorted rates plus per-run joint structure (accepted T5).
  - FALSE: caps "include step 14's unstamped minutes" — benchTaskCounts sums only runs with step_number = n (both batches). Live: stamped A 9 runs 86 eng-min.
  - FALSE/explained: calibration.json B13→B14 and build-tasks.ts changes are step 14's close commits riding in the range (release_1.11.0 was cut on 84dbe939 but fd1cbe4a was the previous LIVE sha); F3 reproduction (check 3) confirms the values.
  - NO IMPACT, step 16 fix: batch A's unstamped count has no time bound (bound by freeze time); step-13-mode counts include stamped runs. Live: all 15 unstamped R14 screen runs are from 2026-12-07, before the freeze.
  - ACCEPTED, already ruled: F6 site requests refused (T10 c3); F1 freeze via request (R6 naming); F5 "changed" vs stale (stale flag observed 22:2xZ for exit check 4 anyway); FK/tenant delete; contract strings/unsorted lists → step 16 hardening of S15-R9 (sorted lists or allow-listed keys).
  - BEFORE GITHUB PUSH (owner: scrub before commit): f5-golive.test.ts real home path/sha → synthetic; api-evolve-steps.mjs inline member password + owner first name → synthetic; gl2-review-brief.md (already on main) scratch paths → placeholders in the close commit.
  - Step 16 list: fix the "R6" comment refs, metric-guard freeze text, race tests' 300 ms sleeps, stepHash known-vector unit test, f3 mid band from rules.select, F3 failed event not deleting an earlier candidate, F6 repo id from config, publish() also through redactSecrets.
- Ruling (F4 privacy minors): NO ACTION. Home path, owner's first name and the script test password are established conventions already on public main (214 / 282 / 9 files); they are not secrets (the scrub-before-commit rule targets secrets). A repo-wide synthetic-identity pass, if wanted, is a separate owner-level item — cost: none new.
- 08:41Z batch A complete (watcher): pool 26 → 3 mid-rate picked (0.2–0.85), 18 always, 5 never (23 early-stopped at 6, 3 to 9); step eng-min so far 121. Batch B started 08:41Z (3 tasks/chunk). Expectation: v6 candidate ≈ v5's 6 varying + ≤3 → well under ~12 → likely no v6 (F3 decides).
- 09:05Z selection script ready (scratchpad v6select.ts; node --experimental-strip-types from evolve/runner): rebuilds v5 train rates from B14's first 16 complete runs (check: sorted == calibration.json ✓), v6Candidate with seededOrder(SPLIT_SEED), calibrationTable at BAR_SETS[0] both shapes, runsPerRate 16/6. Dry run with 0 confirmed reproduces step 14 exactly (+0.15 13.4/11.0%, +0.30 28.4/26.6%). Prints aggregates only.
- 2026-12-11 ~10:34Z screening: batches A and B complete (runner log). Selection (scratch s15sel/select.ts, step's own select.ts/calibrate.ts; aggregates only): pool 26; batch A 165 results (23 early-stopped, 3 full); rates 0→5, 1→18, mid→3; batch B: 3 picked × 6 = 18 results, 1 still mid; stamped engineer-min 154 (cap 600). v6 candidate: 16 train (1 new, 15 v5), 9 constant; set (a): +0.15 19.8% (A/A) / 17.7% (re-judged), +0.30 42.4/42.2%, -0.15 0.3/0.1%. v6 does NOT ship (power < 50%). Shortage: 3 mid-rate tasks on A (1 on B) against ~12 needed. No go-live 2.
- Ruling: no go-live 2; proceed to F5, F6, close — per S15-R10 "Otherwise there is no v6" — cost if wrong: none (v6 can be rebuilt from a bigger pool in a later step).
- 11:37Z read + merged 12 agent commits c8006108..665fb51c (web-only: Job Search, shared fmtSize; scripts use regex exec only, no network/exec) (ff).
