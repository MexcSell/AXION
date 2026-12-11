# Task 10 review: the step tick, separation tests, controller additions (27aad191..5c65e7f8)

Reviewer: task reviewer (read-only; no DB, no vitest, no edits to code).
Ran: `cd evolve/runner && node --test --experimental-strip-types steps/tick.test.ts steps/separation.test.ts selfimprove.test.ts` → 166/166 pass.
Read: the brief, the controller notes, the global constraints, wave3-common, the report, progress.md rulings (T10 c1/c3/c6, R6, R9, T6, T8, T7),
the diff, and the code around it (tick.ts, selfimprove.ts populationTick/selfImproveTick, screen.ts screeningStep, f5-golive.ts, stepcli.ts
parseStepRequest, effects.ts step wrappers, evolve-missions.ts step-state/step-freeze/step-request/step-events, steps.ts routes, migration 0075,
evolve/golive.sh).

## Verdict 1: spec compliance ✅ (against the brief and the binding controller notes; ⚠️ items listed)

| Item | Status | Evidence |
|---|---|---|
| `stepTick(fx): Promise<'none'\|'served'\|'published'>` | ✅ | tick.ts:97 (an optional second `deps` parameter; `stepTick(fx)` reads the flag from config) |
| At most one action per tick (publish / serve oldest / F5 refresh) | ✅ | tick.ts:132-152; R9 refusals come first and do not count (controller note 1). See M7 for a refused publish that falls through |
| Publish a `pending-scrub` draft scrubbed | ✅ | tick.ts:155-167; scrubber fails → nothing published (fail closed), requests still served |
| Serve: re-validate with the host `parseStepRequest`, claim, run with in-process args, done/refused with a fixed reason | ✅ | tick.ts:170-203; validated before the claim and again on the claim's own row (tick.ts:188); args only from parsed values (tick.ts:194-196) |
| F5 every 10 min while golive is set | ✅ ⚠️ | tick.ts:146-151. ⚠️ The older ruling (T7, "each tick recomputes") said "while the newest go-live request is open"; the implementer followed the brief (deviation 4). Ruling T10 c6 assumes the 10-minute cadence, so I read the cadence as accepted. The controller should confirm |
| Wiring: after screening, before the re-judge, only with `steps: true` | ✅ | selfimprove.ts:846-850; the early returns also wait for `stepTickKnown` (selfimprove.ts:824, 827), which is needed. Otherwise a request waits behind the hour-long early returns |
| Tests: no steps → none and no call; draft published scrubbed; bad parameter → refused, nothing run; F5 ≤ once / 10 min | ✅ | tick.test.ts:103, 130, 156 (12 hostile cases: each is refused unclaimed, `ran` is empty, no freeze), 252 |
| Separation: 9xx through every writer (F2..F6, scope report, review, tick) leaves no id | ✅ | separation.test.ts:69-224. The ids really reach each writer's input: request texts and child outputs for F2, run ids for F3, a path, added lines, the design and the reviewer answer for F4, the gitDir and a session for F5, the title, an item and a failed check for F6, the design and a hostile base for the tick. Positive controls (`[task]`) on F4, F6 and the tick, plus a negative control on the checker |
| Separation: signals / strategy-evidence / idea-context SQL names no `evolve_step` table, pinned table lists | ✅ | separation.test.ts:247-269. The bodies are extracted from the source, each pinned list is asserted, and `!/evolve_step/` is checked over the code too. The runner-side check is at :271. Coverage gap: M8 |
| Note 1 (R9): `step-state` returns `claimed` {id, fn, claimedAt}; refuse > 1 h with the fixed reason; 61/59 min test; DB test | ✅ | evolve-missions.ts:1018-1029; tick.ts:124-129; tick.test.ts:240; server/test/evolve15-step-events.test.ts:34, 57. The controller ran the DB test (8 files, 112 passed) |
| Note 2: read-only `step-events` (+ wrapper + host type), capped 500, newest first, fixed refusals; DB test | ✅ | evolve-missions.ts:1005-1045: a parameterized select only, `limit $5` = 500, `order by at desc, id desc`, `no_such_step`, zod strict → exit 2; effects.ts stepEvents checks every row. No `outcome` field (ruling T10 c1, accepted). `firstAt` was added (deviation 2), which F6 needs |
| Note 2: F4 cap = max(events, ledger), fail closed on a read failure | ✅ | f4-review.ts:270-290 and chargeCall under the lock; tests f4-review.test.ts:217, 248. See M2 (the 500-row truncation) |
| Note 2: F6 `--since` defaults to the first event; the flag overrides | ✅ | f6-release.ts (live branch); f6-release.test.ts:157 |
| Note 3: an F2 request is refused "F2 runs from the command line only" | ✅ | tick.ts:183; tick.test.ts:174 |
| Note 5: the F3 summary has counts and no `rates`; F5's summary keys include `changed` | ✅ | separation.test.ts:112-114, 174 |
| Global: anti-gaming (fixed texts, 9xx fixtures), boundary, no migration, commit by path | ✅ | Every reason and log line is a constant, a step number, a function name, an exit code or a `[a-z_]` refusal word (tick.ts:46-66, 95) |
| Ruling T10 c6 (F5 tick refresh writes an event only on a difference) | ❌ (made after the implementation) | Not implemented: see I1 |

