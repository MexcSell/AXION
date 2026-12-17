Task 1: minor (deferred): 4 site-route refusal of F2/plan/stop/F3 select/F6 phased has no route test → Task 2 adds route cases.
Task 1: minor (deferred): 5 interim placeholders lack "interim, Task N replaces" comments (steps.ts:100, StepRules.tsx:145/:70, StepTimeline.tsx:60).
Task 1: minor (deferred): 6 81-char rejection samples now fail on key not length (evolve15-step-cli.test.ts:278, effects.test.ts:1994) → use `reason`.
Task 1: minor (deferred): 7 no "stored" parse form (frozen-or-pinned) → carried to Tasks 4 and 8 dispatches.
Task 1: minor (deferred): 8 `verdict` in string allow-list unused (plan-mandated test). Ruling: keep — harmless fixed key, plan text names it — cost: one unused key.
Task 1: minor (deferred): 9 parseTail builds select with trainSize 0 then overwrites; schema 1 cast claims currentSet.
Task 1: minor (deferred): 10 host copy lacks STEP_PLAN_MARKS / STEP_WAITING_ON → carried to Task 8 dispatch.
Task 6: minor (deferred): stale v6-candidate.json from an earlier attempt survives a later non-shipping attempt (select.ts:457-464) — rm when !ships.
Task 6: minor (deferred): an id in both pool and current set (reserve pool) lands in chosen and kept; dedupe (select.ts:352, :458).
Task 6: minor (deferred): use SEQUENTIAL instead of BAR_SETS[0] (select.ts:336).
Task 6: minor (deferred): refusal test asserts refused only, not the pool reason (select.test.ts:72); pool reader is lenient {tasks:[{id}]} not parseTaskSet.
Task 7: minor (deferred): f3 rename-after-stored can leave calibration.json.tmp if rename throws (rm tmp in finally unconditionally).
Task 7: minor (deferred): resultText bounded by STEP_EVENTS_MAX 500 events (comment/caveat).
Task 7: minor (deferred): Decision sentence for ships:false asserts the power reason; prefer neutral.
Task 7: minor (deferred): ssh:// and user@ https origins write no github-repo.
Task 9: minor (deferred): `stopped` local state leaks across steps / stuck after refused stop (StepPhases.tsx:858-862; add key={step.number}).
Task 9: minor (deferred): "Needs you" chip/attention not gated by owner (StepPhases.tsx:865, :898).
Task 9: minor (deferred): script lacks promoted-admin 403 checks on owner routes; Edit-draft form not in grabText.
Task 9: minor (deferred): dead CONFIRM.freeze branch; stepHash.ts now unimported (protected path; keep as hash copy for the copies test?).
Task 9: minor (deferred): StepForm copies contract-private OTHER_RANGES (export them); hard-coded hsl attention colour (use var(--warn)).
Task 9: note (load-bearing for exit check 2): the script stubs the Steps API with page.route; real-server persistence of draft_rules and the owner routes is proven by Task 2's DB tests and Task 10's rehearsal on the real stack.
- Note (T3 c5): command.ts type narrowings around rules.rules (lines ~120-167) for AnyStepRules → carried to Task 8.
- Note (T3 c6): store.ts edited for items 9/10 (outside brief file list) — accepted, it is where the counts live.
Task 3: minor (deferred, triage in final review — boundary-relevant): step-file does not require the step frozen, the phase in the frozen plan, or refuse F2 after the pin (evolve-missions.ts:1233-1253).
Task 3: minor (deferred): planSummary does not require mark for fn plan (NULL key) — Ruling already: Task 8 writes ready with phase+attempt; Task 8 also always writes mark.
Task 3: minor (deferred): step-freeze answers rules_final where step_closed is meant (pinned then closed) (:1134).
Task 2: minor (deferred): M-1 two statements one line steps.ts:448; M-2 /pool pin/ regex too broad steps.ts:399; M-3 no-rules checked before state (400 vs 409) steps.ts:242-245; M-4 endStep `by` unused; M-7 plannedOf falls back to draft plan for a schema 1 top version; M-8 readSteps N+1 queries.
- Note (T4 c1): BenchRunOptions.step is the stamp; pool run uses fx.stepPool(o.step.number) + pool:{fileSha256, base}.
Task 2: minor (deferred): exercised.ts:10-11 stop/close exemption reasons cite the precondition; honest reason is the runner's phase ordering — reword.
Task 4: minor (deferred, fix wave — boundary): screen.ts step() picks source 'pool' from state.poolFile presence, not from rules build pool; derive from g.build or refuse (else a broken invariant falls to step 14 reserve path).
Task 4: minor (deferred): pass the pin g.build.poolFileSha256 into run options, not the read sha.
Task 4: minor (deferred): schema 2 rules parsing in neither form throw out of screeningStep (selfimprove.ts:855); casts in stepView/readStepPool; double validation; resolvePool/checkPool `root` dual meaning; nested-ternary assertion in screen.test.ts; build-tasks --out silently ignored with --qualified-only.
Task 5: minor (deferred): `left` reads 0 when the docker list failed (Task 8 reads cleanupOk; or emit -1); cap left-out count in start event not a build event; committed-set parse strict for unrelated tasks*/reserve* files.
Task 5: minor (deferred): group guard `if (!pid)` → Number.isInteger(pid) && pid > 1; deadline path end event left:0 (cleanupOk false authoritative); a docker client may outlive 300 s after the end event (harmless).
Task 2: minor (deferred): closed step's `controller` waitingOn never clears after go-live 2 (steps.ts:160-161).
Task 2: minor (deferred → Task 10 / fix wave): web/scripts/api-evolve-steps.mjs stubs write at/reason/waitingOn null for drafts (contract drift; owner-freeze branch unexercised).
- Note (T8 m4, for Task 10 + final review): a request for a phase outside the frozen plan is refused without a failed mark (plan.ts:417); the tick's F1 freeze accepts schema 2; the tick runs unphased F6 result in process.
Task 8: minor (deferred): plan.ts:340 NaN date compare errs to "the build's end" (make NaN → stop wins); plan.ts:230 refusal-failure log repeats; no held-stop / equal-time test case.
- Note (T10 M4): the rehearsal's fresh {...fx} per tick bypasses the quiet memo; cadence not rehearsed — state in exit check 2 evidence.
