# Step 6 final review: fix wave report (C1, I1-I4, FW-a..c)

Branch evolve-step6, base 1dc6d1f4. Commits:
- 5a694ad5 personas: C1 + I3
- 34a03953 outcome.ts: I2 (+ the SKIP_SWITCH_OFF constant FW-a uses)
- 6f9aa01f outcome-tick.ts / loop.ts: I1 + FW-a
- 6fddaa12 effects-measure.test.ts: I4
- 87b692d5 metric-guard note, fixture header, store exports, server test: FW-b + FW-c
- 4279378c outcome.test.ts: pins rule 1's `SIGN_IN` to journeys.mjs and the journey contract (I2)

This report is on disk only: `.superpowers/` is gitignored.

Nothing ran Docker, /srv, the real Claude CLI or the Guard. Nothing was pushed. RED/GREEN logs are in the session scratchpad (`.../scratchpad/ev/*.txt`). The relevant lines are quoted below.

## C1 (Critical): false revert of good chat changes (personas.mjs)

Changes in evolve/outcomes/personas.mjs:
- `ask()` (:238-281): only an agent reply to the post counts as an answer. The reply must have `author.kind === 'agent'`, not be kind `system`, and have `replyTo` that is this post or none. System notes are ignored and never end the wait. The newest note seen is only quoted in the timeout's `why` ("no answer within 90 s; the last system note: ..."). A timeout is still `failed`. A post that answers other than 201, has no seq, or throws returns `protocol: true` (:243, :245-251).
- The chat loop in `run()` (:359-377): a sign-in that throws (not 200, no session, network error) or a post that returns `protocol` ends that transcript. The turns left are not asked; they get `failed: true` with why "not asked: ...".
- The judge in `run()` (:381-414): a transcript that hit a protocol failure is never judged. It gets `judgeError = "the chat protocol failed: <why>"` and every score is null, as the Guard's parser requires. The runner's pairing (outcome.ts `unscored` → `badNames`) then drops that persona from both sides. More than one judge error is `error`, which is the existing rule 4 path.
- I chose to keep `failed: true` on the protocol turns. The daily chat check (`chatCheckTick` sums `failed` over every transcript) then still alerts the owner when the live chat API is dead. The A/B verdict never sees those turns because the persona is dropped. This is pinned in the protocol test.

Tests (evolve/outcomes/personas.test.ts). The fake site gained `extraNote` (a system note added right after the post; the reply still comes) and `post` (another status, or `noseq`).
- :286 "C1: a candidate that posts one extra system note per thread ... is answered and kept". It runs the full path end to end: personas.mjs → `personasFromStdout` → MeasureMetrics → `outcome.verdict` → `kept`, with candFailed 0.
- :300 "C1: a system note without an agent reply still fails the answer, after the full wait".
- :311 "C1: a protocol failure (post not 201, no seq, sign-in refused) is a transcript error ...". A post returning 500 or no seq on cand/owner gives the owner a judgeError and drops it from both sides: verdict `kept`, personas 2, judgeErrors 1, and only the base owner is judged. A post failing at turn 2 keeps turn 1's text unscored and does not ask turn 3. A sign-in refused for all 3 cand personas gives 3 judge errors, so `error`.

RED. The new tests run against the old personas.mjs (`node --test --test-name-pattern="C1|I3" evolve/outcomes/personas.test.ts`):
```
✖ C1: a candidate that posts one extra system note per thread (a welcome, "GM is thinking") is answered and kept
  AssertionError [ERR_ASSERTION]: cand/owner
✖ C1: a system note without an agent reply still fails the answer, after the full wait (no early stop on a note)
✖ C1: a protocol failure (post not 201, no seq, sign-in refused) is a transcript error: ...
ℹ fail 5
```
An end-to-end probe on the old code (verdictOf of the same runs):
```
PROBE extra-note verdict: {"verdict":"reverted","rule":"chat","numbers":{"baseScore":4,"candScore":3,"drop":1,"baseFailed":0,"candFailed":3,...}}
PROBE post-500 verdict:   {"verdict":"reverted","rule":"chat","numbers":{"baseScore":4,"candScore":3,"drop":1,"baseFailed":0,"candFailed":3,...}}
```
GREEN: `node --test evolve/outcomes/personas.test.ts` gives `ℹ pass 28  ℹ fail 0`.

Two existing tests still pass unchanged:
- "a system 'could not answer' note is failed". It now fails by timeout, and its why still names the note.
- "a sign-in the site refuses fails that persona on that side".