## Verdict 2: task quality — Needs fixes

Counts: **0 Critical, 2 Important, 10 Minor.**

### The focus questions, answered

- **The boundary holds.** A stored request is parsed with the host `parseStepRequest` before the claim, and again on the claim's own row. A `params.fn` key, or an fn that differs from the row's, is invalid (tick.ts:170-176, 184, 188).
  - Shas are 40 lowercase hex, so they can never be an option or a path. `n` is a ranged integer, and F1's rules pass `parseStepRules`, whose file names are constants and whose versions are ranged integers.
  - The id, the `requestedBy` and the rules go through the CLI only as JSON on stdin.
  - The DB adds a second layer: `fn` has a check constraint and `params` must be a jsonb object (0075:58-59). So no malformed row can poison `step-state` for the whole tick.
- **It never throws.** `stepTick` catches everything (tick.ts:98-110). `stepTickKnown` is pure. populationTick cannot be stopped by a failing step tick, because the catch path marks `none` for the quiet window.
  - Minor: the stale-claim loop is unguarded per claim (M3).
- **Exactly once.** The claim is a `for update` transition pending→claimed (evolve-missions.ts:1127-1137). A claim lost to a race runs nothing (tick.ts:186).
  - Serving is awaited inside the tick. The daemon and `self-improve --now` both hold runner.lock (cli.ts:445), so no second process can see this process's live claim. A claim by the current process is therefore never refused while it runs.
  - Holds by construction rather than by tracking: a run that completed but whose done-mark then failed is refused an hour later with the "restarted" reason (M4). That is at-most-once with a misleading reason, so it is acceptable.
- **F1 serving matches R6.** The tick runs resolvePool → the hash and count compared with the rules → checkPool → codePins(root of the installed tree) → stepFreeze with `by` = requestedBy. This is the same sequence as `axion-evolve step freeze` (command.ts:99-114). Only the owner's route files F1 (steps.ts:266-267, 291).
  - Minor: neither the tick nor step-freeze re-checks that `by` is still the first admin (M9).
- **step-events** is parameterized, read-only, capped at 500 and returns summaries only (no `text_md`). The wrapper rejects any extra key and checks every summary.
- **F4's cap** is `max(events, ledger)`, read once up front and again before each charge under the ledger lock. It fails closed on a read failure, with a `refused:'count'` event and exit 1.
  - Gap: more than 500 F4 events in one UTC day would undercount (M2).
- **The separation tests do pin the claim**, see the table above. Coverage gap: M8.
- **Concern "the 5-minute window and the extra CLI calls"** (report concern 0): acceptable. The loop polls every 30 s (config.ts:122) and already makes CLI calls on every idle tick, so about 8 more per 5 minutes is a modest increase.
  - The extra calls never stop, including when no step exists. M1 gives a cheap fix.
