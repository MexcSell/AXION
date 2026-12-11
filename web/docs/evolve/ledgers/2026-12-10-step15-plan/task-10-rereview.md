# Task 10 re-review, fix round 1 (2a63f824..ae953908)

Reviewer: task re-reviewer (read-only; no DB, no vitest, no edits to code, no subagents).
Scope: I1, I2, M1, M2, M3, M5, M7, M10 of task-10-review.md, checked against the rulings in progress.md (T10 c3, c6, F5 cadence, I2) and the "Fix round 1" notes in task-10-report.md. Also checked: whether the touched lines add a defect.
Ran: `cd evolve/runner && node --test --experimental-strip-types steps/tick.test.ts steps/f5-golive.test.ts selfimprove.test.ts` → 189/189 pass.
Read:
- the fix diff;
- tick.ts, f5-golive.ts (runWith, realIo state), f4-review.ts (both `eventsUsed` reads), selfimprove.ts (selfImproveTick, populationTick);
- loop.ts, the two `selfImproveTick` call sites and every gate before them;
- cli.ts selfImproveNow;
- effects.ts stepCall, stepPublish, stepEvents;
- evolve-missions.ts isoTime, StepEventsIn, step-publish, step-request;
- server/src/evolve-loop/steps.ts (PUT /evolve/steps/:n → writeDraft).

## Items