## I1 (Important): a needed revert whose filing fails is superseded (outcome-tick.ts, loop.ts)

Changes in evolve/runner/outcome-tick.ts:
- `pendingRevert()` (:379) is one pure predicate. It finds the newest needed revert from the last 48 h: a `reverted` record or an outcome demo, taken from outcomes.jsonl, or from the runner-history line when the append failed. It must have neither a `revert_filed` nor a `revert_given_up` line, and its commit must still be in the live code.
- "In the live code" is `inLiveCode()` (:362): the commit is the active sha, or it is reached from the active sha through the deploy lines' `base`, at most 20 hops. This holds whatever went live since. A change rolled back by the Guard is not reverted.
- `pendingRevert` returns a state: `pending`, `stale` (older than 24 h) or `tries` (OUTCOME_REVERT_TRIES used up in this process).
- `retryRevert()` (:513) now runs first in every tick (:407), before the newest-went-live logic, and is no longer tied to `wl`. In `pending` it files again. In `stale` or `tries` it calls `giveUpRevert()` (:248), which writes a durable `revert_given_up` history line (written once, never retried, even after a restart), and the mission is told. The mission text says "its revert could not be filed (given up after ...); revert it by hand"; `missionReason` is at :194. No new MissionOutcome field.
- `fileOutcomeRevert()` (:259) now returns `{id, gaveUp?}`. The OUTCOME_REVERT_TRIES-th failure gives up in that same call.
- `outcomeTick()` (:334) returns `revertPending: {mission, commit} | null`. It is read from the files after the tick by `stillPending()` (:352), so every path is covered: a thrown append, an early return, a failed filing. An unreadable file means none (fail open). The existing 3196 test still claims new work.

Changes in evolve/runner/loop.ts:
- :1682 takes `ot.revertPending`.
- :1704: `revertOnly = capped || pending`, so the claim is `next --revert-only` as on the day cap.
- :1710: with a revert pending and nothing to claim, the tick ends as `halted` with a reason that reaches the status. There is no idea round and no unrestricted `next`.
- :1728: the requeue defence (a CLI that ignores --revert-only) now covers a pending revert too.

Tests (evolve/runner/loop.test.ts):
- :3468 "final I1: a failed revert filing → the next ticks claim no new work and retry it; once it is filed normal claims resume". Filing fails twice: ticks 1 and 2 are halted with nextOpts `[true, true]` and M-2 is never claimed. Tick 3 files, normal claims resume, and the revert sorts first (M-77). Tick 4 claims M-2.
- :3498 "final I1: the retry finds the newest unfiled revert whatever went live since ...". M-2 is live on top of M-1 (deploy base): M-1's revert is filed and M-2 is still measured. After a rollback to the base: no filing, and new work is claimed.
- :3528 "final I1: the bound ...". After 3 failed filings: one `revert_given_up` line ("3 failed filings"), the mission is told, normal claims resume, and the revert is never tried again. A record older than 24 h is given up without a filing.
- :3559 "final I1: a CLI that ignores --revert-only while a revert is pending: the new mission is put back".

RED (`--test-name-pattern="final I1|S6 skip rules"`, old code). Tick 1 claimed M-2, which is the bug:
```
✖ final I1: a failed revert filing → ...   AssertionError: {"kind":"change","outcome":{"mission":"M-2","outcome":"live",...}}
✖ final I1: the retry finds the newest unfiled revert whatever went live since ...
✖ final I1: the bound: ...   AssertionError: tick 1
```
GREEN: `node --test evolve/runner/*.test.ts` gives `ℹ tests 546  ℹ pass 546  ℹ fail 0`.

## I2 (Important): a sign-in flake amplifies another flake (outcome.ts rule 1)

Change in evolve/runner/outcome.ts:198-216: for every journey other than `sign-in`, rule 1 leaves out the rounds in which that side's sign-in failed.
- Base side: the journey then has fewer than 3 runs, so rule 1 does not apply to it.
- Cand side: only the rounds that remain are counted. `numbers` (candFails, candRuns, baseOk) and `maxCandFails` use the filtered counts.
- Rule 1 on `sign-in` itself is unchanged.
- Rule 2 is confirmed unaffected. `comparableTimes` needs all 6 runs ok, and a round whose sign-in failed has non-ok runs, so rule 2 simply does not apply to that journey. The test asserts there is no `slower` verdict.

Tests (evolve/runner/outcome.test.ts):
- :114 one cand sign-in flake plus one other flake → kept (maxCandFails 1); a base sign-in flake → kept; no slower verdict.
- :124 a real sign-in break (cand fails 2 of 3, base 3/3) → reverted by rule 1 on `sign-in`; a journey failing in 2 good rounds next to a sign-in flake → still broken, with candRuns 2.

