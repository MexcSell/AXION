# SDD ledger — plan: /home/luca/AXION-s16/web/docs/evolve/2026-12-11-step16-plan.md

Spec: /home/luca/AXION-s16/web/docs/evolve/2026-12-11-step16-design.md (S16-R1..R12). Worktree /home/luca/AXION-s16, branch evolve-step16.
Controller notes: /home/luca/AXION-s16/.superpowers/step16-controller-notes.md.

Task 0: complete (controller, ae065096: fixtures step15-select.json + step15-rules.json, hash 72c9cbc6 checked).

## Pre-flight scan

| Pair / task | Shared file or interface | Finding |
|---|---|---|
| T1 → T2, T3, T8, T9 | contract types, parse forms, request params | consistent; T1 lands first (wave 1) |
| T1, T3 | evolve/runner/stepcli.ts | different waves (1, 2): no clash |
| T2, T3 | server: steps.ts store vs evolve-missions.ts CLI; close semantics (item 12) | CLI has its own SQL (step 15 pattern). Ruling A |
| T2 → T9 | routes as specified in T2 | T9 codes against the spec'd routes in parallel; its browser script runs after T2 merges (controller) |
| T3, T4 | evolve/runner/effects.ts | different waves (2, 3): no clash |
| T4 → T5 | build-tasks `--qualified-only`, `reserve.ts --pool` argv | T5 builds the argv from the interface and fakes the child in tests; parallel OK |
| T4, T5, T8 | rules.ts `PINNED` (T4 lists plan.ts, unit.ts which T8/T5 create) | conflict + pins of files that do not exist yet. Ruling B |
| T6, T7 | f3-calibrate.ts (T6 dispatch, T7 calibration path), same wave | conflict. Ruling C |
| T6 → T8 | selectPhase | T8 calls it in process |
| T7 | config.ts, install.sh | only T7 touches them |
| T8, T10 | tick.ts / tick.test.ts / separation.test.ts | sequential (T10 after T8) |
| T1 self | tests vs code | consistent |
| T2 self | route list vs contract STEP_REQUEST_FNS | consistent (site route refuses F2/plan/stop) |
| T3 self | step-state additions vs T8 consumer (`planRequests`, `ended`, `frozenAt`) | consistent after the plan fix (frozenAt added) |
| T4 self | PINNED edit | moved by Ruling B |
| T5 self | unit argv, trial root, f2 --step | consistent |
| T6 self | f3-calibrate dispatch | removed by Ruling C |
| T7 self | F6 result sections, githubRepo | consistent |
| T8 self | one action per tick vs list of 7 | consistent |
| T9 self | needs e2e stack for Step 3 | controller provides |
| T10 self | rehearse.ts never installed | consistent |

