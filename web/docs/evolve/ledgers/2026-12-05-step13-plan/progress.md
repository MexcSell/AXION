# SDD ledger — plan: /home/luca/AXION-s13/web/docs/evolve/2026-12-05-step13-plan.md

Spec: web/docs/evolve/2026-12-05-step13-design.md (S13-R1..R8). Branch evolve-step13, worktree /home/luca/AXION-s13.
Plan commit 9625eee6. Owner rule: decide yourself, ask no questions.

## Pre-flight scan

| Pair / task | Produces → consumes | Found |
|---|---|---|
| T1 ↔ T2 | contract `BENCH_PURPOSES` += screen vs the runner's list; `config.screening`; the `bench-task-counts` shape | consistent. Three server tests pin the contract list (evolve7-population-cli:75, evolve8-judge-cli:35, evolve8-judge-store:95), so T1 updates them |
| T2 ↔ T3 | `loop.ts`, `effects.ts` (T2 adds `benchReserve`; T3 replaces V1/V2) | sequential (T3 after T2): ok |
| T3 ↔ T5 | `calibrate.test.ts` (T5: bars and bounds; T3: the pin's base) | sequential (T3 after T5): ok |
| T3 ↔ T4 | `selfimprove.ts`, `oneoff.ts`; T4 consumes `loadOldSets` | sequential: ok |
| T1/T2 → T4 | CLI shape, `source`, `benchReserve`, `config.screening` | consistent |
| T2 → T6 | `parseTaskSet` accepting version 4 (T6's `selectV4` checks its output) | **conflict**: T6 was in wave 1, parallel with T2 |
| T1 self | tests then migration and page | ok |
| T2 self | Step 5 names `npx tsc` in evolve/runner "(if present)" | there is no runner tsconfig |
| T3 self | ok | |
| T4 self | ok; its fixture prints R's 12 hex (a base, not a task id) | |
| T5 self | ok | |
| T6 self | ok | |

- Ruling: T6 moves to wave 2 (after T2 commits), in parallel with T3. They share no files. — T6's tests need version 4 to parse. — Costs some wall time.
- Ruling: T2's type-check step is dropped (no runner tsconfig); the runner suite is the check. — Same as in step 12. — Costs nothing.
- Ruling: T1 updates the three server pins of `BENCH_PURPOSES`. — Needed for the suite. — Costs nothing.
- Ruling (design refinement, already committed in 9625eee6): v4's `skipped` drops v3's entries for any candidate's missions, then adds the unchosen ones with the new reason. — Otherwise a chosen reserve task would also be listed as skipped. — Costs nothing.

Waves: 1 = T1, T2, T5; 2 = T3, T6 (after T2, T5); 3 = T4 (after T1, T2, T3).

## Progress
- Wave 1 dispatched at BASE 9625eee6: T1 (sonnet, agent ad5b867f), T2 (sonnet, ab5d58b4), T5 (sonnet, ab6caf9a). Reports go to task-N-report.md.
- evolve/main has 37c4606a (M-285..M-287, web-only stale alerts; read, fine). Merge into evolve-step13 between waves, never mid-wave (it would pollute the review diffs).
- T1 done 23e9fd87 (DONE_WITH_CONCERNS: also re-pinned 4 config-shape tests; symlinked server/web node_modules, untracked). Controller ran its server tests: 8 files 151/151 pass.
- T5 done 3c9a9608. Note: on B12's calibration.json, (a) fails powerMet (+0.15 passes ~33% A/A, ~30% re-judged), so v3's bars lack power. The committed-file test now asserts failed == powerMet(FULL). Adds chooseIndex(tables).
- T2 done e4853996 (811/811). Open: server/test/evolve2-runner-bodies.test.ts stubs lack benchTaskCounts/benchReserve (server tsc), to be fixed in T2's fix round.
- Reviews dispatched (sonnet): T1 a5ad85d2, T2 a614dd18, T5 a591d78b. T6 dispatched early at e4853996 (sonnet, a22be08d), after T2's version 4 parse.
- T5 review: Approved, spec ✅, 0 Critical/Important; 3 Minor parked (pctText for the bound text, a weak runsPerRate pin, the pickBars comment). The ⚠️ on calibration.json's power is the design's "reported, not asserted".
Task 5: complete (commits 23e9fd8..3c9a960, review clean)
- T1 review: Approved, spec ✅, 0 Critical/Important. Minor parked: `seconds` also sums holdout runs (as briefed; screening is train only). ⚠️ browser check unrun → C3. ⚠️ the evolve2-runner-bodies stubs → T2's fix round.
Task 1: complete (commits 9625eee..23e9fd8, review clean)
- T2 review: Approved, spec ✅, 0 Critical/Important. Fix round 1 (resumed implementer): (a) the evolve2-runner-bodies stubs; (b) Minor 3 taken (reject a repeated taskId in benchTaskCounts, since T4 sums the counts). Minors 1, 2, 4, 5 parked.
- T2 fix rounds 1 and 2: 44544369 (stubs, repeated-id refusal), 343a432a (the runner-bodies config key pin). Controller: evolve2-runner-bodies 25/25. Scoped re-review dispatched (haiku, ac97e969).
- T6 done 35470785 (bench 58/58; re-pinned build-tasks.test v4 → v5; extra fixed-text throws). T3 dispatched at 35470785 (sonnet, ad81d10a).
- T2 fix re-review: ✅ verified, 0 Critical/Important (1 Minor parked: a plain Error with no exit-code context).
Task 2: complete (commits 3c9a960..343a432, review clean after 2 fix rounds)
- C1 dry run: reserve.ts on the qualified copy (sha256 f695c996… matches the design) → 34 train tasks, base 5630c7c9dd89, 91 drop tests, skipped []. Commit after T6's review.
- T6 review: Needs fixes. Important 1: the holdout is not byte-identical on the real v3 file (parseTaskSet reorders checkNames/split). Fix round 1 sent to the T6 implementer.
Task 6: minor (deferred): the tie-order test reuses seededOrder rather than a pinned id order
Task 6: minor (deferred): a null counts entry reaches a native TypeError (the CLI masks it)
Task 6: minor (deferred): no test for a holdout id repeating a candidate, or a train mission inside a holdout task
Task 6: minor (deferred): reserve.ts sameSet ignores duplicates
Task 5: minor (deferred): pctText for the betterPass15 text; a weak runsPerRate pin; the pickBars comment
Task 2: minor (deferred): the drop declaration style; no test for a torn tasks.json on a screen run; no race-ignored test on screen; the validator test does not assert that the message omits ids
Task 1: minor (deferred): benchTaskCounts.seconds also sums holdout runs (as briefed)
Task 6: fix round 1/5 (1 addressed, 0 open — holdout raw objects byte for byte; commits 3547078..2f397e7)
Task 6: complete (commits 343a432..2f397e7, review clean after 1 fix round)
- Ruling: reserve.json (C1) is committed after T3 lands. — The real-file defaults in effects would otherwise change what T3's in-flight tests see. — Costs a few minutes.
- T3 done 110239d9 (runner 818/818, server tsc clean). Review dispatched (sonnet, a58687e1).
- C1 done 07d0da64: reserve.json committed (34 tasks, base 5630c7c9dd89). Runner suite with the real file present: 818/818. C2 (partial): the scrubber with the reserve over the design and the plan finds 0 (the data-stale exemption is live).
- T3 review: Approved, spec ✅, 0 Critical/Important. ⚠️ the calibration pin's previous-set branch is exercised only once v4 exists (go-live 2 suites).
Task 3: minor (deferred): GENERIC_DATA_ATTRS sits between Forbidden's doc comment and the type; no test of a v2 set with a versioned v1; the pin's holdout check follows the matched set
Task 3: complete (commits 2f397e7..110239d, review clean)
- T4 dispatched at 07d0da64 (opus, a30fab78).
- C4 started (background): scratch s13/proof-c4.ts uses the runner's own makeEffects (benchPrepare with the drop union, importObjects, benchJudgeCommit, setRef, guardTest --base R) on the trial Guard t13root (prefix axion-t13t, guard = this branch's cli.ts). One web-only reserve task: A without revert (expect pass), B reverted (expect fail). Prints no id.
- C4 done (trial Guard, base R, the runner's own effects): A without revert → guard ok, judge passes; B reverted → guard ok, judge fails. Drop union 91 paths, 2 judge files (one web-only reserve task; no id printed). Console: scratch s13/proof-c4.out.
- T4 done 952d7b38, c16dba7a (runner 835/835). Ruling: a failure before a screen run's start line pauses screening until the next UTC day (or a restart). — Otherwise a pre-start failure repeats every 30 s and starves the re-judge and the cycles, since S7-R12 counts only started runs. — Costs at most a day of screening after one glitch.
- Ruling: no wall deadline for a chunk. — Missions and stops end a chunk between tasks, and the cap bounds the total. — Costs: one long chunk can delay a cycle by up to 8 tasks.
- T4 review (opus): Needs fixes. Important 1: a throwing bench-end leaves no end line, so screening loops on the same chunk. Important 2: a done or off screening still costs config/counts calls on ticks past the early returns. Fix round 1 sent (in-memory day count of started runs' stops/errors; memo check first; version check before config). Minor 4 taken with it.
Task 4: minor (deferred): the approve-waiting stop case is untested; "never cut" is untested; n counts train tasks; --now prints no reason on a screening error; the import cycle screen.ts ↔ selfimprove.ts
- T4 fix 31d4faaf (runner 838/838). Ruling: accept the implementer's variant of fix 1: started screen runs with no end line are added to stoppedToday, not max'd with an in-memory count of every started stop. — runBench's `stopped` carries no reason, so the in-memory count would count claimable-mission stops (S10-R7). — Costs nothing.
Task 4: fix round 1/5 (2 addressed, 0 open — bench-end throw loop; done/off screening asks nothing; commits c16dba7..31d4faa)
- Ruling: park the re-review's minor: the no-end-line counter is in memory, so a restart forgets it. — A runner start closes leftover running runs anyway, and a crash loop costs at most 2 chunks per restart. — Costs engineer minutes only in a repeated crash loop.
Task 4: complete (commits 07d0da6..31d4faa, review clean after 1 fix round)
- Final whole-branch review dispatched (opus, a9a6d663) on 9625eee6..31d4faaf, without reserve.json (real data). Early suite run started at 31d4faaf (scratch s13-suites.sh: runner, guard, bench+outcomes, server and web tsc, full server vitest).
- Suites at 31d4faaf: runner 838/838, guard 319/319, bench+outcomes 100/100, server tsc and web tsc clean, server vitest 5157 passed, 37 skipped, 0 failed (247 files).
- Final review (opus): Ready for go-live 1: Yes. 0 Critical/Important, 6 Minor. The deferred minors were triaged: none needed before go-live 1.
- Ruling: fold Minors 1 (scoreOf fallback limited to full-set purposes), 2 (bench-runs: no per-task results for screen runs) and 6 (comment order) into one fix wave. — Each is one line in files already in go-live 1's approved scope, and 1 and 2 touch the anti-goals. — Costs one fix round.
- Ruling: Minor 3 (counts derivation for v3) → a go-live 2 checklist item: v3 counts = per-task results of complete 16-task train runs on B12, done state, any strategy (the calibration's rule); the reserve's = bench-task-counts on R. selectV4 asserts are added then if needed. — Costs nothing before go-live 2.
- Ruling: Minor 4 (generic reserve names) → the controller counts hits before the line (counts only). Minor 5 (an old image shows R after a rollback) → known, no code.
- Minor 4 measured (scratch s13/namecount.ts, counts only): product files (web/src + server/src, 470 non-test): lines rewritten for the proposer 22 in 17 files without the reserve → 61 in 34 with it; live active+pool guidance (5 texts) naming a task: 0 → 0. Ruling: accept. — These are the reserve missions' own names in the code they added, which is exactly what must stay hidden, and no live strategy is refused. — Costs the proposer 39 more hidden lines.
- Final fix wave d18d30fa: re-review: 3/3 ADDRESSED, no new breakage (1 Minor parked: the routes.ts:23 comment wording). Server evolve13-screen 13/13 (controller).
Final review: complete (fix wave 31d4faa..d18d30f, clean)
- C3 browser scripts on the api-e2e lane at d18d30fa: api-evolve-population.mjs all pass; api-evolve-strategy.mjs all pass (incl. the new "Screening run" title and the 5/9-not-3/6 score check) when run as "DATA_MODE=api node scripts/api-evolve-strategy.mjs". Plain `api-e2e.sh api-evolve-strategy.mjs` fails with a 401 at main a3887f0e too (main's server and script): the script imports _session.mjs statically, so DATA_MODE is unset and it signs in the demo way. Parked: a pre-existing invocation quirk, not this step's.
- Merged evolve/main 37c4606a (M-285..M-287, all measured `kept`) → 4990d6d3; web tsc clean after the merge. Staged 4990d6d3 as refs/heads/evolve-step13 in the agent repo; R is present there and an ancestor. The runner is active, in a cycle's bench run (allowed: golive waits for idle). Old tmux session golive12 still exists (attached).
- Go-live 1, first try (4990d6d3): exit 3 at step 5, nothing installed. M-288 deployed while golive waited and was measured `kept`. Merged evolve/main 18b70813 (M-288, web-only, read) → 455bba4a; web tsc clean; re-staged evolve-step13 = 455bba4a; live is an ancestor. The agent repo reports a gc.log warning (housekeeping, left alone).
- Go-live 1 DONE: 455bba4a installed and live (exit 0, 2026-12-05T09:18Z); blue slot, 5159 checks; runner active, resumed. Population line: 'screening: 0 of 102 task results on 5630c7c9dd89 (0 of 200 engineer-minutes)'. Watching for the first screen run.
- 09:19:51Z first screen run started (purpose screen, '8 tasks on 5630c7c9dd89'); first task result in 57 s.
- Go-live 2 prep (while screening runs):
  - v3 counts: 12 complete 16-task train runs on B12, done (aa 2, cycle 7, seed 3); 16/16 train tasks covered, 9 observed varying (the R3 fallback's comparison number).
  - B13 = 0619ffed3662fd06e4516735f0da1f48d9e2f88c (commit-tree of B12's tree, parent B12; tree equal checked); kept as refs/controller/b13 in the s13 repo and /root/axion-controller/step13/B13.txt. Not merged yet (merge -s ours with the v4 commit).
  - fc8dd6ba: S13-R6 re-judge budget (reserve 80, cap 320) + test pins (population, cli, selfimprove) + 2 stale comments; runner 838/838.
  - Scratch scripts: s13/build-counts.sh (DB read-only → counts.json, aggregates only) and s13/prov-cal.ts (provisional calibration → evidence json, chosen index + unmet counts only).
  - Parked "calibration pin's previous-set branch": already handled by calibrate.test (tasks-v<n-1>.json); no runtime reader of calibration.json. Closed, no code.
- 09:42:45Z screen run 1 done: 8 tasks, 729 s.
- Dry run of the go-live 2 pipeline at 16/102 screening results (scratch only): build-counts ok; reselect ok ("16 train (9 observed varying; v3 had 9), 8 holdout": unscreened reserve tasks rank by p~=1/2 as designed); prov-cal correctly refuses a train task with no results. prov-cal on v3's train tasks (12 results each, B12 runs): set (a) boundsMet ok, power unmet on both shapes (+0.15 passes 35.9% A/A, 34.3% re-judged); (e) also power-unmet; chooser → index 0. ~15 s.
- Note for go-live 2: if screening ends at the 200-minute cap with some reserve task at 0 results, it can rank into train (p~=1/2) and the provisional calibration has no raw rate for it → ruling then (drop it from the provisional rates and say so). Not expected at ~1.5 min a task.
- Screening complete (bw8ehc6dn): 13 screen runs, all done, 168 of 200 engineer-minutes, 102 of 102 results (3 a task; 0 under 3). The population line disappears once done (cli.ts:393: only while open; by design). Reserve observed varying 11 of 34.
- Merged evolve/main d3feedb7 (M-289..M-295, all `kept`, read: web-only UI error/loading states) → 7c77cf0f; web tsc clean.
- v4 selection (counts rebuilt at selection time): `git mv tasks.json tasks-v3.json`; reselect → "16 train (16 observed varying; v3 had 9), 8 holdout"; 11 train from the reserve, 5 from v3; holdout + dropTests byte-identical to v3's; skipped 59 (45 left out). R3's 12-varying rule met.
- Provisional calibration (scratch s13/prov-cal-v4.json, copy /root/axion-controller/step13/): chooser → index 1 = (b) go 1, continue2 3/2, pass2 3, pass3 2; every bound met incl. power (+0.15 passes ~58% A/A and re-judged). (a) missed "the same" ≤15% on A/A at 15.2% (0.2 pp, ~2 SE at 100k draws: not re-seeded; the rule was fixed in advance). (c) also met all; (d) missed power; (e) missed "the same".
- Advisor consulted: install (b); checks done below.
- Ruling: the committed calibration.json (B12, the previous set's) is tested at the bars it was chosen under: SEQUENTIAL when its base is the current set's, BAR_SETS[0] when it is the previous set's — no bound loosened, the file untouched. — The S13-R5 committed-file test cannot assert (b) on B12 data (it fails a step 12 bound there); the 8-run rewrite brings it back to SEQUENTIAL. — If wrong: a test that checks less than intended until the 8-run rewrite.
- Implementer dispatched (opus): gl2-bars-brief.md → fix the 15 runner tests that encoded (a) / the committed-file checks; one commit with the v4 files and the bar change.
- v4 load check (scratch s13/v4load.ts, the runner's own effects): v4 parses; loadOldSets ok (v1,v2,v3 + reserve); previous set = v3 on B12; forbidden union with v4 current === with v3 current (exact, plain arrays) → the Minor 4 count is unchanged; drop list 91 paths (= v3's), every v4 judge/hidden test in it.
- Implementer done: 6e573a28 (v4 files + bars (b) + tests follow the install bars; calibrationBars() helper in calibrate.test.ts = the file's own set: (a) while calibration.json is B12's). Runner 838/838, web+server tsc 0. Report gl2-bars-report.md.
- 98ad1990: merge B13 -s ours (no file changes); B13 an ancestor. tasks-v3.json blob == the old tasks.json blob (checked).
- Trial proof on B13, first try: run WITHOUT AXION_GUARD_ROOT/AXION_GUARD_PREFIX → the Guard child used the default (live) root and failed at its first read-only rev-parse (the incoming ref existed only in the trial repo); `test` writes nothing. No effect on live. Rerun with the env (as C4 was run) in progress. Trial repo: bench/b13 + trial-only merge cae4fc45 as its evolve/main.
- Go-live 2 review dispatched (opus): package gl2-review-package.md (455bba4a..fc8dd6ba + 7c77cf0f..98ad1990, task-set file contents excluded), output gl2-review.md. Suites at 98ad1990 running (s13-suites.sh incl. server vitest).
- Trial proof on B13 (rerun with the trial root env): a v4 train task from the reserve (web-only), drop = v4's 91 paths, base B13: A no revert → guard ok, judge passes; B reverted → guard ok, judge fails. Console scratch s13/proof-b13.out.
- Suites at 98ad1990: runner 838/838, guard 319/319, bench+outcomes 100/100, server+web tsc 0, server vitest 5158 passed / 0 failed (247 files). Browser: api-evolve-population.mjs all pass (the saturated note now "+2"), api-evolve-strategy.mjs (DATA_MODE=api) all pass; server/.env symlink unlinked after.
- Go-live 2 review (gl2-review.md): spec ✅; ruling on the committed calibration sound; Critical 0, Important 1 (I1: the F1 started-member test no longer puts a budget in play at 80/320), Minor 8. Ready: no until I1.
- Fix round 1 (implementer resumed, gl2-fix-brief.md): I1 + M1 (comment + 165-min tick test), M3 (calibrate CLI at the file's own bars), M4 (helper keyed on B12), M5 (stale texts), M7 (committed-file loadOldSets test).
- Parked with ruling: M2 (weekly setting min 60 < the re-judge reserve 80: a member can never start at 60–79) — live is weekly 0; next step raises the minimum or documents it — cost if wrong: a user who sets 60–79 gets no re-judge. M6 (cycleReserveMin 70 vs v4's ~105-minute worst cycle) — record for the 8-run check; a started cycle is never cut; live weekly 0. M8 (T() fixture ids share the real id shape) — later cleanup; no real data disclosed. STATE.md text → the step close.
- Fix round 1 done: 923f9904 (runner 841/841, +3 tests; I1 proven to bite by a temporary started-ignore that failed 4 budget tests, reverted). Scoped re-review dispatched (sonnet) → gl2-fix-rereview.md. Merged evolve/main 71ae469a (M-296, M-297 kept, web-only empty-state fixes, read) → faa3f88e; web tsc 0.
- Scoped re-review (gl2-fix-rereview.md): I1, M1, M3, M4, M5, M7 all ADDRESSED (I1 mutation-checked: 4 tests fail without the `started` return); no new Critical/Important. Ready for go-live 2: Yes.
- Final at faa3f88e: runner 841/841, bench+outcomes 100/100 (server unchanged since 98ad1990's vitest 5158/0; agent merges web-only, web tsc 0).
- Go-live 2 staged: agent repo refs/heads/evolve-step13 = faa3f88ebbad0cf15fc5b24a26257dd86d360314; B13 present; live 71ae469a an ancestor; last live change M-297 has its outcome (kept); runner not paused, mid-tick; old tmux golive13b to be killed by the line.
- Go-live 2 DONE: faa3f88e installed and live (exit 0, 2026-12-05T19:47Z; blue slot, image faa3f88ebbad-20261205T193608Z, checks 5159). Population: bench base B13 0619ffed3662 (task set v4, 16 train); judge "+1 … +3 passes after run 2, under +1.5 refused; +2 passes after run 3"; re-judge 0.0 of 320; pool on B13 empty; M not set (one-off not done). The B12 cycle in flight was stopped by golive's pause ("no decision"). Runner resumed; M-298 filed first.
- 8-run check (2026-12-06 05:29Z): 8 complete train runs on B13 (2 aa, 3 seed, 3 cycle). Binding calibration → /root/axion-controller/step13/cal-b13.json. Measured (check 6): constant train tasks 5 of 16 (target ≤3, missed); disagreement same-strategy 37.5% over 1 pair only, cross 34.5% over 27 pairs, luck-only 30.3%; run-total variance 1.61 vs luck-only 2.42; minutesPerTask 1.644. All five sets meet boundsMet; none meets powerMet on both shapes: (a) +0.15 46.8%/45.5%, (b) 39.8%/38.7%, (c) 32.3/29.9, (d) 31.0/28.1, (e) 50.8%/47.2%. (a) on B13: −0.15 1.0/0.5%, same 11.5/9.1% at 34.6/33.9 min, +0.30 84.3/86.1%. chooseBars → index 0 (a) ≠ installed (b).
- Ruling: third go-live with set (a), per S13-R5 ("a different set → a third go-live") — (a) is the first set meeting every error bound and has more power than (b) on B13 — cost if wrong: one more go-live; check 5 still FAILS on power (46.8/45.5 < 50) and is reported so. (e) came closest (aa 50.8) but misses rejudged power; the chooser rule (fixed before data) does not pick it: note for the next step. The three cycle decisions on B13 were made at (b) and are not reopened.
- Check 4: the one-off on v4 = 145.7 engineer-min (aa 50.6 + seed 95.1 incl. holdout) ≤ 180: PASS. Check 7: M-298..M-302, M-304, M-305 live and measured kept (outcomes.jsonl) since go-live 2: PASS (so far).
- Merged evolve/main ce1f8ea1 (M-298..M-305, read: web-only stale-empty states) → 7464bff8. Controller changes (uncommitted): SEQUENTIAL=(a), EVOLVE_SEQUENTIAL mirror, calibration.json = B13's. Runner: 10 of 841 fail as expected → implementer dispatched with gl3-bars-brief.md (sonnet).
- Implementer done: c7fea075 (bars (a) + B13 calibration.json + tests follow; runner 841/841; web+server tsc 0). DONE_WITH_CONCERNS: (1) a broad git grep printed fragments of bench task text into the implementer's own tool output (nothing written anywhere) — noted, no artifact; (2) GOOD in calibrate.test.ts types the committed sorted rates (same pattern as B12's; calibration.json's sorted rates are an allowed exception); (3) exit-bound pins = sim output at (a) on B13; (4) "third run decides" refused case is a third under, not a sixth (no sixth reachable with that subset).
- Go-live 3 review dispatched (sonnet): gl3-review-package.md (7464bff8..c7fea075, calibration.json contents excluded) → gl3-review.md. Suites (s13-suites.sh incl. server vitest) running in parallel. Drafts: web/docs/evolve/step13-report.md and step13-evidence/exit-check.md (placeholders @@…@@ for go-live 3).
- Go-live 3 review (gl3-review.md, sonnet): spec ✅; Critical 0, Important 0, Minor 5 (no change needed); mutation-checked (SEQUENTIAL pass2/pass3 mutated → boundary tests fail); tree clean after. Ready: Yes.
- Ruling: calibrate.test.ts's GOOD keeps a typed copy of calibration.json's sorted rates (no ids), as in step 12 for B12 — it is the design's one allowed exception, copied, and no id or task maps to it — cost if wrong: one test to make structural later.
- Suites at c7fea075: runner 841/841, guard 319/319, bench+outcomes 100/100, server+web tsc 0, server vitest 5158 passed / 0 failed (247 files). Browser (api-e2e lane): api-evolve-population.mjs all pass (saturated note "+1.67"), DATA_MODE=api api-evolve-strategy.mjs all pass; server/.env symlink unlinked after.
- Go-live 3 staged: agent repo refs/heads/evolve-step13 = c7fea075f8379be64cef40f70f7c7e2221ceab32; live ce1f8ea1 an ancestor; evolve/main = ce1f8ea1 (merged); last live change M-305 kept; runner active, in a cycle's repeat run (golive will stop it: no decision); old tmux golive13c to be killed by the line.
- Go-live 3, first try (c7fea075, owner ran it ~16:04 local): exit 3 at step 2 (live d9a1f01d not an ancestor: M-306..M-312 went live 06:18–14:34Z), nothing changed, runner untouched. Merged evolve/main d9a1f01d (M-306..M-312 all kept, read: web-only loading/stale states) → 32c80e9d; web tsc 0 (server unchanged since c7fea075's vitest). Re-staged evolve-step13 = 32c80e9d22f87aafc41c3f3a81a9f4f4a9f2b39b; live an ancestor; old tmux golive13d.
- Correction (my error, told the owner): bench weekly 0 means "no limit" (S9), not off; cycles do judge children (v36–v38 on B13). My earlier step 14 sketch ("turn the weekly budget on") was wrong.
- Go-live 3 DONE: 32c80e9d installed and live (exit 0, 2026-12-06 15:23Z; green slot, image 32c80e9d22f8-20261206T151205Z, checks 5159). Population: base B13, v4; judge "+1 … +2.5 passes after run 2, under +1.5 refused; +1.67 passes after run 3"; re-judge 0 of 320; pool v1 (active), v36, v37, v38, v40. Runner resumed.
- Step close: step13-report.md, step13-evidence/exit-check.md, STATE.md (step 13 section), ledger archive (briefs, reports, reviews; no review packages or diffs). Scrubber (scratch s13/scrubcheck13.ts): 0 lines in the step's docs after rewording one archived report line that named two fixture ids of the real id shape (M8); STATE.md's 9 hits are pre-existing in older sections (same count at a3887f0e).