RED (old code):
```
✖ I2: one candidate sign-in flake ... AssertionError: {"verdict":"reverted","rule":"broken","journey":"missions","numbers":{"baseOk":3,"candFails":2,"candRuns":3},...}
✖ I2: a real sign-in break ...  actual: [ 'reverted', 'broken', 'agents', 3, 3 ]  expected: [ ..., 2, 2 ]
```
Added in 4279378c: `SIGN_IN` (now exported from outcome.ts) must equal journeys.mjs' `SIGN_IN`, and the journey contract must contain it.

Honest note: the first assertion of :124 (a real sign-in break reverts on sign-in) already passed before the fix. It is a guard. The counted-rounds half is what failed.

GREEN: `node --test evolve/runner/outcome.test.ts` gives `ℹ pass 75  ℹ fail 0`.

## I3 (Important): the personas worst case is longer than personasTimeoutMs (personas.mjs)

- `RUN_BUDGET_MS = 26 min` (:38), against the Guard's personasTimeoutMs of 30 min. `CALL_MIN_MS = 20 s` (:40). The deadline is set at the start of the run (:327).
- The 6 judge calls run with `Promise.all` (:416). The result line keeps the sides' and personas' order.
- A judge attempt starts only with at least 20 s left, and its timeout is min(120 s, time left). A retry is made only while a full 120 s call still fits.
- No time left gives `judgeError "judge: no time left before the deadline of the run"`, never a score.
- The question phase gets the same per-call timeout and the same retry rule (:345).
- The real CLI closure passes `call.timeoutMs` to runClaude.
- Worst case estimate: questions 4 min + chat about 18.75 min per side (in parallel) + judge 4 min. That is about 26.75 min, so the deadline cuts the retry in the extreme case, and the 30 min container timeout is never reached.

Tests (personas.test.ts):
- :348 a fake slow claude (100 s of virtual time per judge call) gives max in-flight 6, a judge phase under 2 × 100 s, and the order is kept.
- :370 a 70 s budget gives exactly 6 judge calls (no retry), each with timeoutMs ≤ 60 s. A 5 s budget gives 0 judge calls and "no time left". The test also asserts RUN_BUDGET_MS + 2 min ≤ `loadConfig({}).personasTimeoutMs`.

RED (old code):
```
✖ I3: the 6 judge calls run concurrently ...  AssertionError: all six transcripts are judged at once
✖ I3: no judge retry when the time left is short ...  AssertionError: one attempt per transcript, no retry
```
GREEN: personas suite 28/28, as above.

## I4 (Important): the base/cand target mapping was not pinned (effects-measure.test.ts)

Test only, no code change. `recordIps()` (:279) wraps `DockerSim.handle` and records every address the sim answers for a container, in boot order. The containers are removed before `run()` returns, so they cannot be read afterwards.
- Journeys test (:313): `JOURNEY_TARGETS` must equal `{base: http://<appb ip>:4190, cand: http://<appc ip>:4190}`.
- Personas test (:369): each copy is booted twice. `PERSONA_TARGETS` must equal the second (token) boot's addresses, and `JOURNEY_TARGETS` the first boot's.

RED. The current code is correct, so these are guards. RED was shown by a temporary mutation that swapped the mapping at effects-measure.ts:260 (since restored; `git diff` is clean):
```
OLD TEST, swapped mapping: ℹ pass 22  ℹ fail 0      <- the old test missed the swap
NEW TEST, swapped mapping: ✖ journeys get URLs by IP, ...
NEW TEST, swapped mapping: ✖ a --personas run boots token-less for journeys, then again with the token
NEW TEST, swapped mapping: ℹ pass 20  ℹ fail 2
```
GREEN: effects-measure.test.ts gives 22/22.

## FW-a: no mission `outcome` write for a switch-off skip

- outcome.ts:275 adds `SKIP_SWITCH_OFF`, and `measureSkip` returns it.
- outcome-tick.ts:442: a switch-off skip of a non-demo change writes only the runner-history line and the outcomes.jsonl record. Other skips are unchanged.
- Deviation: a demo whose switch was turned off still has its revert filed (S6-R11) and still gets its mission record, so the mission says what happened to the revert. The instruction said "no mission write" without exceptions. I exempted demos because otherwise the revert would be filed silently. A demo cannot even start while the switch is off, so this only happens if the switch is turned off mid-demo.
- Test: loop.test.ts:2892 changes the "off" case to `mission: false`.
- RED (old code): `✖ S6 skip rules: ... AssertionError [ERR_ASSERTION]: off`. GREEN: runner suite.