- Ruling A: Task 3's `step-close` CLI refuses pending/claimed requests with the same fixed reason `the step ended` and refuses close before `ready` only via the route (the CLI is the controller's path and keeps step 15's behaviour plus the request refusal) — why: CLI and server have separate SQL by design (step 15) — cost if wrong: one CLI tweak.
- Ruling B: every new `PINNED` entry (build-tasks.ts, reserve.ts, f2-build.ts, unit.ts, plan.ts, f6-release.ts) is added by Task 8, when all files exist; Task 4 adds no PINNED entry — why: avoids a three-way edit of one line and pins of missing files — cost if wrong: none (Task 8's tests cover codePins on the full list).
- Ruling C: Task 6 adds no CLI dispatch in f3-calibrate.ts; Task 8's tick calls `selectPhase` in process. A manual CLI form for select is not needed (the plan files it) — why: removes the T6/T7 same-file clash — cost if wrong: a later `step run F3 --select` form, a few lines.
- Ruling D (process): parallel wave tasks run in their own worktrees (/home/luca/AXION-s16-t<N>, branch s16-t<N> from evolve-step16 HEAD), as in step 15; the controller reviews each and merges into evolve-step16 in task order — why: the skill forbids parallel implementers in one tree; separate trees remove that conflict and step 15 ran this way — cost if wrong: merge conflicts the controller resolves.
- Ruling E (process): server DB tests are run by the controller (plan Global Constraints); implementers write them.

## Progress
Task 1: dispatched (base ae065096, sonnet)
Task 1: implementer DONE_WITH_CONCERNS e57c756a (interim fail-closed guards for later tasks; summary string-key allow-list also on read). Controller DB run: 112/113 (evolve15-steps PUT deep-equal on DTO, 4 new fields). Live step 15 string summary keys (from, from12, phase, rulesSha256, sha12, stage, state, to12, version) all in the allow-list.
- Ruling: strict summary check on read accepted — live data passes, and every future write goes through the same check — cost if wrong: an event with an unlisted string key reads empty (server) / throws (runner); a list addition fixes it.
Task 1: review dispatched (opus).
Task 1 review (opus): Needs fixes — I1 evolve15-steps PUT deep-equal red; I2 screen.ts interim guard fails open to step 14's reserve path for schema 2 (and a pinned v2 throws in the frozen parse); I3 F1 parses rules only in `frozen` form, contradicting S16-R2 for schema 2 reserve pools.
- Ruling (I3): F1's schema 2 rules parse in the `draft` form (both copies), schema 1 in `frozen` — why: S16-R2 says the site never sends a reserve pool's hash; the tick fills it in — cost if wrong: none for build pools (forms identical).
Task 1: minor (deferred): 4 site-route refusal of F2/plan/stop/F3 select/F6 phased has no route test → Task 2 adds route cases.
Task 1: minor (deferred): 5 interim placeholders lack "interim, Task N replaces" comments (steps.ts:100, StepRules.tsx:145/:70, StepTimeline.tsx:60).
Task 1: minor (deferred): 6 81-char rejection samples now fail on key not length (evolve15-step-cli.test.ts:278, effects.test.ts:1994) → use `reason`.
Task 1: minor (deferred): 7 no "stored" parse form (frozen-or-pinned) → carried to Tasks 4 and 8 dispatches.
Task 1: minor (deferred): 8 `verdict` in string allow-list unused (plan-mandated test). Ruling: keep — harmless fixed key, plan text names it — cost: one unused key.
Task 1: minor (deferred): 9 parseTail builds select with trainSize 0 then overwrites; schema 1 cast claims currentSet.
Task 1: minor (deferred): 10 host copy lacks STEP_PLAN_MARKS / STEP_WAITING_ON → carried to Task 8 dispatch.
Task 1: fix round 1/5 (implementer 67653333; controller DB run 90/90); scoped re-review dispatched (sonnet)
Task 1: fix round 1/5 (3 addressed, 0 open; commits e57c756a..67653333)
Task 1: complete (commits ae065096..67653333, review clean)
Wave 2 worktrees /home/luca/AXION-s16-t{2,3,9} from 67653333
Wave 2 dispatched (base 67653333, sonnet each): Task 2 in AXION-s16-t2 (deferred Task 1 minor 4 assigned), Task 3 in AXION-s16-t3 (minor 6 assigned; Ruling A), Task 9 in AXION-s16-t9 (minor 5 web placeholders assigned). Merge order after reviews: 2, 3, 9.
Tasks 6 and 7 dispatched early (independent of 2/3; base 67653333; worktrees AXION-s16-t6/t7; sonnet). Ruling: start wave-3 tasks without Task 2/3 dependencies now — saves wall time, no shared files with wave 2 (T7 config.ts/install.sh/f6/f3 only; T6 select.ts only) — cost if wrong: a rebase at merge. Tasks 4 and 5 wait for Task 3 (step-state frozenAt, ended).
Task 6: implementer DONE d71045d2 (fixture reproduced: 3/1/9, 0.19848/0.17657, ships false); review dispatched (sonnet). Note: implementer read build-pool ids from <step dir>/tasks.json (spec: pool.json) — left to the review.
Task 6 review (sonnet): Needs fixes — I1 build pool read from tasks.json not pool.json (test masks it). Fix round 1 sent to the implementer.
Task 6: minor (deferred): stale v6-candidate.json from an earlier attempt survives a later non-shipping attempt (select.ts:457-464) — rm when !ships.
Task 6: minor (deferred): an id in both pool and current set (reserve pool) lands in chosen and kept; dedupe (select.ts:352, :458).
Task 6: minor (deferred): use SEQUENTIAL instead of BAR_SETS[0] (select.ts:336).
Task 6: fix round 1/5 (1 addressed, 0 open; commits d71045d2..9e4b88aa)
Task 6: minor (deferred): refusal test asserts refused only, not the pool reason (select.test.ts:72); pool reader is lenient {tasks:[{id}]} not parseTaskSet.
Task 6: complete (commits 67653333..9e4b88aa on s16-t6, review clean) — merge after wave 2 (order 2, 3, 9, then 6, 7).
Task 7: implementer DONE_WITH_CONCERNS c988cbf4; review dispatched (sonnet)
Task 7 review (sonnet): Approved, 0 Critical/Important.
Task 7: minor (deferred): f3 rename-after-stored can leave calibration.json.tmp if rename throws (rm tmp in finally unconditionally).
Task 7: minor (deferred): resultText bounded by STEP_EVENTS_MAX 500 events (comment/caveat).
Task 7: minor (deferred): Decision sentence for ships:false asserts the power reason; prefer neutral.
Task 7: minor (deferred): ssh:// and user@ https origins write no github-repo.
Task 7: note: install.sh, install-lib.sh, f3-calibrate.ts are protected/pinned → go-live is protected anyway (owner line); pins re-derive at step 16's freeze.
Task 7: complete (commits 67653333..c988cbf4 on s16-t7, review clean)
Task 9: implementer DONE_WITH_CONCERNS 8bb53ded, f5b28a4a (tsc 0, vite build ok, script syntax ok; script not run — needs Task 2 + e2e stack).
- Ruling (T9 c3): the attention badge on the Evolve page toolbar, the Steps tab and the step list meets S16-R8's "Evolution tab and Steps tab"; a rail-nav badge is not required — why: the Evolve page is the Evolution surface — cost if wrong: one rail badge later.
- Ruling (T9 c2): freeze always sends {} and freezes stored draft rules (Task 2's table) — a draft without rules cannot be frozen; correct per S16-R2.
Task 9: review dispatched (sonnet).
Task 9 review (sonnet): Approved, 0 Critical/Important.
Task 9: minor (deferred): `stopped` local state leaks across steps / stuck after refused stop (StepPhases.tsx:858-862; add key={step.number}).
Task 9: minor (deferred): "Needs you" chip/attention not gated by owner (StepPhases.tsx:865, :898).
Task 9: minor (deferred): script lacks promoted-admin 403 checks on owner routes; Edit-draft form not in grabText.
Task 9: minor (deferred): dead CONFIRM.freeze branch; stepHash.ts now unimported (protected path; keep as hash copy for the copies test?).
Task 9: minor (deferred): StepForm copies contract-private OTHER_RANGES (export them); hard-coded hsl attention colour (use var(--warn)).
Task 9: note (load-bearing for exit check 2): the script stubs the Steps API with page.route; real-server persistence of draft_rules and the owner routes is proven by Task 2's DB tests and Task 10's rehearsal on the real stack.
Task 9: complete (commits 67653333..f5b28a4a on s16-t9, review clean)
Task 3: implementer DONE_WITH_CONCERNS f2c22078 (runner 1051/1052; tsc 0; DB tests need Task 2's 0076: evolve16-step-cli, evolve15-step-cli, evolve15-step-events, evolve15-screen-counts, evolve13-screen, evolve2-runner-bodies).
- Ruling (T3 c4): the plan `ready` mark carries phase = the plan's last phase and its attempt, so the plan-events unique index makes it exactly-once — carried to Task 8.
- Ruling (T3 c1): step-freeze storing schema 2 in the frozen form is intended (Task 1's gate was interim).
- Note (T3 c5): command.ts type narrowings around rules.rules (lines ~120-167) for AnyStepRules → carried to Task 8.
- Note (T3 c6): store.ts edited for items 9/10 (outside brief file list) — accepted, it is where the counts live.
Task 3: review dispatched (opus: CLI + pin path is security-relevant).
Tasks 4 (sonnet) and 5 (opus: unit lifecycle + SIGTERM) dispatched early from 67653333 in AXION-s16-t4/t5, coding against Task 3's interface (frozenAt, stepState). Ruling: early start — cost if wrong: small rebase/type adjust at merge.
Task 2: implementer DONE_WITH_CONCERNS 67e7633c, 2c444375. Controller DB run (19 files): 307/308 — contracts/coverage.test.ts "every object array was filled and every nullable field was non-null" fails on 25 new StepDto fields (phases[], draftRules, waitingOn, phases[].reason/at, textMd/reason/golive on new routes).
- Ruling (T2 c2): freeze body `{}` (freezes draft_rules) or `{rules}` (step 15 amendment path, parsed in the frozen form, so no pin fields can pass) — keeps step 15 tests and amendments; the web always sends {} — cost if wrong: one route branch to drop.
- Accepted (T2): both-or-neither CHECK on phase/attempt (Task 3 sets both); retry build refused after the pin (matches S16-R2 "F2 refused once the pool is pinned"); ended step → waitingOn null, attention false.
Task 2: review dispatched (opus: migration + triggers).
Task 3 review (opus): Needs fixes — I1 evolve16-step-cli.test.ts:163-165 closed→abandoned violates 0075 state guard; idempotency claim unasserted. Fix round 1 sent (plus minor 6 fixture range → 9xx, same file area).
Task 3: minor (deferred, triage in final review — boundary-relevant): step-file does not require the step frozen, the phase in the frozen plan, or refuse F2 after the pin (evolve-missions.ts:1233-1253).
Task 3: minor (deferred): planSummary does not require mark for fn plan (NULL key) — Ruling already: Task 8 writes ready with phase+attempt; Task 8 also always writes mark.
Task 3: minor (deferred): step-freeze answers rules_final where step_closed is meant (pinned then closed) (:1134).
Task 3: minor → Task 8: command.ts:167 `step status` runs schema 1 checkPool on schema 2 (and :120/:125/:132 narrowings).
Task 3: minor → Task 8: tick refuses plan-era requests unclaimed (parsed/serve) — Task 8 must update before anything files.
- Ruling (T3 m7): item 10 also excluding stamped runs' seconds in step-13 mode is accepted — consistent with "step 13-mode counts exclude stamped runs" — cost: none.
Task 3: fix 232753f6; controller DB run on merged t2+t3 (scratch AXION-s16-m23 614e46c4): 11 files 190/190, server tsc 0. Re-review dispatched (haiku).
Task 3: fix round 1/5 (2 addressed, 0 open; commits f2c22078..232753f6)
Task 3: complete (commits 67653333..232753f6 on s16-t3, review clean)
Task 2 review (opus): Needs fixes — I-1 coverage.test.ts red (25 never-filled step fields; fixtures/exemptions). Fix round 1 sent.
- Ruling (T2 abandon): route refuses abandon with 409 while build runs; the web files stop first (design S16-R4 revised text) — code and brief agree; nothing to change.
Task 2: minor (deferred): M-1 two statements one line steps.ts:448; M-2 /pool pin/ regex too broad steps.ts:399; M-3 no-rules checked before state (400 vs 409) steps.ts:242-245; M-4 endStep `by` unused; M-7 plannedOf falls back to draft plan for a schema 1 top version; M-8 readSteps N+1 queries.
Task 2: handoff → Task 8: M-5 always write the failed mark at attempt n+1 when a phase request is refused (else Retry stays blocked); M-6 ready mark must carry phase+attempt (already ruled).
Task 2: fix edc397b3 (coverage seeds + 3 exemptions); controller run coverage+inventory+evolve16-steps 42/42. Scoped re-review dispatched (haiku).
Task 4: implementer DONE_WITH_CONCERNS bc95cc17 on s16-t4 (bench 87/87; runner 1061/1062 1 skip; tsc 0).
- Ruling (T4 c2): poolFileSha256 = SHA-256 of pool.json's bytes (design :214, and screening reads pool.json); design :221 "qualified file's bytes" is a slip; poolSha256 = sorted ids (same ids in both files) — carried to Task 8 (the pinner) — cost if wrong: one hash source to switch.
- Task 4 c3/c4 → Task 8: batchStatus reads step-state's stored rules (v2 after the pin); batch A capped → batchStatus('B') drops A's unscreened tasks but select pickA does not — Task 8 reconciles (select must use the same screened-only rule).
- Note (T4 c1): BenchRunOptions.step is the stamp; pool run uses fx.stepPool(o.step.number) + pool:{fileSha256, base}.
Task 4: review dispatched (sonnet).
Task 2 re-review (haiku): I-1 ADDRESSED; no new Critical/Important.
Task 2: minor (deferred): exercised.ts:10-11 stop/close exemption reasons cite the precondition; honest reason is the runner's phase ordering — reword.
Task 2: fix round 1/5 (1 addressed, 0 open; commits 2c444375..edc397b3)
Task 2: complete (commits 67653333..edc397b3 on s16-t2, review clean)
Task 4 review (sonnet): Approved, spec ✅, 0 Critical/Important.
Task 4: minor (deferred, fix wave — boundary): screen.ts step() picks source 'pool' from state.poolFile presence, not from rules build pool; derive from g.build or refuse (else a broken invariant falls to step 14 reserve path).
Task 4: minor (deferred): pass the pin g.build.poolFileSha256 into run options, not the read sha.
Task 4: minor (deferred): schema 2 rules parsing in neither form throw out of screeningStep (selfimprove.ts:855); casts in stepView/readStepPool; double validation; resolvePool/checkPool `root` dual meaning; nested-ternary assertion in screen.test.ts; build-tasks --out silently ignored with --qualified-only.
Task 4: complete (commits 67653333..bc95cc17 on s16-t4, review clean)
Merged into evolve-step16: s16-t2 d340890b, s16-t3 bd1bc5a2, s16-t9 6ef5b6d5, s16-t6 caa5811f, s16-t7 41f75568 (no file overlaps). server tsc 0, web tsc 0.
Merged runner suite: 21 files fail to load — ReferenceError BENCH_DROP_PATHS before init in bench/build-tasks.ts:457: import cycle from Task 6 select.ts:11 importing ../../bench/build-tasks.ts (already red on s16-t6 alone; Task 6's runs only covered select tests). Task 6 reopened: fix round 2/5 on evolve-step16 (fresh sonnet fixer; leaf module for seededOrder/SPLIT_SEED).
Task 5: implementer DONE_WITH_CONCERNS 9c6ced7f, d55bcf8c (runner 1072/1073, 1 skip).
- Accepted (T5 c1): busy check uses --state=active,activating,deactivating (only widens busy; covers the 300 s cleanup) — cost: none.
- Task 5 c3 → Task 8: read heartbeat only once the unit is active; stopBuildUnit blocks ≤300 s; trialLeftovers/removeTrialLeftovers/unitActive reject on no answer (not clean/gone); end event {ok, qualified, left, cleanupOk, stopped} with attempt; lock-held exit 1 with no event.
Task 5: review dispatched (opus).
Task 6: fix a28a43e4 on evolve-step16 (bench/seeded.ts leaf: SPLIT_SEED, prng, seededOrder; build-tasks re-exports; select.ts imports seeded.ts). runner 1068/1069 1 skip, bench 81/81, tsc 0, runner-imports/copies 13/13. Re-review dispatched (haiku).
Task 6 re-review (haiku): import cycle ADDRESSED; moved code verbatim; no new breakage.
Task 6: fix round 2/5 (1 addressed, 0 open; commits 41f75568..a28a43e4 on evolve-step16)
Task 6: complete (review clean, incl. fix a28a43e4)
Full server vitest on evolve-step16 a28a43e4 running (controller).
Task 5 review (opus): spec ✅, Needs fixes — I-1 stop does not reach build-tasks' grandchildren (Guard CLI, docker): sweep may run while they still create; left/cleanupOk can be wrong.
- Ruling (T5 m2): the final sweep's time budget joins fix round 1 (same stop path; systemd SIGKILL after TimeoutStopSec=300 would lose the end event) — cost: small.
- Ruling (T5 m4/m5): unitActive out-of-range throws; the below-floor fixture id gets an explicit absence assertion — same files, cheap.
Task 5: minor (deferred): `left` reads 0 when the docker list failed (Task 8 reads cleanupOk; or emit -1); cap left-out count in start event not a build event; committed-set parse strict for unrelated tasks*/reserve* files.
Task 5 → Task 8: an F2 unit that ends without an `end` event (usage error, not root, unreadable state, held lock) is a failed attempt; Task 8 owns 2-starts/UTC-day, leftover refusal, 15-min stale constant, the pin.
Task 5: fix round 1 sent to the implementer.
Full server vitest on evolve-step16 a28a43e4: 254 files pass, 3 fail (4 tests): c65-contracts "NO ALLOWLIST LINE" (Task 2 fix edc397b3 added 3 exercised.ts lines vs 7f31c94), c66-contracts UNEXERCISED_ALLOWED 16 > 14, c66-writability: POST /evolve/steps/:n/{close,retry,stop} unclassified in shared/contracts/src/metric-guard.ts. 5311 pass, 37 skipped.
- Ruling (T2 round 2): the allow-list guards are binding project rules (an allowlist may shrink, never grow); remove the 3 exercised.ts lines and make the fields honestly filled or the route's response not carry them; classify the 3 routes in metric-guard ROUTE_NO_INPUT like the step 15 lines — cost if wrong: none (guards unchanged).
- Ruling (T2 round 2): the implementer may run the named server DB test files itself this round (no parallel DB users now) — Ruling E relaxed for this fix only.
Task 2: reopened, fix round 2/5 sent to the implementer (on evolve-step16 in /home/luca/AXION-s16).
Task 5: fix d4401d41 (group kill, sweep deadline 250 s, unitActive throws, fixture id assertion); runner 1076/1077 1 skip. Re-review dispatched (sonnet).
Task 5 re-review (sonnet): I-1, m2, m4, m5 ADDRESSED; no new Critical/Important.
Task 5: minor (deferred): group guard `if (!pid)` → Number.isInteger(pid) && pid > 1; deadline path end event left:0 (cleanupOk false authoritative); a docker client may outlive 300 s after the end event (harmless).
Task 5: fix round 1/5 (4 addressed, 0 open; commits d55bcf8c..d4401d41)
Task 5: complete (commits 67653333..d4401d41 on s16-t5, review clean)
Merge of s16-t4, s16-t5 waits for Task 2 fix round 2 (its implementer works in /home/luca/AXION-s16).
Task 2: fix 05909eec (exercised.ts lines removed; metric-guard classes; StepPhaseDto at/reason optional; waitingOn runner/owner-freeze for drafts, controller on a closed step whose ready mark said so; step 906 fixture). 7 named files 94/94 + 9 related 142/142, tsc 0/0. Re-review dispatched (sonnet).
Task 2 re-review round 2 (sonnet): findings 1-3 ADDRESSED; waitingOn semantics judged true (runner for pending-scrub draft, owner-freeze for published draft, controller on a closed step only after a shipping select); no new Critical/Important.
Task 2: minor (deferred): closed step's `controller` waitingOn never clears after go-live 2 (steps.ts:160-161).
Task 2: minor (deferred → Task 10 / fix wave): web/scripts/api-evolve-steps.mjs stubs write at/reason/waitingOn null for drafts (contract drift; owner-freeze branch unexercised).
Task 2: fix round 2/5 (3 addressed, 0 open; commits a28a43e4..05909eec)
Task 2: complete (review clean, incl. 05909eec)
Merged s16-t4, s16-t5 into evolve-step16 → ed832c2a. Trial merge: runner 1115/1116 1 skip, bench 87/87, server tsc 0. Full server vitest running.
Task 8: dispatched (opus, agent a698592a685bb4311) in /home/luca/AXION-s16-t8 on s16-t8 from ed832c2a; handoff task-8-handoff.md (adds PINNED seeded.ts, trial.ts beyond Ruling B's list — they decide splits/order and the trial root).
Full server vitest on evolve-step16 ed832c2a: 257 files pass, 1 skipped; 5315 tests pass, 37 skipped, 0 fail.
Task 8: implementer DONE_WITH_CONCERNS acd57ed1, f5b05b6d, d36800c1 (runner 1146/1147 1 skip; bench 87/87; tsc 0; runner-imports/copies 13/13).
- Ruling (T8 c1): pin after an ok end even when cleanupOk is false, if the runner's own removal + re-listing is clean — the re-listing is direct evidence of a clean trial root; cleanupOk false only says F2's sweep did not finish — cost if wrong: one-line literal rule.
- Ruling (T8 c3): the 8 new PINNED entries refuse steps frozen with the old pins — no frozen open step exists (step 15 closed) — cost: none.
- Accepted (T8 c4/c5): separation.test.ts fake gains secrets; publish() fails closed (publishes nothing) when secrets are unreadable/empty — Task 10 rehearsal must provide secrets.
- T8 c2 (stale-claim skip widened to all plan claims and stop; no 1-h fallback) → review must judge whether any claimed plan request (incl. in-process F3 select / F6 result after a runner restart) can wait forever.
Task 8: controller DB run (7 files) 127/127. Review dispatched (opus).
Task 8 review (opus): spec ✅, Needs fixes — I-1 build() reads F2 events before asking systemd (plan.ts:360-361): an ok end landing between the two reads fails a successful build (proven by scratch test); same class in stop() (plan.ts:316-326).
- Ruling (T8 fold-in): minors 2 (busy check before claim, wait), 3 (answer `none` when nothing written), 5 (refuse phased/stop requests on draft or schema 1 with a fixed reason), 6 (end's qualified vs pinned count), 7 (stored reason must be in PLAN_REASONS) join fix round 1 — same file, unattended-run robustness — cost: small.
- Note (T8 m4, for Task 10 + final review): a request for a phase outside the frozen plan is refused without a failed mark (plan.ts:417); the tick's F1 freeze accepts schema 2; the tick runs unphased F6 result in process.
- Accepted (T8 c2): widened stale-claim skip — reviewer showed no claimed plan request waits forever (crash → restarted failed; unit never started → inactive → failed; stop bounded by systemd).
Task 8: fix round 1 sent to the implementer.
- Ruling (T10 early start): Task 10 starts now in /home/luca/AXION-s16-t10 on s16-t10 from Task 8 head d36800c1, coding against planTick's signature, while Task 8's fix round runs — saves wall time — cost if wrong: a small adjust at merge (merge order 8, then 10).
- Ruling (T10 stack): the rehearsal uses e2e DB axion_e2e27 and ports 5872/5873 (free; the live Guard's lanes use axion_e2e..e2e5) — cost: none.
- Task 10 also takes Task 2's deferred web-stub drift (api-evolve-steps.mjs at/reason/waitingOn null for drafts).
Task 10: dispatched (opus, agent a9d6bc9bf861fb1d4) in /home/luca/AXION-s16-t10 on s16-t10 from d36800c1.
Task 8: fix 92b7dfce (build asks systemd first; stop re-reads end after the unit is gone, ok end before the stop's filing keeps the build; buildUnitBusy before claim; none when nothing written; "the step has no frozen plan" refusal; qualified vs pool count; reason whitelist). runner 1151/1152 1 skip. Re-review dispatched (sonnet). Note: refusal texts live only in plan.ts (no server/web whitelist to extend).
Task 8 re-review (sonnet): I-1 (build, stop), m2, m3, m5, m6, m7 ADDRESSED; clocks: both times are DB now(); no new Critical/Important.
Task 8: minor (deferred): plan.ts:340 NaN date compare errs to "the build's end" (make NaN → stop wins); plan.ts:230 refusal-failure log repeats; no held-stop / equal-time test case.
Task 8: fix round 1/5 (6 addressed, 0 open; commits d36800c1..92b7dfce)
Task 8: complete (commits ed832c2a..92b7dfce on s16-t8, review clean)
Merged s16-t8 → fd2ebf14
Task 10: implementer DONE (concerns) a70c8198, 2ecedb85 on s16-t10 (merged s16-t8 at 16b31264). Rehearsal 39/39, api-evolve-steps 103/103 on axion_e2e27; runner 1156/1157 1 skip; bench 87/87; guard effects 61/61; tsc 0/0. Controller DB run: racing 5×2/2; 8 files 117/117.
- T10 c1: api-evolve-steps.mjs failed 1 of 6 runs (admin section after promotion: Steps list never appeared) — flake source unknown → controller checks the base script.
- T10 c2: tick.ts:1,12 still cite plain "R6" → fix wave.
Task 10: review dispatched (opus).
Controller: api-evolve-steps.mjs on base evolve-step16 fd2ebf14 (axion_e2e27), 6 runs: 0 pass — 5× "Admin (not the owner): the strip still says who the step waits for" (fixed by T10's 2ecedb85 + stub update), 1× timeout waiting for [data-new-step]. So the 1-in-6 timeout flake predates Task 10 (Task 9's script) → fix wave.
Task 10 review (opus): Needs fixes — I1 Retry never shown to recover (attempt 2 held+abandoned); I2 rehearse.ts root refusal bypassable by symlink/bind mount (resolve() not realpath; non-empty root not refused).
- Ruling (T10 fold-in): M1 (anchor qualified to pin poolCount; reword), M2 (assert trial root existed before removal), M3 (header comments), M5 (hands-off check covers requests and step B), M6 (blockedOnLock rejection handled), M7 (a failing pass in separation 3), item 1 tick.ts:1,12 "R6" wording (comment-only edit of tick.ts allowed), and the api-evolve-steps.mjs admin-section flake hardening (wait until /me reports admin before goto; dump on failure) join fix round 1 — cost: small.
- Note (T10 M4): the rehearsal's fresh {...fx} per tick bypasses the quiet memo; cadence not rehearsed — state in exit check 2 evidence.
Task 10: fix round 1 sent to the implementer.
Task 10: fix cf34cd44 + diag 079767f4 (Retry recovers on B, abandon on C; realpath + empty-root refusal; hands-off over requests by actor; failing pass in separation 3; tick.ts R6 wording; admin waits for /me). Rehearsal 54/54; api-evolve-steps 11/12 (run 2 failed, page flake on owner navigation, cause open, diag added); runner 1158/1159 1 skip; tsc 0/0. Controller: racing 5×2/2, evolve15-steps 32/32. Re-review dispatched (sonnet).
Task 10 re-review (sonnet): I1, I2 and folded items ADDRESSED; no new Critical/Important.
Task 10: minor (deferred): rehearse.ts main uses resolve(raw) not the checked realpath for P.root (TOCTOU, local attacker only; empty-root rule backs it); M1 mark-value anchor loose; api-evolve-steps flake 1/12 cause open (diag in place).
Task 10: fix round 1/5 (2 addressed + folded, 0 open; commits 2ecedb85..079767f4)
Task 10: complete (commits 16b31264..079767f4 on s16-t10, review clean)
Merged s16-t10 → 9104b874. All tasks complete.
Final whole-branch review dispatched (opus) on 31cbe1ad..9104b874 (prod diff + tests diff + minors list).
Final review (opus): With fixes — 0 Critical; I-1 build stuck "running" when its request was refused without a mark (no owner action left); I-2 select reads pool.json loosely, no pool/code-pin/rules-hash checks; I-3 an amendment mid-build pins the pool under rules it was not built from. Minors 1-9; deferred triage: only line 11 (= I-2) must-fix; pinned-file minors only after step 16 closes.
- Ruling (fix wave scope): I-1, I-2, I-3 plus, because pinned files cannot change between step 16's freeze and ready: M1 RuntimeMaxSec on the build unit, M2 stale f2.lock cleared when no unit is active, M8 transient pool read error waits instead of failing a batch, T4 m1 screen source derived from the rules (build pool never falls to reserve), T8 NaN date compare → stop wins; plus non-pinned M3 install.sh refuses while a build unit runs, M5 refused draft publish does not block the plan/stop, M6 page shows a filed Retry waiting (reason), M9 test that all PINNED files exist, T10 rehearse.ts uses the checked realpath — cost: one fix wave.
- Ruling (parked): M4 trial clone inside the tick (≤30 min block, once per attempt) — accepted for step 16 — cost: one tick's missions delayed per build attempt. M7 a second step's CLI freeze takes over governance — the controller will not freeze another step during step 16 (hands-off) — cost: none in practice. All other deferred minors: later, after step 16 closes.
Fix wave dispatched (opus) in worktree /home/luca/AXION-s16-fix on s16-fix from 9104b874.
Go-live prep: agent repo /srv/axion-evolve/repo.git evolve/main = 1384431f ([task], went live 17:12Z); 5 commits ([task]..[task], web Job Search, 8 files) not in evolve-step16 — merge right before staging (fetched as refs/remotes/agent/main).
Fix wave: DONE 0ec1b096..ede08aec (14 commits on s16-fix). runner 1171/1172 1 skip; bench 87/87; guard 321/321; server 14 files 209/209; tsc 0/0; rehearsal 54/54 + Steps 106/106.
- Ruling (FW c1): build unit RuntimeMaxSec 24 h (design silent; ~18 h worst case at 200 candidates from steps 12/15 pace; 12 h could burn all 3 attempts) — cost if wrong: a hung build occupies up to 24 h per attempt.
- Accepted (FW c2): page Abandon on a stuck build waits until the runner writes the failed mark; runner down → controller close (web not pinned, fixable later).
- Accepted (FW c3): I-3 protected at the route and CLI freeze (under the step row lock), no compare at the pin.
- Accepted (FW c4): M2 lock removal trusts systemd's "no build unit" — a hand-run F2 outside a unit is not a supported path.
- Go-live pre-check (FW c7 + final review rec 2/3): host smoke of the unit (step 9999 → usage exit 2, RuntimeMaxSec accepted, is-active → inactive); ≥16 complete v5 train runs on ca2daf17; /var/lib/axion-trial/15 removable.
Fix wave re-review dispatched (opus).
Pre-check (host smoke, controller): systemd-run --unit axion-smoke16 --collect --wait with KillMode=mixed, TimeoutStopSec=300, RuntimeMaxSec=86400, node from PATH → accepted; exit status 2 propagated ("exit-code"); is-active on the collected unit → stdout "inactive" rc 4; list-units axion-step*-f2-* → empty rc 0. node = /usr/local/bin/node on systemd's default PATH.
Fix-wave re-review (opus): all 13 findings ADDRESSED; 0 new Critical/Important; 4 Minor + 1 observation.
- Ruling (FW-R1, pinned plan.ts): Abandon accepted while a unit may run after an F2 request was ended outside the runner — accepted: during step 16 the controller files nothing outside the runner (exit check 4 hands-off), so the trigger cannot occur — cost if wrong: a build runs to RuntimeMaxSec and its trial root is removed under it (attempt lost, no data loss).
- Ruling (FW-R2, pinned screen.ts/plan.ts): a permanently unreadable pool.json (EACCES/EISDIR) waits without bound — accepted: root-only file, root cannot get EACCES; the controller watches step status daily — cost if wrong: screening stalls until noticed.
- Ruling (FW-obs, pinned plan.ts:414): a transient IO error at the pin read fails a finished build — accepted: local-disk read of a file just written; Retry recovers (1 of 3 attempts, 2 starts/day) — cost if wrong: one rebuild.
- FW minors 3 (stepcli.ts doc lacks build_started) and 4 (step-event plan mark not under the step row lock; controller-only race) → later, after step 16.
Final review: complete (fix wave 9104b874..ede08aec; residuals ruled).
Merged s16-fix and agent/main 1384431f → 385e0b59
Final suites on evolve-step16 385e0b59: runner 1171 pass/0 fail/1 skip; bench 87/87; guard 321/321; outcomes 41/41; egress 24/24; server tsc 0; web tsc 0. Server vitest and e2e (evolution scripts + rehearsal) running.
Final e2e on axion_e2e27 (api-auth-flow + rehearsal + 5 evolution scripts): exit 0, 533 PASS, 0 FAIL.
Final server vitest on 385e0b59: 257 files pass (1 skipped); 5321 tests pass, 37 skipped, 0 fail.
- Ruling (F4 scope): F4 needs an open (draft/frozen) step and none exists until after go-live 1, so the controller made the scope read by hand: agent range 665fb51c..1384431f, 5 commits ([task]..[task]), 8 files, all web (web/scripts demo-job-search-*.mjs ×5, JobSearch.tsx, jobs.ts, job-search.css), 0 protected paths — cost if wrong: none (F4 runs on the next agent range once step 16 exists).
Go-live 1 attempts golive16a (655a1c3a) and golive16c (8a29d418) both exit 3 at step 2: an agent change went live after staging ([task]..[task], then [task]). Runner paused 2026-12-12 01:51Z ("golive prep", owner-style pause, so golive leaves it alone).
2026-12-15: merged agent evolve/main b9d90868 ([task], 2 web files, conflict-free) → 55372e85; web tsc 0; staged to /srv/axion-evolve/repo.git refs/heads/evolve-step16 = 55372e85; live b9d90868 is an ancestor; guard idle; runner lock free. Owner line (tmux golive16d) appends `axion-evolve resume` because golive does not lift the prep pause.
2026-12-15 16:07Z go-live 1 (55372e85, tmux golive16d) exit 7: Guard rejected at checks, rolled back by itself; live b9d90868, runner reinstalled at live, paused (owner prep pause). Cause (reproduced in-image with `axion-guard test --tails`): web/scripts/api-evolve-step-rehearsal.mjs is a NEW direct child of web/scripts/, so the Guard runs it; the checks image's evolve/ is the Guard's INSTALLED copy and install.sh never installs rehearse.ts (S16-R9) → "Cannot find module /app/evolve/runner/steps/rehearse.ts" → step A never ready → Close disabled → TimeoutError at line 154 (510 s). Not load. Host runs 3×55/55 pass.
Fix 9bc22d9d: script moved to web/scripts/host/ (the Guard takes direct children only), paths fixed, throws right after a failed runner start (31 s, exit 1, verified by hiding rehearse.ts). Host run from new path 54/54 ALL PASS. api-evolve-steps.mjs in-image pass (46 s) on 55372e85. step16-rules.json base → 9bc22d9d (missionTo 406 unchanged). Staged 9bc22d9d; in-image pre-flight (auth-flow, steps script, changed server tests) running.
2026-12-15 ~19:00Z go-live 1 try 2 (9bc22d9d, tmux golive16e) exit 7: checks 5297 pass / 1 fail + server-typecheck: select.ts imports ../../bench/seeded.ts and images never hold evolve/bench (.dockerignore); reached via loop.ts → screen.ts → select.ts. My axion-guard test pre-flight missed it because it runs on the OLD installed evolve/. Browser checks all passed.
Fix 72dd04ca: steps/seeded.ts in the runner (same code), bench/seeded.ts re-exports, select.ts imports ./seeded.ts, PINNED + runner/steps/seeded.ts. Runner 1171/0/1 skip, bench 87/87. Faithful pre-flight = git archive of the candidate, minus rehearse.ts and .dockerignore paths: server tsc 0, web tsc 0, server vitest 5318 pass / 3 fail — all 3 setup artifacts (c65 needs git history; attacker/outcome need DB named exactly axion_e2e), all passed in the real deploy. Staged 72dd04ca; rules base → 72dd04ca.
2026-12-15 ~20:13Z go-live 1 try 3 (72dd04ca, tmux golive16f) exit 0: live 72dd04ca (green, checks 5322), installed = live, runner resumed by the owner line; runner at once claimed/deployed agent change 0dba256f.
20:1xZ step 16 created (published draft, scrubber changed 2 of 3 texts) from web/docs/evolve/2026-12-11-step16-design.md; golive recorded (--git-dir /home/luca/AXION-s16/.git).
20:20:36Z step 16 FROZEN by the controller (owner's delegate, S16-R12): rules v1 sha256 11d28e307884dd266e4d1b0d34de4d7b032ea5e18756e4d3827ddce995daab18; build pool base 72dd04ca, [task]..[task], excludeCommitted, max 200; 14 code pins ok. HANDS-OFF from here until ready (exit check 4): no `axion-evolve step` command on step 16 except `step status`; no requests/events by the controller.
2026-12-15 20:30:59Z build attempt 1 start; 20:31:02Z unit axion-step16-f2-1.service running (runner-set-up trial root /var/lib/axion-trial/16); no controller action since the freeze.
2026-12-15 ~22:00Z exit check 2 evidence: host rehearsal at live 72dd04ca (web/scripts/host/, axion_e2e27) 54/54 ALL PASS; output saved exit2-rehearsal-72dd04ca.txt. Review of the go-live fixes (55372e85..72dd04ca) dispatched.
Review (code-reviewer) of go-live fixes 55372e85..72dd04ca: no confirmed issues; seeded behaviour identical, no cycle, PINNED +1 ok (M9 test passes by construction), no remaining image-reachable bench/rehearse imports, rehearsal paths ok. Minor: finally's say('quit') may EPIPE after a dead runner (harmless, still non-zero) — later.
2026-12-15 22:49Z incident (controller-caused, recovered ~22:52Z): step 17's Task 4 implementer ran server vitest on axion_e2e27 with many workers; role "axion" (rolconnlimit 45, shared by live and the e2e DBs) hit its limit → runner "Evolution settings cannot be read" (fail-closed) and `step status` failed for a few minutes. Step 16 build unit unaffected (still running). Fix: vitest --maxWorkers=1 for all controller/agent test runs during step 16; watcher now alerts at ≥38 role connections.
2026-12-15 23:05:18Z F2 build attempt 1 done in its unit: 41 qualified (expectation 35–45); pool.json written; unit deactivated successfully (CPU 4m36s). Runner to mark done + pin v2 on its next tick.
2026-12-15T23:58:55Z build attempt 1 done; pool pinned as rules v2 (41 tasks), sha256 bbe606d43a4ab4203e56e9fde36f6fed65a749a3c5bc6251e4e1e916966accca; status "the file matches its pin", code pins ok. (Delay 23:05Z→23:58Z = runner busy with bench cycle + M-410; the step tick runs after a mission.) Next: batchA (plan files it).
2026-12-15T23:59:32Z batchA attempt 1: start (journal).