- **Concern "the tick behind every populationTick gate"** (report concern 2): a ruling is needed. See I2.
- **F5 event flood (ruling c6):** the code does **not** do it yet. See I1.
- **The other open concerns:**
  - The publish step writes no event: accept. step-publish writes an `evolve.step.publish` audit row (evolve-missions.ts:1097), and the design asks for no event.
  - The F2 screening refusal event is not driven through the separation test: accept. Its summary is the constant `{refused: 'pins'|'pool'|'rules'}` with `textMd: null` (screen.ts:319), so no input can reach it.
  - An F6 request from the site: already ruled (c3). The behaviour matches the ruling. M5 is an optional tidy-up.

### Important

**I1. Ruling T10 c6 is not implemented: the F5 refresh writes an event every 10 minutes.**
- **Where:** f5-golive.ts:266, `stepEvent` is unconditional. tick.ts:146-150 runs F5 with no way to suppress the write. tick.ts:149 also logs one line on every refresh.
- **Impact:** about 144 identical F5 events a day for as long as `golive` is set. That lasts until the step closes, not only while a go-live waits. The Steps tab shows the newest 200 events, so the F1 to F4 events scroll off within about a day and a half. The runner log grows by 144 lines a day as well.
- **Fix:**
  - Give F5 an internal option that is not an argv flag, so a request cannot set it. For example, `runWith(fx, args, out, err, io, { onlyOnDifference: true })`, exported as `refresh(fx)` for the tick. The tick's timed refresh uses it.
  - Request-driven F5 and CLI F5 always write.
  - Keep a digest of the last written event in `golive.state`: the summary without `changed`, plus the first 12 hex of the sha256 of the line. step-events returns no `text_md`, so the line text cannot be compared from the server. Alternatively, add a `line12` key to the summary; short hex is allowed.
  - Write when `changed === true` or the digest differs. Otherwise write nothing and log at most once a day.
  - Tests:
    - three identical refreshes → 1 event;
    - a moved triple → a new event with `changed: true`;
    - a check flipping → a new event;
    - a line letter change → a new event;
    - a request F5 with nothing changed → an event.

**I2. The step tick sits behind every gate, so owner actions can wait a day or never run. This needs a controller ruling.**
- **What gates it:** selfimprove.ts:648 (self-improvement off or the Settings pause), :660 (the 24-hour usage courtesy), :829 (the 24-hour cooling-off after a rollback), :830 (any bench stop), the one-off work, and every screening chunk (:844-845). The brief placed the call there, and the design says requests are "served in idle ticks, like screening". So this is not an implementer defect. Its consequences:
  - **Self-improvement off:** no draft is ever published (it stays "waiting" for its author), and no site freeze, F3 or F4 is ever served. Ruling R6 stated the freeze's cost as "up to one tick".
  - **After a rollback:** for 24 h there is no freeze, no publish and no F5 refresh. That is exactly when evolve/main tends to move (reverts get merged), and S15-R7 wants the line marked stale "as soon as" it moves.
  - **On batch A/B days:** screening takes the next tick after each chunk until its daily cap or the batch ends. Requests and the F5 refresh wait hours.
- **Why not Critical:** golive.sh itself refuses a staged-ref mismatch and a live commit that is not an ancestor (golive.sh:131, 240). A line that should be stale but is not costs a refused go-live attempt, not a bad deploy.
- **Recommended split:**
  - The light actions run early: R9 refusals, publish, F2/invalid refusals, the F1 freeze and the F5 refresh. These spend no bench time and no model quota. Run them, for example, as `stepTick(fx, { steps: true, only: 'light' })`:
    - from selfImproveTick before the switch, courtesy and cooling-off returns when `config.steps`; keep the Settings pause if the owner wants "pause" to cover them;
    - or, at the least, at the top of populationTick's idle path, before the cooling-off, the bench stop, the one-off work and screening.
  - F3, F4 and F6 stay in the current slot. F4's model call must keep the S7-R6 courtesy.
  - This also answers the idle-load concern: the early-return branch can call the light tick directly, for one `step-state` call per window instead of about 8.