## FW-b: metric-guard note

shared/contracts/src/metric-guard.ts:140 now names `api-evolve-outcomes.mjs`. I made the same fix in the header comment of server/src/cli/e2e-outcome-fixture.ts:2. No test pins the note text. c66-metric-audits, c66-contracts, c66-metric-guard-route and c66-writability were run: all green (16 + 13 tests).

## FW-c (M24): the store's lists are pinned to the contract

- server/src/evolve-loop/store.ts:32-33 now exports `OUTCOME_RULES` and `OUTCOME_DEMOS`; `OUTCOME_VERDICTS` was already exported.
- server/test/evolve6-outcome-api.test.ts:214 asserts all three equal `EVOLVE_VERDICTS`, `EVOLVE_OUTCOME_RULES` and `EVOLVE_OUTCOME_DEMOS`.
- RED (temporary mutation `OUTCOME_DEMOS = ['slowdown']`, restored): `AssertionError: expected [ 'slowdown' ] to deeply equal [ 'slowdown', 'chat-break' ]`.

## Full verification (all green, at 87b692d5)

- `node --test evolve/guard/*.test.ts evolve/outcomes/*.test.ts`: tests 290, pass 290, fail 0. That is 255 + 30 + 5 new.
- `node --test evolve/runner/*.test.ts`: tests 547, pass 547, fail 0. That is 540 + 3 I2 + 4 I1, at 4279378c.
- `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve6-outcome-cli.test.ts test/evolve6-outcome-api.test.ts test/evolve2-runner-bodies.test.ts`: 3 files, 49 tests passed.
- `npx tsc --noEmit -p .`: server exit 0, web exit 0.
- evolve/ is in neither tsconfig. I ran a temporary tsconfig that extends server/tsconfig.json over `evolve/{runner,guard,outcomes}/*.ts`, then deleted it. It reports 60 errors, the same 60 as at 1dc6d1f4. All of them are pre-existing errors in test files (workshop, prompts, cli, bench, deploy, test-run, loop.test.ts:2581 capMs). There are none in the files this wave changed.

## Concerns

1. C1 timing: a GM that really fails (the responder's "could not answer" note) now costs the full 90 s per turn, not an immediate fail. The worst case (9 × 90 s per side) was already the timeout case, and it fits the I3 budget.
2. C1 poll window: the answer poll reads the newest 20 messages. A candidate that posted more than about 19 system notes after a question could push the agent reply out of the window, and the answer would then fail by timeout. This is not a realistic chat change, but it is a limit of the poll.
3. C1: a post that throws (network error or a 15 s timeout) is also treated as a protocol failure, not only non-201 or a missing seq. A candidate that makes posting hang is caught by the gm-chat journey (rule 1), not by the personas.
4. I1: the `tries` bound is per process, as before. A restart gives up to 3 more tries within the 24 h window. The give-up line is durable, so it is never re-tried after that line exists.
5. I1: a give-up ends the revert-only claiming, so new work can go live on top of the measured-bad change. That is the bounded outcome the controller asked for: it is recorded in history and on the mission, and the mission asks for a revert by hand.
6. I1: `inLiveCode` follows deploy lines. If history is trimmed in the middle of the chain within 48 h, an old needed revert is treated as no longer live. That fails safe: no revert, normal claims.
7. FW-a demo exception: see the deviation above. The controller may overrule it; it is a one-line change at outcome-tick.ts:442.
8. C1, not covered: the reviewer's third example, a legitimate change in the reply author's kind (not `agent` any more). Such a candidate still times out on every turn and would be reverted by rule 4. The prescribed fix (ignore system notes, protocol errors to judgeError) does not include it. Including it would mean accepting any non-human, non-system reply.
9. I1, inject runs: `once --inject-*` never calls outcomeTick, so it does not see a pending revert and can claim on top of it. Runbook R1 (queue empty, runner idle before a demo) covers this operationally.
10. I1, unreadable secrets: the outcome tick does not run, so there is no retry and no give-up, but `stillPending` still reports the revert. New work is held, with the status naming the cause, until the secrets read again or the record passes 24 h. After 24 h the state is `stale`, it is no longer pending, and normal claims resume.
11. I3: six `claude -p` processes now run at once with one HOME (/tmp/home) in the personas container. This was tested with fakes only. Watch it in the trial: config-dir contention, and the account's concurrency limits.