| Item | Status | Evidence |
|---|---|---|
| I1 (ruling c6: F5's timed refresh writes only on a difference) | ✅ | See the I1 section below |
| I2 (ruling: split the tick into an early and a late part) | ⚠️ partly | ✅ for the switch off, the courtesy, the cooling-off, a bench stop, the one-off work and screening. ❌ for the Settings **pause** in the daemon: see N1 |
| M1 (no step → `none` for 1 h) | ✅ as specified | tick.ts runPart: `nostep` → `quietMs = STEP_NONE_QUIET_MS`, per part; tested at 1 h − 1 ms and at 1 h. The premise is wrong, because the site can create a step: see N2 |
| M2 (a 500-row answer counts as unreadable) | ✅ | f4-review.ts:275-276: `r.events.length >= STEP_EVENTS_MAX` (500, stepcli.ts:62) → null. Both reads use it: the up-front read (:287 → `unread()`) and the read before each charge (:308-309 → `unread()`). The wrapper throws above 500 (effects.ts:986), so the answer is capped. Tests: 500 rows → exit 1, no prompt; 490 rows → the review runs. The F4 fake now caps at 500 |
| M3 (each stale claim refused on its own) | ✅ | tick.ts early(): a try/catch per claim, `onceADay('step-tick-stale-claim', staleFailed)` with a fixed text, `s.claimed ?? []`. Test: the first refusal throws, the second claim is still refused, and the tick still serves |
| M5 (F6 refused unclaimed) | ✅ | `kindOf` puts F6 under `f6` once it has passed the allow-list. `serve` refuses it with `TICK_REASONS.f6` before any claim. The check after the claim (`p.fn === 'F6'`) cannot be reached, but it is harmless. The f6 import and the table entry are removed. The real-functions test asserts unclaimed |
| M7 (a refused publish ends the part) | ✅ | `publish` returns `'refused'` → `early()` returns `none`, and no request is served. See the M7 note below |
| M10 (a strict ISO `since`) | ✅ | See the M10 note below |

### I1, the evidence
- `refresh(fx, io)` is the only caller that sets `onlyOnDifference`. `F5Options` is a sixth parameter and no argv path reaches it. `run()` and the tick's F5 *request* (`runFn` → `f5.run`) use the default `{}`, so they always write.
- f5-golive.ts:852: `if (opts.onlyOnDifference && !isChanged && prev?.digest === digest) return 0`. This is checked before `stepEvent`, so an event is written exactly when `changed`, or a missing or different digest.
- The digest is `eventDigest(summary, line)`: the sorted summary without `changed` (it carries `stale`, the four checks and `sha12`), then `#`, then 12 hex of the sha256 of the line. That covers ruling c6's "stale, changed, line text, check results".
- Every stored event, from the timed refresh, a request or the CLI, writes the digest. So "the last F5 event" is the last stored one, whatever its source.
- With an unreadable value, `prevT` (or an empty triple) is kept together with the new digest. `isTriple` accepts empty strings, so a digest-only state reads back. There is a realIo round-trip test.
- An event the CLI refuses → exit 1, wrote false → one line a day from the tick, and a retry on the next refresh. That is correct.
- Tests: three identical refreshes → 1 event; a moved triple → `changed:true`, then none; a check flip and the flip back → 2 events; a new session letter → 1 event; CLI runs always write; an unreadable triple writes once.

### I2, what holds
- selfimprove.ts:648-652: `if (config.steps === true)` → `stepTick(fx, { steps: true, part: 'early' })`, before the switch, `st.paused`, the courtesy and populationTick. `config.steps` comes from the already-read `CliConfig`.
- **Steps off is unchanged.** `config.steps` false or absent → stepTick is never called. populationTick still guards with `!steps ||` and `if (steps)`. So there are zero step CLI calls, and the test `withSteps(g...)` + `popTick(g)` → `wg.calls = []` holds.
- **The early part cannot start bench time, model calls or screening.** It does at most these:
  - stale-claim refusals and `step-publish`, both CLI writes of text;
  - the step scrubber, which reads files;
  - an F1 freeze: resolvePool, checkPool and codePins read the installed tree, then `step-freeze`;
  - an F5 request (`f5.run`) or the timed `f5.refresh`: git, tmux, `axion-guard status`, the lock file, the history, then one `step-event`;
  - refusals of F2, F6 and invalid requests, unclaimed.

  `kindOf` sends only F3 and F4 (the allow-list already passed) to the late part. `serve` runs what the claim answered only when `c.fn === q.fn`, so the early part can never run F3 or F4. No screeningStep, no rejudge, no stepReview call. The part-isolation test asserts both directions.
- **It never throws out of selfImproveTick.** `stepTick` catches everything (→ `none`, one line a day), and `runPart` has its own catch. The test hook is merged by spread (`{...undefined}` is fine).
- **F4 keeps the courtesy.** The late part stays in populationTick after the courtesy and the cooling-off (selfimprove.ts:855), and the early returns wait on `stepTickKnown(fx, 'late')`.
- **Early serve, a refused claim.** `early()` answers `served` even when the claim is refused, and it ticks again at once. step-request refuses only `no_such_request` or `bad_transition`, meaning the row is no longer pending, so the next step-state no longer lists it. There is no busy loop. A bad-input exit throws → the catch → `none` for 5 min.
- **The test hook.** `setStepTickTestDeps` is a module-private WeakMap keyed by the effects object. A grep of the whole repo (any file type, not only *.ts) finds the definition and selfimprove.test.ts only. No production path, CLI argument or config value can set it, and production callers pass only `{steps, part}`.

### M7, why returning `none` starves nothing
step-publish refuses (exit 1) only with `no_such_step` or `not_pending`. Both mean the row is no longer `pending-scrub`, so the next read takes another path. Bad input (exit 2) throws in stepCall, as it did before the fix. A persistent refusal therefore cannot starve the early part.

### M10, the evidence
- evolve-missions.ts:1006 uses `isoTime`: `YYYY-MM-DDTHH:MM:SS.mmmZ` with the round-trip refine, which rejects 02-30.
- The DB test cases were added (I did not run them; the controller's DB run covers them).
- The only runner sender of `since` is F4, as `${day}T00:00:00.000Z`. F6 never sends `since`: its `--since` is local, and it reads only `firstAt`. The comment "as the runner's wrapper checks" overstates this, because effects.ts does not check `since` on the way out (N3).

## New findings

### Important

**N1. I2's "even with self-improvement ... paused" does not hold in the daemon for the Settings pause. It needs a ruling.**
- **Why.** loop.ts returns before both `selfImproveTick` call sites on these stops:
  - the PAUSED file and the quota pause (:1698-1701);
  - an approve waiting and a Guard deploy (:1704-1709);
  - unreadable settings (:1712-1716);
  - `cfg.settings?.paused` → `halted` (:1777);
  - a run halt answered by `next` (:1806);
  - a queued mission (no idle path).

  The cap-idle route at :1716 is taken only on an image without outcome support. `self-improve --now` refuses while paused (cli.ts:451). So with the Settings pause set, the early part never runs: no publish, no site freeze, no F5 refresh.
- **The test overclaims.** The new test "with self-improvement off (or paused)" calls `selfImproveTick` directly with `settings({ paused: true })`, so it proves the function, not the daemon. The switch off, the courtesy and the cooling-off do hold in the daemon: the loop reaches the idle path with those set.
- **Impact.** An owner who pauses Evolution sees drafts stay "waiting for the scrub", and a site freeze is not served until the pause lifts. The go-live line also goes un-refreshed, but golive.sh still refuses a moved ref, as in I2's "why not Critical".
- **Options:**
  - (a) Accept it: a Settings pause, like every loop stop, holds the early part too. The first review suggested this ("keep the Settings pause if the owner wants pause to cover them"). Then reword the ruling, the selfImproveTick comment and the test name, and optionally the Steps tab text.
  - (b) Call the early part in loop.ts before the `cfg.settings?.paused` return, on non-inject ticks with `cfg.steps === true`.

  **I recommend (a).** A pause is an explicit owner stop, and (b) adds a second call site in the busiest function of the loop.

### Minor
- **N2. M1's premise is false, so a site-created step can wait up to about 1 h for its publish.**
  - Any admin can create a step through the site: `PUT /evolve/steps/:n` → `writeDraft` inserts `pending-scrub` (steps.ts:121, :258). The tick.ts comment says "steps are created from the command line; nothing can be pending", which is wrong.
  - Once a part has seen `nostep`, nothing clears its memo. Screening's own step-state read does not, and only a restart does.
  - **Worst case:** a draft created just after a `nostep` read waits up to 1 h plus one idle tick for the scrub and publish. A queued mission or a loop stop adds to that. The owner's site freeze can only be filed after the publish, so it is delayed by the same amount. After a publish, the memo is cleared, and R6's "up to one tick" applies again.
  - No ruling accepts 1 h for the site path: ruling R6 covers the freeze, and M1 was accepted on the CLI-only premise. The case arises only for the first step after none or after a close.
  - **Cheap fix:** keep `STEP_NONE_QUIET_MS` for the late part only. The early part's `nostep` keeps the 5-minute window, about 12 step-state reads an hour with no step, made from selfImproveTick and not from populationTick's early returns, which were M1's real cost. Also correct the comment. Otherwise, the controller accepts the 1 h and says so.
- **N3. Two comments overstate.**
  - The tick.ts M1 comment (see N2).
  - evolve-missions.ts:1005, "as the runner's wrapper checks": effects.ts `stepEvents` does not check `since` on the way out. Only F4 sends it, and in the strict form. A comment-only fix, or add `isIsoTime(q.since)` to the wrapper.
- Unchanged and noted: both parts read step-state in a window where the early part did nothing (the implementer's own note). Acceptable.

### Out of scope (Critical only)
None.

## Verdict
- I1, M1 (as specified), M2, M3, M5, M7 and M10 are ✅.
- I2 is ✅ for every gate inside selfImproveTick and populationTick. The ruling's "paused" clause is not met in the daemon (N1, Important), which needs a controller ruling. I recommend accepting it and rewording; no code change is needed if accepted.
- N2 (Minor) wants either the early-part-only 5-minute `nostep` window or an explicit acceptance of the 1 h for a site-created first draft.
- No new Critical. The fix adds no defect in the lines it touches beyond N1 to N3.
- **Clean once N1 is ruled.** N2 and N3 can go to the final fix wave.