- **If the controller keeps the current placement:** say it on the Steps tab ("requests are served when the runner is idle and self-improvement is on"), so a draft that never publishes is not a mystery.

### Minor

- **M1. The idle load never ends** (tick.ts:119, selfimprove.ts:824, 827). With `steps: true` and no step at all, the early returns open every 5 minutes for good. Fix: when step-state answers no step, keep the `none` for REJUDGE_QUIET_MS (1 h). Without a step nothing can be pending, and steps are created by the controller's CLI. With I2's split, this matters less.
- **M2. The F4 cap reads at most 500 rows** (f4-review.ts:273-276). More than 500 F4 events in one UTC day (scope, refusal and review events) would undercount the model events. That fails open only if the ledger is also lost. Fix: treat `r.events.length === STEP_EVENTS_MAX` as unreadable (return null, so the run refuses).
- **M3. The stale-claim loop is unguarded per claim** (tick.ts:124-129). A throw while refusing one stale claim aborts the whole tick each window: no publish, no serve, no F5. Fix: a try/catch per claim, with a fixed onceADay line.
- **M4. A failed done-mark gets the wrong reason** (tick.ts:179-182, 202). After a completed run whose done/refused mark fails (the CLI throws), the claim is refused an hour later with "the runner restarted while serving it". Fix: keep `{id, state, reason}` of a failed mark in the memo, retry it first on the next tick, and skip R9 for that id.
- **M5. An F6 request is claimed and run, only to exit 2** (tick.ts:194-200). Ruling c3 refuses it in effect. Optionally refuse it before the claim, as for F2, with a fixed reason ("F6 runs from the command line in this step"). This avoids a claim and a pointless call, and the reason reads better.
- **M6. A persistent publish refusal repeats every window** (tick.ts:163). It is logged on every window, and the step scrubber is rebuilt every 5 minutes. Fix: `onceADay` keyed by step and refusal word.
- **M7. A refused publish falls through to a request** (tick.ts:132-136). A `stepPublish` that answers `ok:false` lets the same tick also serve a request. That is two CLI writes in one tick, against the brief's "at most one" (a refused publish changes nothing, so it is harmless). Return `none` after a refused publish, or document the case.
- **M8. The separation test (2) has two gaps** (separation.test.ts:247-277).
  - It pins only the bodies it names. A new helper call with its own SQL inside `config`, `signals`, `evidence` or `strategyEvidence` would pass unnoticed. Fix: also pin the identifiers each body calls, so a new helper fails the test.
  - selfimprove.ts, where the proposer's evidence and prompt are assembled, is outside the runner-module check, because it now imports the tick. Fix: assert that the proposer's functions (the `strategyEvidence` caller at selfimprove.ts:1043 and the prompt builder) name no step wrapper.
- **M9. Neither the tick nor step-freeze checks that `by` is the owner** (evolve-missions.ts:1069-1076, tick.ts:192). step-freeze with `by` checks admin and approved, not the first admin, and the tick passes `requestedBy` unchecked. Only the owner route files F1, so this is defence in depth. Fix: step-freeze refuses `by` when it is not `firstAdmin`, with a new refusal word such as `not_owner`.
- **M10. step-events `since` accepts anything `Date.parse` takes** (evolve-missions.ts:1005). It is normalized and parameterized, so there is no risk. For consistency with the wrapper, require the ISO form (the same regex as `isIsoTime`).

### Notes (no action)
- Every populationTick with steps now makes two `step-state` reads, one in screening and one in the tick. This is acceptable.
- tick.test.ts:306 shows that the real F3, F4, F5 and F6 parsers accept the argv the tick builds. This is a good guard against drift between the tick and the functions.
