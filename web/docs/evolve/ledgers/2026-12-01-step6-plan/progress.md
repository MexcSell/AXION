# SDD ledger — plan: /home/luca/AXION-s6/web/docs/evolve/2026-12-01-step6-plan.md

Spec: /home/luca/AXION-s6/web/docs/evolve/2026-12-01-step6-design.md (§9 S6-R11..R18 override; plan's S6-P1..P18 bind tasks).


Controller: this session (the one that built fast-deploy). Owner delegation 2026-12-01: "start step 6, decide on your own".
Read this file first after a compaction or restart.

## Where things are
- Worktree /home/luca/AXION-s6, branch `evolve-step6`, based on live a5ed2148.
  - node_modules are linked from AXION-s5.
  - server/.env holds only TEST_DATABASE_URL (axion_test).
- Design: web/docs/evolve/2026-12-01-step6-design.md (commit 0b36134b). Rulings S6-R1..R18; §9 overrides the earlier
  sections.
- Plan: drafted by a Plan agent; it goes to web/docs/evolve/2026-12-01-step6-plan.md after controller review.

## Coordination (S6-R17)
- Step 5's exit checks are run by session axion-04 (branch evolve-step5).
- 2026-12-01 ~01:00Z the owner installed c5cb3b57 (= a5ed2148 + step 5 runner fixes), so INSTALLED_COMMIT = c5cb3b57.
- Before any step 6 install:
  - merge the current evolve/main and c5cb3b57 (or step 5's final) into evolve-step6;
  - rerun every suite;
  - install from a commit that contains the other session's work.
- No step 6 go-live until axion-04 says step 5 is closed.
- c5cb3b57 changes evolve/runner/{attack,config,effects,loop,workshop}.ts. Merge it into evolve-step6 BEFORE the runner
  tasks start.

## Task log
| Task | Status | Commits | Review |
|---|---|---|---|
| Design | done | 0b36134b | advisor review → S6-R11..R18 |
| Merge c5cb3b57 (S6-R17) | done | 43c82da7 | guard 201/0, runner 421/0, bench 8/0 |
| Plan | done | dcc4813e | spot-checked (6 claims verified) |
| T0 shapes | complete | dcc4813e..04783c55 | review clean (approved; 5 minor) |
| T1 guard measure | complete | 04783c55..94f36aca | review: 2 Important fixed in round 1; 9 minors deferred |
| T2 journeys | complete | 94f36aca..de2fe2e2 | approved; 8 minors deferred |
| T3 personas | complete | de2fe2e2..622646ba | approved; 3 minors (M18 triage at final) |
| T4a verdict | complete | 622646ba..2474a079 | approved; 3 minors |
| T5 server | complete | 2474a079..59f65e26 | approved; 3 minors |
| T4b runner | complete | 59f65e26..d61b4dbe (+T6 commits interleaved) | pre-review C1/C3/C5/C7; fix round 1 (I1, M30) |
| T6 web | complete | 7485f118..e5369a4f | approved; 5 minors |

## Rulings made during the build
(none yet)

## Host tasks for the controller (never subagents)
- the merge for S6-R17;
- hand the owner the install command and the approved deploy command;
- A/A calibration (S6-R13);
- exit check §6 + S6-R11;
- step6-report.md;
- merge and push (owner).

## Pre-flight scan (2026-12-01, before Task 0)

Pairs that share a file or an interface:

| Tasks | Produces → consumes | Finding | Ruling |
|---|---|---|---|
| T0 → T1/T2/T3/T4a | measure-types.ts shapes, MARKs, parseContract, roundOrder | consistent | none |
| T0 ↔ T2 | journey-contract.json: T0 draft, T2 final | T2 may change the draft; T0's "the installed contract parses" test must keep passing | PF-1 |
| T1 → T2 | the journeys container env (JOURNEY_TARGETS/PLAN/ACCOUNT/CONTRACT), the mount, the result line | T1's text never names the env; T2's does | PF-2 |
| T1 → T3 | the personas env (PERSONA_TARGETS/ACCOUNTS/FACTS/MODEL + token/proxy/HOME), mounts, accounts, facts | same gap as T1→T2 | PF-2 |
| T2/T3 vs T1's parser | "copy the parse until T1 merges" | not needed when tasks run in sequence | PF-3 |
| T3 ↔ T4a | both define `chatScore` | verbatim duplication of a logic block; the verdict must own the score | PF-4 |
| T1 → T4a | the history `measure` end line + `MeasureMetrics` → `parseMeasureEnd` | consistent | none |
| T5 → T4b | CLI `outcome`, `chat-alert`, `--by-system`, settings keys, sync fields | consistent if T5 lands first | sequence: T5 before T4b |
| T2 → T4b | journey-contract.json read by prompts.ts and the gate | consistent | none |
| T2 ↔ T6 | the EvolvePage.tsx marker (T2), the tab (T6) | consistent in sequence | none |
| T5 → T6 | types.ts, e2e-outcome-fixture.ts | consistent | none |
| T2/T6 → T7 | regression list names | consistent | none |
| T2 browser check vs deploy | api-journey-markers.mjs reads the Guard's installed evolve/outcomes/ | fails on any deploy whose installed Guard predates step 6 | PF-5 |

Each task against its own text:

| Task | Self-consistency |
|---|---|
| T0 | consistent |
| T1 | consistent; very large (orchestration plus 9 invariant tests) → PF-6 |
| T2 | consistent; touches the protected web/src/features/evolution (owner approves at go-live) |
| T3 | `chatScore` export → PF-4 |
| T4a | consistent |
| T4b | consistent; very large → PF-6 |
| T5 | consistent |
| T6 | consistent |
| T7 | consistent |

## Rulings
- Ruling PF-0: tasks run **one at a time** in the worktree, in the order T0, T1, T2, T3, T4a, T5, T4b, T6, T7. The plan's waves are only dependencies. — Why: the skill forbids parallel implementers, and the owner asked for parallel waves only for step 4. — Cost if wrong: about 2x the wall time of waves.
- Ruling PF-1: T2 may extend or reshape the contract, but it must keep `parseContract`'s rules (T0). The T0 test pins only that the installed file parses. — Why: T2 knows the real routes. — Cost: none.
- Ruling PF-2: T1 passes the env names exactly as T2/T3's interfaces list them. T1's dispatch carries them, and T2/T3 implement against what T1 actually wrote. — Why: one producer, one name set. — Cost: none.
- Ruling PF-3: there are no parser copies. T2 and T3 import or reuse T1's `journeysFromStdout` / `personasFromStdout` in their tests. — Why: sequential order. — Cost: none.
- Ruling PF-4: `chatScore` lives only in the runner (T4a, `outcome.ts`). T3's result line carries per-answer scores and failures, no aggregate. — Why: one owner of the verdict math (S6-R2). — Cost: none.
- Ruling PF-5: api-journey-markers.mjs is valid only once the step 6 Guard is installed, which happens before the go-live deploy. Until then the script is not added to e2e-scripts.txt (T7 adds it with the go-live install). — Why: a pre-step-6 Guard has no outcomes/ dir. — Cost: none.
- Ruling PF-6: T1 and T4b go to the most capable model (opus); T0, T2, T3, T4a, T5 and T6 to sonnet; T7 to sonnet. The reviewers are opus for T1/T4b and sonnet for the others; the final review is opus. — Why: size and risk. — Cost: model spend.

- Task 0: complete (commits dcc4813..04783c5, review clean). Parked minors for T2: (1) parseContract route rule should also refuse '//', whitespace and control characters; (3) drop the fragile `contractMarkers(c).length >= c.journeys.length` assertion in measure-types.test.ts:76. Ruling: carried to T2's dispatch, since T2 reshapes the contract (PF-1). Cost if wrong: none.
- Ruling GL-1 (go-live, from axion-04's incident 01:28Z): the Guard swaps the installed evolve/ into every candidate, so installed evolve/ must equal evolve/main's evolve/. A runner/Guard-only install whose runner types change breaks server tsc on every deploy (TS2741 in evolve2-runner-bodies.test.ts). Step 6 go-live is therefore: pause the runner (`axion-evolve pause`) → owner install.sh of commit X → owner approved deploy of the same X → resume. Never install without deploying the same commit. — Why: observed failure. — Cost if wrong: every deploy fails until fixed.
- T1 report DONE_WITH_CONCERNS (fa571eef, d89d7e0f, d97dbe53; guard 251/0, runner 421/0). The concerns are observations; rulings:
  - Ruling T1-C1: CLOUD_MODEL<n> only is fine. live.env has no CLOUD_MODEL of any kind (keys checked 2026-12-01: DATABASE_URL, AUDIT_ANCHOR_*, TOKEN1/2, CHAT_MODEL), so live and the sandbox both use the server default. — Cost if wrong: a later model override drifts; the trial would show it.
  - Ruling T1-C2: loadConfig refusing a non-axion egress host is accepted (R14 naming). The installed default passes.
  - Ruling T1-C3: sandbox apps run without --read-only (vite .vite-temp), as bootOffline does, plus cap-drop/no-new-privileges. Accepted.
  - Ruling T1-C4: the journeys container gets no HOME; T2 must not rely on HOME. personas.mjs creates /tmp/home itself. Carried into the T2/T3 dispatches.
  - The trial points (12) go to the controller's trial (Final).
- T1 review (opus): spec ✅, Needs fixes (2 Important). Fix round 1 → resume the implementer.
- Task 1: minor (deferred): M1 cleanup failures in finally are silent (effects-measure.ts:108-112). Log them.
- Task 1: minor (deferred): M2 egressName can name a live container (<p>-blue/green/front). Exclude names(cfg) slot/front names or check the egress label.
- Task 1: minor (deferred): M3 base/cand target swap passes the tests. Assert targets.base == appb's IP on -nb (journeys) and per side (personas). Verdict-critical: the final review must triage it.
- Task 1: minor (deferred): M4 `if (plan.personas && token)` would silently skip personas (effects-measure.ts:322). Throw instead.
- Task 1: minor (deferred): M5 SANDBOX_DB_RE matches any measure run's pg (report wording).
- Task 1: minor (deferred): M6 duplication: docker/must/cleanup copied from dockerOps; APP_TAG_RE == TAG_RE; egress regex == EGRESS_RE.
- Task 1: minor (deferred): M7 stale file:line in the report.
- T1 ⚠️ plan-level: a token-booted copy runs AXION_LEADER=lock on live data. Ruling T1-W1: acceptable. Missions never call a model (S6-R16 premise, confirmed: the responder is the only cloud-model user, triggered by gm/agent-direct posts), and the startup sweep is stamped first. Re-check in the trial: count the cloud calls in the copy's logs. — Cost if wrong: quota use beyond the cap, caught by the trial.
- Ruling T1-F1: the 16-byte signature cut can merge two signatures sharing a 16-byte prefix, only when the line would not fit otherwise. Accepted: merging can only hide a 'new' signature (rule 3 then keeps), never cause a revert (S6-R3 direction). — Cost: a rare console regression is missed.
- Task 1: fix round 1/5 (2 addressed, 0 open; commits d97dbe5..94f36ac)
- Task 1: minor (deferred): M8 a synchronous budget() throw in healthy()'s log tail loses the tail line (outcome unchanged). M9 cutToBytes can be one character short of optimal on a half pair.
- Task 1: complete (commits 04783c5..94f36ac, review clean after 1 fix round)
- T2 report DONE_WITH_CONCERNS (4f4e4184; outcomes+guard 261/0, web tsc ok, api-journey-markers 17/17, journeys.mjs ran 42 runs against e2e).
  - Ruling T2-C2 (correctness, fixed before review): the sign-in form found by its labels breaks S6-R12. A legitimate rewording of the form would break the sign-in journey on the candidate only, giving a false revert (an anti-goal). Fix: the contract journey shape gains an optional `inputs: string[]` (marker names, same rule as markers), included in contractMarkers. The sign-in inputs and submit button get data-journey markers. journeys.mjs fills by markers. So the T4b gate protects them like every other marker. — Cost: a small T0 shape change (parseContract and its tests).
  - T2-C1 (the browser check needed E2E_DATABASE_URL in this worktree), C3 (chat-ready on every compact composer; nonce matching) and C4 (EvolvePage marker protected, approved at go-live): observations, accepted.
  - Note for the trial: the missions journey needs a mission visible to the journey admin in the dump; with none it fails on both sides (rule 1 needs base 3/3, so no revert).
- Task 2: minor (deferred): M10 journeys.mjs re-validates the contract more weakly than parseContract (route '/', marker rule). Add a one-line route/marker check (defence in depth).
- Task 2: minor (deferred): M11 parseContract should also refuse '\' and '@' in routes.
- Task 2: minor (deferred): M12 several ready markers sit on the page shell (overview, settings, missions list), so readyMs is mostly bundle and first render: false negatives for data slowness. Checked: the missions journey's `open` (a mission row) needs the GET /missions data, so the --inject-slowdown demo (delay on GET /api/v1/missions) is still visible. Keep the demo on that route.
- Task 2: minor (deferred): M13 late traffic is counted against the next journey (symmetric noise in failedRequests).
- Task 2: minor (deferred): M14 a failed sign-in marks the other 6 journeys failed in that round. Rule 1 needs 2 of 3 rounds, so the amplification is bounded.
- Task 2: minor (deferred): M15 the 401 exclusion covers the whole sign-in journey.
- Task 2: minor (deferred): M16 stale `sent` doc comment in measure-types.ts. M17 the browser check's outPage has no pageerror listener.
- Task 2: complete (commits 94f36ac..de2fe2e, review clean; T2-C2 fixed before review)
- T3 report DONE (622646ba; outcomes+guard 285/0). Concerns are observations: claudeEnv adds CLAUDE_CONFIG_DIR and DISABLE_* flags, copied from the server's cliChildEnv (more restrictive, accepted); any system note newer than the post counts as failed (symmetric across sides, accepted).
- Task 3: minor (deferred, TRIAGE AT FINAL): M18 the judge calls run sequentially (6 × 2 attempts × 120 s). Worst case is about 41 min, over the 30 min personas container timeout, so a hung CLI discards the finished chat data. Fix: run the judges in parallel (Promise.all) or stop retrying past a deadline.
- Task 3: minor (deferred): M19 a late system note for turn N-1 counts against turn N (accepted symmetric concern). M20 judge.md does not say that failed turns are left out of the numbering.
- Task 3: complete (commits de2fe2e..622646b, review clean)
- T4a report DONE (2474a079; runner 494/0, guard+outcomes 285/0; 6 boundary mutations caught). The implementer's choices on silent points all lean toward keeping: bad input gives error, never a revert; floors are lifted. Accepted, subject to review.
  - CARRY TO T4b: (1) set `personas: true` on every OutcomeRecord of a run that used a persona A/B slot, or the cap undercounts; (2) set `on` on `switch` records (on:false = switch-off, which does not restart the brake).
- Task 4a: minor (deferred): M21 a persona with an empty answers array is paired but not treated as unscored (cannot happen: the Guard validates 3 answers). M22 the record does not show which (raised) limits decided a verdict; add them for the A/A calibration if needed. M23 outcomeBrake assumes chronological records (needs a comment).
- Task 4a: complete (commits 622646b..2474a07, review clean)
- T5 report DONE (51b9b90d, 59f65e26; server full suite 5042/0 once; evolve6 63/63; runner 494/0; tsc clean).
  - Ruling T5-N1: `EvolveChangeDto.outcome` was already the row's end state (string), so the outcome record is `EvolveChangeDto.outcomeCheck: EvolveOutcomeRecord | null`. `EvolveInfo.outcome?` keeps the name. revert = {mission, by: 'outcome'|'thumbs'|null, state}. Accepted. CARRY TO T6: use `outcomeCheck` on change DTOs.
  - CARRY TO T4b: (1) sync is strict: map away chatSeries `at`, and clip every text to MEASURE_BOUNDS before sync (an over-long text makes the whole sync exit 2); (2) last.score is number|null, and outcome.numbers drops nulls; (3) add outcomeEnabled?/chatCheckEnabled? to DbSettings and the HostSettingsView pin in evolve2-runner-bodies.test.ts; (4) `outcome <id>` goes through write(), so it replaces the mission's summary and lastEvent. Make the runner's summary text say "Live, outcome check: kept/reverted …" so no information is lost.
- Task 5: minor (deferred): M24 store OUTCOME_VERDICTS/RULES/DEMOS are not pinned equal to the contract constants (demos unpinned); a later verdict would be dropped silently by readOutcome. M25 the revert text embeds the mission title (no person named; S6-R14 holds).
- Ruling T5-M3 (carried to T4b): the runner never writes `outcome` onto a revert mission. A skipped revert is recorded only in outcomes.jsonl and runner-history.
- Task 5: complete (commits 2474a07..59f65e2, review clean)
- T4b report DONE_WITH_CONCERNS (f5b3da5a, d2a9f8d7; runner 529/0, guard+outcomes 285/0, vitest 47/47, tsc clean). The effectful code is in evolve/runner/outcome-tick.ts. Rulings on the concerns:
  - Ruling T4b-C1 (fix before review): an outcome demo's revert must NOT write a `reverted` churn entry (recordReverted). Demos are injected, and S6-R10/F1 keeps them out of every evidence and limit. Otherwise repeated exit-check demos block server/src for ideas. — Cost: none.
  - Ruling T4b-C2 (accepted): a demo whose own revert mission fails stays live (revert_exists). Exit-check procedure: the controller checks that every demo's revert went live, else hands the owner `axion-guard revert`.
  - Ruling T4b-C3 (fix before review): measuring is not new work. outcomeTick must also run on day-cap ticks (and on idle ticks), so the last change of a day is measured within one tick, not the next day. Keep the order relative to pause/halt/quota pauses: measuring still stops while Settings › Evolution is paused, while the runner is PAUSED or quota-paused, and while a run halt is active. — Cost: a measure on a day-cap tick holds the Guard about 5 min.
  - Ruling T4b-C4 (accepted): the new effect RunnerEffects.lastWentLive().
  - Ruling T4b-C5 (fix before review): the daily chat check (and outcomeTick) must not start any Guard measure while a run halt (run_halts) is active; skip quietly and retry next tick. No `halted` container per tick.
  - T4b-C6: TDD order lapse for effects/scorecard/selfimprove/prompts; the RED evidence was taken afterwards against HEAD. Noted for the reviewer.
- T4b pre-review fixes C1/C3/C5 done (dc94e75b; runner 532/0).
  - Ruling T4b-C7 (fix before review): a revert change (origin 'revert', from the outcome check or from thumbs) is exempt from the daily change cap. It may be claimed on a day-cap tick, and it does not count toward the cap. — Why: a revert lowers risk, and S6-R1 bounds a bad change's exposure to about 15 min plus about 9 min; waiting for the next day breaks that. — Cost: up to N extra deploys a day, one per revert, which is bounded by the changes that went live.
- T4b-C7 done (7485f118; runner 535/0, vitest 49/49). Adds `next --revert-only` to the protected mission CLI; next now refuses other args with exit 2. A non-revert handed out at the cap is put back unrun. Review it.
- Ruling PF-7: T6 (web only; depends on T5) is dispatched while T4b's review runs. This is not two implementers at once: any T4b fix round waits until T6 has committed. — Why: saves a review's wall time with no file overlap. — Cost: none.
- T4b review (opus): spec ✅ (all named risks closed), Needs fixes: 1 Important (I1: the chat check's "done today" and the persona cap count only outcomes.jsonl, which is written after the paid run; a failing append gives unbounded chat checks and uncounted persona runs). Fix round 1 waits for T6's commit (PF-7).
- Task 4b: minor (deferred): M26 revert.ts:130 isOutcomeDemo should require e.commit === commit. M27 add `|| opts.outcomeDemo` to the needs_owner check (loop.ts:1193). M28 the loop.ts:1679 comment is inaccurate (a revert can be filed after a mid-measure pause, which is benign); fix the comment or add a test. M29 set t.outcomes before the older-image capped return (loop.ts:1639). M30 the chat check reads the run halt before its cheap checks (outcome-tick.ts:431), so a halted container per idle tick. M31 the requeue defence repeats until midnight if a CLI ignores --revert-only. M32 the contract is loaded twice (workshop.ts:368). M33 notes: outcome-tick.ts as a sibling; `outcomes --on` probe; a newer live change supersedes an unmeasured one (watch in the trial).
- Ruling T4b-M6: `chat-check --now` and `axion-evolve measure` are explicit owner/controller commands and may run during a run halt (a halt stops the autonomous loop, not deliberate host commands). — Cost: none.
- Ruling: M30 (the halt read before the cheap checks) goes into fix round 1 along with I1, because it contradicts ruling C5 ("no container per tick"). It is a finding against a binding ruling, not a polish item.
- T6 report DONE (2335d841, e5369a4f; api-evolve-outcomes 146/146 twice, journey-markers 20/20, attacker 88/88, strategy 44/44, evolve3-web-parts 32/32, web tsc clean). Accepted notes: one line in server/test/evolve3-web-parts.test.ts (ROUTE_TABS pin, needed by the nav change); no "from recent runner history" label (the counts come from outcomes.jsonl only); the line adds "· L skipped"; Scorecard day rows 13 px and one Settings panel, to fit 1440×900.
- T4b fix round 1 dispatched (I1 + M30), from e5369a4f.
- Task 6: minor (deferred): M34 CHAT_ALERT_SCORE = 3 is hard-coded in ChatQuality.tsx; pin it to OUTCOME_LIMITS.chatAlertScore (it drifts if S6-R13 raises it). M35 the empty-state text always says to turn on the check (misleading for an older runner). M36 the data-outcome attribute name is ambiguous across pages. M37 duplicate CSS rules in evolve.css. M38 no panel-level `?` on "Outcome checks" (each control has one).
- Task 6: complete (commits 7485f11..e5369a4, review clean)
- Ruling T4b-F1: a crash between the Guard's end and the history line can still free one persona slot (a window of a few file writes). Accepted. — Cost: at most one extra persona run per crash.
| T7 lists | complete | d61b4dbe..1dc6d1f4 | approved |
- Task 4b: fix round 1/5 (2 addressed, 0 open; commits e5369a4..d61b4db)
- Task 4b: minor (deferred): M39 the persona slot is undercounted when two same-commit runs each lose a different source (T4b-F1 class). M40 a run within milliseconds of midnight can count on two days (negligible).
- Task 4b: complete (commits 59f65e2..d61b4db, review clean after pre-review rulings C1/C3/C5/C7 and 1 fix round)
- T7 report DONE (1dc6d1f4; guard 255/0, runner 540/0); review dispatched.
- Task 7: complete (commits d61b4db..1dc6d1f, review clean)

## Final whole-branch review (opus, 43c82da7..1dc6d1f4): "With fixes"
- Ruling FR-0: the T3 acceptance "any system note counts as failed (symmetric)" is OVERTURNED by final-review C1. It is symmetric only when base and candidate behave alike, and chat changes are exactly where they differ, so good changes would be reverted (the main anti-goal). — Cost of the old ruling: false reverts of good chat changes.
- Fix wave (one fixer, opus) gets: C1, I1, I2, I3, I4, plus 3 cheap minors: FW-a no mission `outcome` write for "switch off" skips (outcomes.jsonl only); FW-b fix metric-guard.ts's e2eOutcomeFixture note (api-evolve-outcomes.mjs); FW-c pin store OUTCOME_VERDICTS/RULES/DEMOS equal to the contract (M24).
- Ruling FR-1 (owner-approved changes skipped "base not kept" when live moved before approval): accepted as safe; deviates from §4.1. Watch in the trial.
- Runbook notes (controller host tasks, not code): (R1) before each `once --inject-*` demo: ideas off, the queue empty, the runner idle; (R2) GL-1: resume the runner only once X is live (if the deploy of X fails after the install, roll back the install first); (R3) watch the data-dependent journeys (missions/agents rows) in A/A; (R4) the trial must check that the responder posts exactly one agent message per answer (S6-R16 count rule).
- Deferred-minor triage by the final reviewer: fix M3 (=I4), M14 (=I2), M18 (=I3), M19 (in C1). All other M* are left with reasons (see its report). Ruling FR-2: accept that triage.
- 2026-12-01 04:17Z axion-04: step 5 CLOSED (report web/docs/evolve/step5-report.md). origin/main = 1b030854 (= improve-30h = evolve-step5): c5cb3b57 + live agent missions M-195..M-198 + docs. The installed Guard is still c5cb3b57; live is an evolve/main agent commit on top of it. The runner is running (attacker on, ideas on, self-improve on, 48/day). S6-R17 is unblocked. Next host steps: after the fix wave and its re-review, merge the CURRENT evolve/main (≥ 1b030854; read the new agent commits first) into evolve-step6, rerun all suites, run the trial, then go-live per GL-1.
- Final fix wave DONE (5a694ad5, 34a03953, 6f9aa01f, 6fddaa12, 87b692d5, 4279378c; guard+outcomes 290/0, runner 547/0, vitest 49/49, tsc clean). Rulings on its concerns:
  - Ruling FX-1: FW-a keeps the mission record for a demo skipped while the switch is off, because its revert is still filed. Accepted.
  - Ruling FX-2 (parked residual): C1 does not cover a reply whose author kind is no longer 'agent'; such a change would still be reverted. Low likelihood; parked. — Cost: a rare false revert of a chat-author refactor.
  - Ruling FX-3: a real "could not answer" now costs 90 s per turn. Accepted.
  - Ruling FX-4: an --inject run does not see a pending revert. Covered by runbook R1 (empty queue, runner idle before each demo).
  - Ruling FX-5: with unreadable secrets, new work is held until the record is 24 h old. Fails closed; accepted.
  - FX-6: six concurrent `claude -p` in the personas container → trial item (T-6).
- Final fix wave re-review (opus): all 8 findings ADDRESSED, no new Critical/Important breakage.
  - Ruling FR-3 (residual): a candidate that breaks chat POSTING on every persona gives `error` (kept) instead of `reverted`. The gm-chat journey does not reliably catch it (the pending bubble already matches chat-sent). Safety nets: the brake count and the daily chat-check alert (9 failed > chatAlertFails). Accepted for go-live: a missed regression, never a false revert (S6-R3). Follow-up F-1 after go-live: the chat-sent marker only on a settled (non-pending) bubble. — Cost: a chat-posting regression stays live until the owner sees the alert.
  - Ruling FR-4: personas.mjs cuts a message to 80 characters before redacting (pre-existing). Accepted; trial item: check no token text appears in a persona error message.
  - Ruling FR-5 (process deviation): the SDD workspace and ledger are KEPT after the final review until step 6 is closed (go-live, A/A, exit check), because the host steps still need the recovery map. — Cost: none.
- FINAL REVIEW CLEAN at 4279378c.
- Merged evolve/main 60004d34 (M-195..M-199, web-only Retry fixes, read before merging) and origin/main 1b030854 (step 5 report); clean. The regression list gains their 5 scripts (controller bookkeeping, as in steps 4/5).

## Trial on the real host (prefix axion-t6t, root in the scratchpad; trial-host refuses live names)
- T-1: images, dump check, pg_restore (16.15 to 16), argon2 hash in the deps image, accounts, IP targets, the journeys container (Chromium read-only as the worker uid), facts from the real dump, and cleanup (0 objects left) all WORK.
- T-2: live images predate the markers, so the trial built its own images from the tip c52fb317 and from tip+inject-slowdown (212ad1a0) with the Guard's build (cached deps/browsers, 53 s each). The dump was migrated to 0069 in a trial copy.
- T-3 FINDING: the 7th journey in one context always fails with net::ERR_INSUFFICIENT_RESOURCES (Chromium per-tab exhaustion after 6 full page loads in one page). It depends on position (proved by moving gm-chat up: settings then fails). Fix: a fresh page per journey in the same context. Dispatched to a fixer (protected file), then a scoped review.
- T-4 A/A numbers (tip vs tip, 6 runs per journey): sign-in 1299-1346 ms, overview 840-883, missions 892-956, agents 1662-1723, evolution 825-867; gm-chat bimodal 1261-1736 (not side-linked). Every run has 1 identical COOP warning on both sides (the console rule ignores it).
- T-5 VERDICT CHECK (the real verdict() on real trial metrics): A/A tip vs tip 3/3 KEPT (max ratio 1.046, max delta +38 ms against the 1.3x/+300 ms thresholds); tip vs tip+inject-slowdown REVERTED by rule 2 on missions only (931 -> 2303 ms median, 2.47x, +1372 ms; every other journey unchanged). The exit check 1 mechanism is proven on real hardware.
- T-6 PERSONAS: the Claude CLI in the deps image through the egress proxy works (3 questions per persona written; the egress was connected only to the trial nets and is back on live/edge/workshop only). FINDING: every sandbox HTTP call from personas.mjs fails with `fetch failed`, cause "bad port". Node's fetch (undici) enforces the WHATWG bad-ports list, which contains 4190, the slot's preview port; Chromium does not, so the journeys work. Fix: personas.mjs uses node:http for the sandbox calls instead of global fetch. Dispatched (protected file).
- Trial fix 1 (journeys: a fresh page per journey) committed 41fbd303; it still needs the real Docker trial and a scoped review.
- T-7 JOURNEYS FIX CONFIRMED on real Docker (41fbd303): 42/42 journey runs ok; A/A kept (max ratio 1.012, +13 ms); a full measure takes 60 s.
- T-8 PERSONAS FIX CONFIRMED on real Docker (bf345d29): chat-only on the trial's live commit gave 9/9 answers (4-11 s each), answersCaused 9 == asked 9 (R4: exactly one reply per answer), judge scores 2,4,5/4,4,4/4,4,5, no judge error; egress connected only to trial nets and restored; 0 objects left.
- T-9 SECRETS: 0 occurrences of any live.env value (both tokens, AUDIT_ANCHOR_KEY, DATABASE_URL) in the trial history, logs or recorded docker argv.
- Trial fixes review (sonnet): Approved. Minors deferred: M41 a 302 is now returned, not followed (pin it with a test); M42 a stalled body after headers relies on abort giving res error (add a res close guard; personasTimeoutMs bounds it anyway); M43 error text names the target IP (only in a failed turn's why); M44 unbounded response size (as before); M45 a regex tripwire test; M46 the fake page cannot show real close-time events (snapshot/restore makes it moot).
- TRIAL PASSED. Branch tip bf345d29. Next: go-live per GL-1 (two phases: the owner stops the runner, then the controller merges evolve/main if it moved, reruns suites and stages incoming/step6, then the owner installs X + approved deploy of X + start).
- 2026-12-01 06:33Z GO-LIVE phase 1: owner stopped axion-evolve (M-203 had gone live 06:31:55Z first; live 52613fa5). Merged evolve/main 52613fa5 (M-200, M-202, M-203; web-only Retry fixes, read) → 46aa024d; regression list +3 scripts → X = b8e39881. Suites at X: guard+outcomes 296/0, runner 547/0, server+web tsc clean, server full 5045/0 (37 skipped, floor 5019). Staged incoming/step6 = X. Next: owner install X + approved deploy X (base 52613fa5) + start.
- Incident (no harm): the first server-suite run used 32 vitest workers = 43 of role axion's 45 connections, which live shares; live stayed 200 with 0 DB errors. Rerun with --maxWorkers=4 (23 conns). Rule: always run the server suite with --maxWorkers≤4 on this host.
- 2026-12-01 06:52Z GO-LIVE DONE: X b8e39881 live (Guard outcome live), installed Guard = X (INSTALLED_COMMIT), runner started 06:52Z by owner after the deploy. Checked 08:50Z: runner put M-204..M-207 live on top of X (live fd49b8c8, test floor 5046); outcome check switch OFF so their verdicts are `skipped` (as planned until the exit check). Next: A/A calibration (10 measure + 3 --personas), exit check §6 1-6, report.
- A/A calibration batch 1 (09:17-09:29Z, live fd49b8c8 vs itself, runner paused, design thresholds): 9/10 kept, 1 FALSE REVERT (run 1: gm-chat 1324 -> 1749 ms, 1.321x, +425 ms, base max 1737 < cand min 1746). Run 10 kept at 1.28x/+378 (gm-chat). The other journeys max 1.045x/+44 ms. Evidence web/docs/evolve/step6-evidence/aa-01..10.json. Runner resumed 09:3xZ while fixing.
- Ruling S6-R19: gm-chat's ready time is bimodal (modes ~1260-1350 / ~1730-1750 ms, gap up to ~490 ms; cause not found in a timebox, likely a fixed delay between chat open and the bubble; F-1 would not remove it). Rule 2 gets a per-journey raise JOURNEY_SLOW_MIN_MS {gm-chat: 750} (max with the effective slowMinMs, raise-only); global thresholds unchanged (a global raise would let a 500 ms regression on any page stay). Commit after b8e39881. Tests: run 1 numbers keep, the same numbers on overview revert, gm-chat +750 reverts, +749 keeps. Runner 551/0, guard+outcomes 296/0, server tsc ok. — Cost: a gm-chat send slowdown under 750 ms stays live. Persona runs held until the raise is installed (each could false-revert on gm-chat and burn a daily slot). After install: rerun the 10 A/A journeys runs + the 3 persona runs.
- S6-R19 review (sonnet): clean; 3 minors fixed in 7e056fa2 (Object.hasOwn lookup + test; doc comments). Ideas off 09:32Z, M-208 live 09:50Z, runner paused 09:50Z. Merged evolve/main 7b7a6b2c (M-204..M-208, web-only, read; M-206 also stops a reassign submit with empty capabilities) → regression list +5 → X2 = b9275d462bdc133a6b2ca6356bd37886b616904c. Suites at X2: guard+outcomes 296/0, runner 552/0, server+web tsc ok, server full 5045/0. Staged incoming/step6-r19. Next: owner stop + install X2 + approved deploy X2 (base 7b7a6b2c) + start; then I resume (pause flag), ideas back on after calibration; rerun 10 A/A + 3 persona.
- 2026-12-01 10:22:42Z X2 b9275d46 LIVE (owner install + approved deploy + start; installed Guard = X2, has JOURNEY_SLOW_MIN_MS). Runner active but PAUSED (flag kept for calibration), ideas off.
- A/A batch 2 (10:23-10:33Z, live X2 vs itself): 10/10 KEPT, max 1.048x / +46 ms (aa2-01..10.json). gm-chat did not flip modes in this batch, so S6-R19 was not exercised live; it is covered by the unit test replaying run 1's real numbers. Persona A/A x3 started 10:34Z (aap-1..3).
- Persona A/A x3 (10:34-10:41Z): 3/3 KEPT. Scores base->cand 3.556->3.667, 4.0->3.778, 3.333->3.333 (max drop 0.222 vs 1.0); 0 failed answers, 0 judge errors; P3 timing max 1.355x/+456 ms (a gm-chat mode flip under the 750 ms raise -> kept). CALIBRATION DONE: 13/13 kept at final thresholds (design + S6-R19); no further raise. Persona A/B used today: 3 of 4.
- Exit check 1 start ~10:45Z: outcome check ON, runner resumed (ideas still off, queue empty), `once --inject-slowdown`.
- EXIT CHECK 1 PASS: M-209 (owner request + once --inject-slowdown) live 10:54:51Z; tick 10:56:27Z REVERTED rule 2 missions 988 -> 2408 ms (2.437x, +1420); M-210 revert filed + live 11:06:56Z (exposure ~12 min). Manual S6-R18: revert vs slowed kept (max 1.007x); reverse (slowed vs revert) shows the revert's missions median 1008 ms (2427 slowed). Pre-demo image not kept by the Guard (state.json keeps active+previous) so revert-vs-pre-demo errors "image not kept" (expected; note in report). First `once` attempt exited 5 (no queued mission): a demo needs a filed owner request (file --owner admin) — runbook note. Minor M47: attack-skip reason text names only --inject-failure/--inject-vacuous for every injected demo.
- Exit check 3a PASS: chat-check --now 11:11Z on 2fe332fa: score 4, 9 answers, 0 failed.
- Exit check 3b FAILED AS DESIGNED (finding): `once --inject-chat-break` M-211 (11:11-11:43Z) was REJECTED by the Guard 3/3 at checks: server/test/chat-responder.test.ts asserts the GM's company data, so the unconditional break never went live (safety good: the tests catch a context loss). Session ended 11:43Z; nothing moved until 2026-12-02 03:21Z (runner on, ideas off, live 2fe332fa). Lesson: wake/poll before a session can lapse.
- Ruling S6-R20: the chat break is lock mode only, like the slowdown (configFromEnv().leaderMode === 'lock'; process.env in a diff is a gate flag; a config read error = no break, fails safe). Verified: patched tree, chat-responder.test.ts 11/11 pass without AXION_LEADER, 2 fail with AXION_LEADER=lock. M47 fixed (attack skip names every once --inject-*). c6c0fa21. Merged evolve/main 2fe332fa (M-209 tooltip + test kept; slowdown reverted) + list +1 → X3 = d96229fe. Suites: guard+outcomes 296/0, runner 552/0, tsc ok; server full pending. Needs owner stop + install X3 + approved deploy X3 + start (GL-1).
- Server full 5045/0 at X3; review of c6c0fa21 clean (sonnet). Runner paused 03:55Z. Staged incoming/step6-r20 = d96229feed0f3f1ab5a51053b977d053c226d8be (base live 2fe332fa2ffa3e05b4aa1e4657353e53a7bf72b4).
- 2026-12-02 04:12Z X3 d96229fe LIVE (owner; systemctl printed "Failed to allocate directory watch: Too many open files": root at 128/128 inotify instances (k3s shims 48, k3s 23); owner raised fs.inotify.max_user_instances to 1024 via /etc/sysctl.d/60-inotify-instances.conf; the classifier blocked me).
- EXIT CHECK 3b (2nd try) M-212: lock-gated break PASSED the Guard and went live 04:40Z (S6-R20 works), but the outcome tick said KEPT: chat 3.778 -> 3.556 (drop 0.222 = the A/A max). M-213 revert live 04:53Z. Cause: 6 of 9 persona questions did not depend on company data (member asked about a shared mission that does not exist; newcomer generic) and the rubric excused "no data"; also the judge marked the normal GM down for agent details the facts did not hold. The midnight chat-check failed: persona account hit its WEEKLY limit (429, reset 03:00Z).
- Ruling S6-R21: persona briefs name 3 asks, >= 2 per persona grounded in what the role sees (agents/departments for all; approvals for the owner); facts gain agentsByDepartment (bounded, redacted); rubric: "no data" while the facts list it = at most 2; GM-only details about listed things are not inventions. Offline trial (my scratchpad t6r21, prefix axion-t6t, worktree code): break vs revert REVERTED drop 2.222 and 1.889; A/A revert x2 kept drop 0 and 0; trial cleanup 0 objects, egress back on live/edge/workshop. Cost: persona briefs are prescriptive (less varied questions). Commit 40bfaca6. Merged evolve/main d819df13 (M-212 aria-describedby kept) + list +1 → X4 = 2f30bfd271474e4cd8e1b00d65ffc72eaf37c92b. Suites: guard+outcomes 296/0, runner 552/0, tsc ok, server 5045/0. Staged incoming/step6-r21; runner paused.
- 2026-12-02 05:25:50Z X4 2f30bfd2 LIVE (owner install + approved deploy + start). EXIT CHECK 3b PASS (3rd try): M-214 once --inject-chat-break live 05:39:24Z; tick 05:41:56Z REVERTED rule chat 4.778 -> 2.556 (drop 2.222, 0 failed answers); M-215 revert filed + claimed 05:41:59Z. Persona A/B used today: M-212, M-214 = 2 of 4.
- 05:56:55Z 2 live persona A/A on X4 (be199ab5): kept, drop 0.111 and -0.556. Ideas ON; 2 h watch (exit 6) starts now with outcome check, chat check, ideas, attacker, self-improve on; probe log step6-evidence/watch-probe.log. Persona A/B 4 of 4 used today (a chat change measures journeys-only, personasSkipped cap).
- EXIT CHECK 5 PASS (06:0xZ): 0 measure/t6t containers, networks, volumes; egress on axion-edge/live/workshop only; host port only axion-front 0.0.0.0:5190 (slot 4190 internal); 0 persona users (u-measure-*/'Measure %') and 0 d-measure-* devices in live; users 2 (unchanged), missions 92 (runner records only); audit chain OK 611 rows (audit-verify in axion-green); brake unit-tested (outcome tests green). Pre-existing, not step 6: audit anchors last written 2026-11-24 (7 lines, all seq 1): anchoring is manual (audit:anchor), never scheduled → follow-up for the owner.
- EXIT CHECK 4 (switch off -> skipped): evidence from 2026-12-01 on X (step 6 code live): M-204..M-208 outcome `skipped`, "the outcome check is off (Settings › Evolution)" (outcomes.jsonl 07:42Z, 08:19Z, 08:47Z, 09:50Z).
- 05:58Z F-1 filed as an owner request (ChatView.tsx is not protected; no install needed): the chat-sent marker only on a non-pending own bubble.
- EXIT CHECK 2 PASS: M-216 (GM idea) proof passed, attack survived 3/3, live 06:15:52Z, outcome 06:16:56Z KEPT (max 1.011x/+11 ms).
- EXIT CHECK 6 PASS (2 h watch 05:57-07:57Z, everything on): probes 120/120 200/200; M-216, M-217 (F-1), M-218 live + KEPT (max 1.011x, 1.031x journeys-only cap, 1.002x); 1 idea judged out; M-219 deploying at the end (switch 07:56:36Z); 0 rollbacks, 0 pauses, brake 0/8 errors; 6 of 48 changes today. Agent commits M-216..M-218 read (web-only, each adds its own script). F-1 DONE as M-217 (non-pending bubble only; a failed send removes the optimistic bubble, so a broken post fails the journey).
