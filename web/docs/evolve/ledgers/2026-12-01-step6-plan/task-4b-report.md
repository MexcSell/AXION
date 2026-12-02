# Task 4b report: the runner integration of the outcome check

Status: DONE_WITH_CONCERNS (all suites green; the concerns are listed at the end, none blocks the trial).
Branch `evolve-step6`, worktree /home/luca/AXION-s6. Two commits:
- `f5b3da5a evolve(6/runner): the outcome check in the loop, the chat check, the journey gate and the demos`
- `d2a9f8d7 fix(evolve/6): a needed revert is filed from the runner-history outcome line when outcomes.jsonl missed it; a busy-past-wait run uses no persona slot`. This came out of self-review: a failed outcomes.jsonl append after the history line would otherwise have lost a needed revert.

## What I implemented

- **The effectful outcome code is in a new sibling file, `evolve/runner/outcome-tick.ts`.** `outcome.ts` (Task 4a) stays pure with no I/O. Both files are under `evolve/**`, so both are protected.
  - `outcomeTick(fx, {cfg, limits?})` measures the newest live change. It handles the skip rules, the measurement with its busy wait, the verdict, the records, the revert, the demo cleanup, the brake and the switch records.
  - `chatCheckTick(fx, {cfg, now, force?})` is the daily chat check.
  - `manualMeasure(fx, o)` backs `axion-evolve measure`.
  - Helpers: `outcomeState(cfg)` (the C6 gate), `lastSwitch`, `cleanText`, `boundedAnswers`, and the types `MeasureAnswer`, `MissionOutcome` and `OutcomeDemo`.
- **loop.ts**
  - Types:
    - `HistoryEntry` gains `event: 'outcome'`, `injectKind`, `demo`, `rule` and `revertMission`.
    - `EvolvePatch.outcome` is added. It is typed only: progress and finish never send it.
    - `MissionCli` gains `recordOutcome`, `chatAlert`, a `fileRevert` variant `{bySystem, why}`, and the two keys for `settingsSet`.
    - `RunnerEffects` gains `guardMeasure`, `guardState`, `readOutcomes`, `appendOutcome`, `lastWentLive`, `journeyMarkers`, `injectSlowdown` and `injectChatBreak`.
    - `EvolveRunnerStatus` gains `outcomes?` and `chat?`.
  - The tick runs the outcome check and the chat check.
  - `runChange` gets the journey gate, the demo commits, the demo `attackSkip`, no churn for demos, no requeue for demos, and a demo's live text.
  - `settle()` applies S6-P2.
  - `once` and `tickBody` refuse the outcome demos when they cannot run.
- **effects.ts**
  - `guardMeasure` is spawned detached like `guardTest`. Its output files are removed unread. The end line comes from the history offset taken before the start, and the exit code and the end line must agree.
  - It also has `guardState`, the outcomes.jsonl read, append and trim (mode 600, newest 3000, the trim fires above 3750), and `lastWentLive`.
  - `journeyMarkers` and `scanJourneyMarkers`:
    - They walk plain directories only, and never follow a symlink.
    - Files are opened with O_NOFOLLOW.
    - A file over 2 MB is skipped.
    - More than 20000 files, or more than 40 levels, is an error.
    - Inside a marker's attribute, JSX expressions are parsed as well as plain literals.
  - The two patch functions and the two commits use `plainTreeFile` and the INJECTOR author.
  - CLI wrappers: `outcome <id>`, `chat-alert`, `file --origin revert --by-system evolve-outcome --why`, and the `settings-set` keys.
  - `evidenceOf` passes `outcome` through.
- **The other files**
  - **prompts.ts:** `loadJourneyContract()`, which reads lazily and throws when the contract cannot be read or parsed. Also `journeyContractLines()`, `JOURNEY_CONTRACT_HEAD`, and JOURNEY_CONTRACT in `engineerPrompt` after a blank line right after `E2E_CONTRACT`.
  - **scorecard.ts:** `chatStatus()` (redact again, clip, clamp, drop the series `at`). `runnerStatus` gains `outcomes` and `chat` only when it is given the records.
  - **selfimprove.ts:** `EvidenceMission.outcome?`, `REVERTED_BY_OUTCOME`. In `cleanEvidence`, a mission with `live` and `outcome: reverted` becomes `reverted (outcome check)`. The field itself is not passed on.
  - **limits.ts:** `DbSettings.outcomeEnabled?` and `chatCheckEnabled?`.
  - **config.ts:** `OUTCOMES_KEEP = 3000` and `RunnerPaths.outcomes` (`<root>/outcomes.jsonl`).
  - **cli.ts:**
    - `outcomes --on|--off`. It sets the switch and writes a `switch` record with `on`.
    - `chat-check --on|--off|--now`. `--now` runs under runner.lock and ignores the switch and the day rule.
    - `measure <cand> [--base <sha>] [--personas]`. It runs under runner.lock and exits 0, 1 or 4.
    - `once --inject-slowdown|--inject-chat-break`, refused before the lock is taken.
    - USAGE and the header comment.
- **server/test/evolve2-runner-bodies.test.ts**
  - The HostSettingsView pin now lists the two switches as optional.
  - New pins: `MissionOutcome` = `EvolveOutcomeRecord`, the host `chat` and `outcomes` = the contract's.
  - `realMissions` gains `recordOutcome`, `chatAlert` and `--by-system`.
  - The fake effects gain the new members.
  - One new end-to-end test runs through the real CLI.

## Files changed

evolve/runner/{outcome-tick.ts (new), loop.ts, effects.ts, cli.ts, prompts.ts, scorecard.ts, selfimprove.ts, limits.ts, config.ts}; tests: evolve/runner/{loop,effects,cli,prompts,scorecard,selfimprove}.test.ts, server/test/evolve2-runner-bodies.test.ts.

## TDD evidence

- **RED, written first:** the loop tests. `node --test evolve/runner/loop.test.ts` failed with `SyntaxError: The requested module './prompts.ts' does not provide an export named 'loadJourneyContract'`.
- **RED, written first:** the cli tests. 4 new tests failed and 16 passed.
- **RED, re-checked afterwards** for the effects, scorecard, selfimprove and prompts tests. I wrote their implementation before their tests, so this is honest only as a re-check. I ran the new test files against the HEAD versions of the implementation files, in a scratch copy:
  - effects: `does not provide an export named 'CHAT_BREAK_ANCHOR'`.
  - scorecard: `... 'chatStatus'`.
  - prompts: `... 'JOURNEY_CONTRACT_HEAD'`.
  - selfimprove: 26/27; the new evidence test failed on behaviour.
  - cli: 16/20.
  - loop: import error.
- **GREEN:**
  - `node --test evolve/runner/*.test.ts`: **529/529**, was 494; 35 new.
  - `node --test evolve/guard/*.test.ts evolve/outcomes/*.test.ts`: **285/285**.
  - `vitest run test/evolve2-runner-bodies.test.ts test/evolve6-outcome-cli.test.ts test/evolve6-outcome-api.test.ts`: **47/47**, was 46.
  - `npx tsc --noEmit -p .` in server/ and in web/: clean.
- The effects tests marked root-only ran too, because the session runs as root.
- The brief's named tests all exist under those names or close variants:
  - order (3 tests); the skip rules; the cap; error; busy past 30 min; the brake.
  - The demo, the settle of a demo, the demo refusals.
  - The journey gate; JOURNEY_CONTRACT; the self-improvement evidence; C6.
  - guardMeasure argv and end line; the daily chat check; answers redacted before sync.
- Extra tests:
  - An inject tick measures nothing and runs no chat check.
  - PAUSED written during a measurement: the records are written, nothing is filed or claimed after it.
  - outcomes.jsonl or state.json cannot be read: nothing is measured, and the tick still claims.
  - outcomes.jsonl failed after the history line: the revert is still filed from the history line, the commit is never measured twice, and a busy-past-wait run uses no persona slot.
  - A chat-break demo, plus a failed revert filing that is filed again at the next tick.
  - An unreadable contract.
  - The real web/src scan has no missing marker.
  - Each demo anchor appears exactly once, with no protected path and no flag.
  - The demo commits refuse a symlinked file.
  - The mission CLI wrappers.
  - Bodies through the real CLI: the outcome record, the `--by-system` revert claimed in the same tick, the revert never written on its own mission, and a worst-case chat sync with one alert.

## The tick order as built (loop.ts `tickBody`)

1. settle (M1), loop.ts:1593
2. PAUSED, :1596
3. the quota pause
4. an open deploy (`s0.pending`) and `guardDeploying`, :1602
5. `config` and the limits, :1608
6. the streak pause, :1614
7. **the day cap, :1617.** Here `chatCheckTick` runs (:1620), then `selfImproveTick` (:1623), and the tick returns `cap`.
8. the Attacker switch note
9. the `--inject-defect` refusal, :1641
10. **the outcome demo refusal, :1649.** Off or unsupported; for chat-break, also when the persona cap is used up.
11. the Settings pause, :1661
12. **`outcomeTick`, :1664.** Never on an inject run. When it measured, the tick reads `stopping`, PAUSED and the quota pause again.
13. `fileRevertRequest`, :1674 (the thumbs revert)
14. the went-live probe, :1678
15. **`next`, :1681.** It claims the outcome revert first, in the same tick.
16. When idle, `chatCheckTick` (:1689), then `selfImproveTick` (:1692).

Inside `runChange`:
- the reserved-names check (:956), then **the journey gate (:966)**, then anti-churn;
- the demo commit next to `injectFailure` (:945);
- `attackSkip` demo (:1084);
- no churn for a demo (:1165);
- a demo's live text (:1184);
- no requeue for a demo (:842).

`settle()`: `demoLine` (:1409). The alarm is raised only when `injectKind !== 'outcome'` (:1411). Every re-emitted line carries the marks.

`outcomeTick`, in outcome-tick.ts:
1. the C6 return, :253
2. `stopping`
3. the secrets
4. `readOutcomes`
5. `seeSwitch` (:229)
6. `lastWentLive`
7. history and `guardState`
8. `done` (outcomes.jsonl or a history outcome line holds the commit). If done, `retryRevert` (:356) and stop.
9. the deploy line, then `measureSkip` (:298). A skip writes runner-history, then outcomes.jsonl, then the demo cleanup, then the mission (:308) unless the change is a revert or an injected non-outcome demo.
10. the diff, then `isChatChange` and the persona cap
11. the measurement with the busy wait
12. the verdict (M4 :329)
13. the history line, then outcomes.jsonl
14. the revert (:349)
15. the mission record
16. the brake (:352)

## How each carry-over and ruling was met

- **Task 4a: `personas: true` on every record that used an A/B slot.** outcome-tick.ts:343 sets it on errors too. Manual runs set it too. `personasSkipped: 'cap'` otherwise.
- **Task 4a: `on` on switch records.** `seeSwitch` (:229) and cli.ts `outcomes` (`appendOutcome({kind:'switch', on})`). A switch-on restarts the brake (tested).
- **Strict sync bounds.** `chatStatus` (scorecard.ts:130):
  - It redacts again with every secret form.
  - It uses `storable`, cuts each text to 300 / 600 / 200 / 40, keeps at most 9 answers and at most 30 series points, and clamps scores and failed counts. An empty persona becomes `?`.
  - It drops the series `at`.
  - The bodies test pushes a worst case through the real `sync`.
  - The mission numbers are finite only, at most 40 keys of at most 40 characters (`finiteNumbers`).
- **`last.score` may be null.** `chatNum` returns null.
- **DbSettings and the HostSettingsView pin.** limits.ts, plus the bodies test pins.
- **Summary text.** The mission's `reason` is built as `Live as <sha12>[; a revert is filed (M-n) | ; not measured | ; its revert could not be filed yet]: <reason>` (outcome-tick.ts:152). The CLI turns it into "Outcome check: reverted (slower). Live as 111111111111; a revert is filed (M-n): …" (pinned in the bodies test).
- **T5-M3, never on a revert mission.** :308. The measured branch cannot reach a revert, because `measureSkip` checks origin first. Pinned by the loop skip test and by the bodies test, which checks `evolve.outcome` is undefined on the revert.
- **M12.** The slowdown hook delays GET `/api/v1/missions`, only in lock mode, and only that path (effects.ts SLOWDOWN_HOOK). The test checks that no health, hello or `process.env` appears.
  - A grep of evolve/guard and evolve/slot found no Guard step calling `/api/v1/missions`.
  - Lock mode is set only by `bootOffline` (effects-docker.ts:612) and by the measure copies (measure.ts:131). The checks container (effects-docker.ts:545-560) sets no `AXION_LEADER`, and no Dockerfile sets it either. So the server tests and the api-e2e browser scripts run with `always`, and the delay does not affect them.
- **M4.** `--personas` with `chat: null` is an uncounted error, never kept (:329; also in `manualMeasure`).
- **C6.** Nothing step 6 happens unless `config` reports `outcomeEnabled` as a boolean:
  - `outcomeState()` gates `outcomeTick`, `chatCheckTick`, the demo refusal, the CLI commands, and the `outcomes`/`chat` status fields (`t.outcomes`, then `syncIfChanged`).
  - With no settings row, the CLI's settings-set is the probe, as for the attacker (M5).
  - Tested in the loop with older settings and with no row. Tested in the CLI with an older image refused.
- **GL-1.** The runner reads only the installed contract (`new URL('../outcomes/journey-contract.json', import.meta.url)`), never a tree's copy.

## Security invariants (self-review)

- **5, untrusted text.** Every reason, journey and answer from the Guard or a model is redacted with every secret form (`cleanText`) before history, outcomes.jsonl, logs or a mission. It is redacted again before sync (`chatStatus`).
- **6, verdict out of reach.** Metrics come only from the Guard history end line, read from the pre-run offset. Stdout is removed unread. Exit code and end line must agree; kind, base and an unasked chat are checked. Tested with stdout lying.
- **7, live untouched.** The runner side never writes state.json, slots or the front. It reads state.json only.
- **argv.** `guardMeasure` argv holds only `measure`, 40-hex shas and the three flags. The CLI accepts only lower-case 40-hex. `--by-system` and `--why` are whitelisted before the CLI is called; a bad value is tested to never reach docker.
- **Unattended safety.**
  - `outcomeTick` and `chatCheckTick` never throw into the tick.
  - Records are written before the revert filing.
  - A commit with a record is never measured again.
  - Only the newest went-live line is a candidate. Older live missions are never rewritten to `skipped` on the first tick after go-live.
  - A pause or a stop during the busy wait records nothing.
  - After a measurement the pauses are read again before anything is claimed.
- **Demos.**
  - A demo is never held, never requeued, writes no churn, and is never the alarm. Its lines carry `injected`, `injectKind: 'outcome'` and `demo`, so the self-improvement evidence still excludes it (`injectedMissions`, tested).
  - It is always reverted with why `demo`, also when skipped (switch off) or on error.
  - A failed filing is filed again at the next ticks: at most 3 times per process, while the change is live and its record is under 24 h old.

## What the real trial / exit check must confirm

1. A real `axion-guard measure` end line parses through `guardMeasure`. The runner's `--base` must equal the deploy line's base, which is state.json's previousSha; otherwise the change is recorded `skipped: base not kept`.
2. `once --inject-slowdown`:
   - the hook typechecks;
   - the Guard's checks still pass (lock mode only);
   - it goes live with no alarm;
   - the next plain tick measures it and `missions` is slower, so the verdict is `reverted (slower)`;
   - the `--why demo` revert is filed and claimed in the same tick and goes live.
   - The second measurement (S6-R18) is a manual `axion-evolve measure`.
3. `once --inject-chat-break`: the company-context patch typechecks (`out` is still pushed to, so it is not unused). The personas A/B scores it at least 1.0 lower, and it is always reverted.
4. `chat-check --now` produces a record of 9 judged answers; a low score files exactly one admins-only notification.
5. With the switch off, a live change records `skipped` on its mission. The mission summary then reads "Outcome check: skipped. Live as …; not measured: the outcome check is off".
6. The journey gate on a real tree: today's web/src carries all 15 markers (tested against the repository). An engineer change that drops one is sent back.
7. The brake fires on real error runs; check that the status counts sync.

## Concerns

1. **The cap-th change of a day is not measured until after UTC midnight.** This follows the brief's placement: the day-cap branch returns before the Settings pause check and before `outcomeTick`. It is measured on the next day's first tick, which is within the 24 h stale limit in practice. A `reverted` verdict found on a cap tick could not be claimed in that tick anyway, because reverts count as claims.
2. **A demo's revert going live writes a `reverted` churn entry** for the planted file's areas: `server/src` for the slowdown, `server/src/conversations` for the chat break. This is `recordReverted` in revert.ts, which I did not change. Running the slowdown demo twice would make `server/src` a blocked area for ideas, which needs 2 distinct commits. The fix would be: skip `recordReverted` when the reverted mission's lines are `injectKind: 'outcome'`. The controller's call.
3. **A demo whose revert mission itself fails stays live.** For example, a conflict or a typecheck failure. `revert_exists` blocks filing another revert. The trial must watch this; the remedy is `axion-guard revert`.
4. **The day-cap branch reads the run halt for the chat check.** On a day-cap tick with a pending chat check and an active run halt, that read is one `halted` container per 30 s tick. This lasts only until the halt is lifted or the UTC day ends.
5. **Possible log noise from the chat check.** If state.json has no live commit, or the Guard stays busy, an idle tick with the switch on logs one line per tick and writes no record. It is never a loop of containers.
6. **`lastWentLive` is a small `RunnerEffects` addition** beyond the brief's list. The brief says "the newest went-live record", and the existing `wentLive(mission)` cannot answer that.
7. **I added no runChange-level test of an unreadable contract.** The loader is module-level. The prompts test covers the throw. runChange loads the contract inside its `try`, so a throw ends the change `error`/`failed` (fail closed).

---

# Fix round 1 (controller rulings C1, C3, C5) — commit `dc94e75b`

## C1: an outcome demo's revert writes no `reverted` churn entry
- **Change:** `isOutcomeDemo(fx, mission, commit)` (revert.ts) decides whether the reverted commit was an outcome demo. It is a demo when either:
  - a runner-history line of the reverted mission carries `injectKind: 'outcome'` (a claim line has no commit; any other line must name the commit);
  - or outcomes.jsonl holds a `change` record of that commit with `demo` (this outlives the history trim).
- `recordReverted` returns before the churn entry for a demo, logging one line. It is the single call site of every path (runChange, settle, approve), so the deploy and held lines' `revertOf` all go through it.
- A source that cannot be read is skipped. At worst a demo's entry is still written; a real change's entry is never lost.
- **Test:** `C1: an outcome demo's revert writes no reverted churn entry (two demo reverts leave server/src open for ideas); a normal outcome revert still does` (loop.test.ts).
  - Two reverts of `server/src/app.ts` demos, marked by history and by the outcome record: no `reverted` entry, and `areaBlocked(churn, ['server/src/missions'])` is null.
  - The same two reverts of ordinary changes: two entries with areas `['server/src']`, and `server/src` is blocked.

## C3: measuring is not new work
- **Change:** the day-cap branch of `tickBody` now runs `outcomeTick` before the chat check and the self-improvement cycle. After a measurement it reads `stopping`, PAUSED and the quota pause again. A revert it files waits for the next claim the cap allows.
- Idle ticks already ran `outcomeTick`: it sits before `next`, so it runs on every non-inject tick.
- What stops the check:
  - `outcomeTick` returns at once while Settings › Evolution is paused. The day-cap branch comes before the tick's own Settings check.
  - PAUSED and the quota pause are checked by the tick before the cap.
  - A run halt is handled by C5.
- **Test:** `C3: a change that goes live and then hits the day cap is measured on the next tick; the Settings pause, PAUSED and a run halt still stop it`. With changesPerDay 1:
  - the change goes live, then the next tick returns `cap` and has measured it, with its record written;
  - a `reverted` verdict on a cap tick files the revert;
  - with the Settings pause, PAUSED, the quota pause or a run halt, nothing is measured or recorded.

## C5: no Guard measure under a run halt, and no `halted` container per tick
- **Change:** `runHalted(fx)` (outcome-tick.ts) reads the mission CLI's `halted` only right before a measure would start. That is in `outcomeTick` after the skip rules, and in `chatCheckTick` (except `--now`).
  - A halt seen, or a failed check (fail closed), keeps both measures off for `HALT_RECHECK_MS` (10 min) without reading it again.
  - The skip is quiet: nothing is recorded, and a later tick retries.
  - On a plain tick, the outcome check now reads the halt before its measure; `next` only sees it afterwards.
- **Test:** `C5: no Guard measure starts under a run halt (outcome check and chat check); the halt is read once, not every tick; measured once it is lifted`.
  - 4 day-cap ticks under a halt: 0 measures, no record, exactly 1 `halted` call.
  - After the halt is lifted and 10 min pass, the outcome measure and the chat measure both run.
  - A plain tick under a halt measures nothing; once the halt is lifted, it measures and then claims.

## TDD
- **RED:** the three new tests, run against the previous implementation (revert.ts, outcome-tick.ts and loop.ts at d2a9f8d7, in a scratch copy, with only the `HALT_RECHECK_MS` export stubbed): `✖ C1 …`, `✖ C3 …`, `✖ C5 …`. Result: `ℹ tests 171, ℹ pass 168, ℹ fail 3`.
- **GREEN, commands and output:**
  - `node --test evolve/runner/*.test.ts` → `ℹ tests 532 ℹ pass 532 ℹ fail 0`
  - `node --test evolve/guard/*.test.ts evolve/outcomes/*.test.ts` → `ℹ tests 285 ℹ pass 285 ℹ fail 0`
  - `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve2-runner-bodies.test.ts test/evolve6-outcome-cli.test.ts test/evolve6-outcome-api.test.ts` → `Test Files 3 passed (3), Tests 47 passed (47)`
  - `cd server && npx tsc --noEmit -p .` → no output (clean)
  - `cd web && npx tsc --noEmit -p .` → no output (clean)

## The concerns after this round
- **C1, C3, C5: fixed.**
  - One leftover of C3: a revert filed on a day-cap tick is claimed only when the cap allows the next claim, because reverts count as claims. This is unchanged behaviour of the cap and is noted for the controller.
- **C2, C4, C6: accepted by the controller, unchanged.**

---

# Fix round 2 (ruling T4b-C7: a revert is exempt from the day cap) — commit `7485f118`

## Change
- **The cap no longer counts reverts.** `claimsToday` (loop.ts) skips claim lines with `origin: 'revert'`. A day with reverts still allows the full number of new changes, and the status's `changesToday` matches.
- **A capped tick on a step 6 image now goes on** (C6: `config` reports `outcomeEnabled`). It runs the normal steps:
  - the Settings pause;
  - `outcomeTick`;
  - the thumbs `fileRevertRequest`;
  - the went-live probe;
  - then `next --revert-only`.
- That claim takes a revert or nothing:
  - A revert is claimed and run as usual.
  - Nothing (or a halt, which `next` reports) → the tick ends `cap`, or `halted`, with no idea round. The chat check and the self-improvement cycle still run on the idle cap tick.
- **Inject runs and older images end at the cap as before.** `next` is never asked.
- **Defence in depth.** A CLI that ignored the flag and handed out a non-revert at the cap gets it put back with `finish requeue`: no claim line, nothing run, nothing counted.
- **Every other stop holds:**
  - the Settings pause (the tick's check);
  - PAUSED and the quota pause (read before the cap);
  - a run halt (`next` checks it, and the outcome check reads it before a measure, C5).
- **Mission CLI** (server/src/cli/evolve-missions.ts, protected): `next [--revert-only]`. It adds one `CLAIM_SQL` clause (`$4`: origin = 'revert'), checked again on the locked row. `next` now refuses any other argument with exit 2. `claimable` is unchanged (it passes `false`).
- **Host:** `MissionCli.next(o?: {revertOnly})`; effects.ts sends `--revert-only` only when asked.

## Covering tests
- **loop.test.ts:** `T4b-C7: a reverted verdict on a day-cap tick has its revert claimed in the same tick (next --revert-only), never new work`.
  - The revert goes live in the same tick, and the queued owner mission is not claimed.
  - The next tick is `cap`, and `claimsToday` is still 1.
  - With the Settings pause, a run halt or PAUSED, the revert is not claimed.
- **loop.test.ts:** `T4b-C7: reverts don't use up the cap for new changes`.
  - Two revert claims plus cap 1: a new change is still claimed.
  - That claim reaches the cap.
  - A CLI that ignores the flag: the mission is put back (requeue) and never run.
  - An older image: `cap` as before, and `next` is never called.
- **loop.test.ts:** `T4b-C7: a thumbs revert on a day-cap tick is claimed too`.
- **Changed to the new rule:** C3 (the cap tick's revert is now claimed: `change`) and C5 (a capped tick under a halt now ends `halted`, as `next --revert-only` reports it; still one `halted` read for the measures).
- **evolve6-outcome-cli.test.ts:** `next --revert-only … claims a revert mission or nothing; plain next is unchanged; any other argument is exit 2`.
- **evolve2-runner-bodies.test.ts:** `T4b-C7: at the day cap the outcome check's revert is claimed through the real next --revert-only; the queued owner mission is not`.

## TDD
- **RED:** the three loop tests, run against the previous loop.ts (dc94e75b) in a scratch copy: `✖ T4b-C7 …` ×3. The suite read `ℹ tests 174, ℹ pass 169, ℹ fail 5`; the other 2 failures are the C3 and C5 assertions changed to the new rule.

## Commands and output
- `node --test evolve/runner/*.test.ts` → `ℹ tests 535 ℹ pass 535 ℹ fail 0`
- `node --test evolve/guard/*.test.ts evolve/outcomes/*.test.ts` → `ℹ tests 285 ℹ pass 285 ℹ fail 0`
- `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve2-runner-bodies.test.ts test/evolve6-outcome-cli.test.ts test/evolve6-outcome-api.test.ts` → `Test Files 3 passed (3), Tests 49 passed (49)`
- `npx tsc --noEmit -p .` in server/ → exit 0; in web/ → exit 0

## Note for the review
This round touched the protected mission CLI (`next --revert-only`): there was no host-only way to claim only a revert. The runner sends the flag only to a step 6 image, and puts back anything else a CLI hands out at the cap.

---

# Task review fix round 1 (I1, M30) — commit `d61b4dbe` (on top of e5369a4f; Task 6's web/ and evolve3-web-parts files untouched)

## I1: the day rule and the persona cap also count the runner-history line (the durable record, written first)
- **The daily chat check.** `chatCheckedToday(records, history, now)` (outcome-tick.ts) counts the check as done today when outcomes.jsonl has a `chat` record from today OR runner-history has today's `event: 'outcome', outcome: 'chat'` line. `chatCheckTick` uses it, so a failed append never reruns the nine-answer check on the next tick.
- **The persona cap.**
  - `outcomeLine()` puts `personas: true` on the change's history verdict line, and `recordFromHistory` keeps it.
  - `manualMeasure` now writes a history line first: `{event: 'outcome', outcome: 'manual', commit, base, by: 'manual', personas?}`. Then it appends the record. `outcome: 'manual'` is never one of a change's verdicts, so the outcome check still measures that commit.
  - `personaRunsLeft(records, history, now)` replaces `personaCapLeft` at every call site: outcomeTick, manualMeasure, the tick's chat-break refusal, and the CLI's `once --inject-chat-break` refusal.
  - How it counts: for each run kind (change / manual) and commit, it takes the larger of the outcomes.jsonl count and the history-line count. So:
    - a run held in both sources counts once;
    - a run whose append failed still counts from its history line;
    - a run trimmed from history still counts from its record.
  - Only history lines whose outcome is a verdict or `manual` count. A chat line, or a journeys-only line (no `personas`), never uses a slot.
- No in-process memo was added: the history line survives a restart, a memo would not.
- **Remaining gap:** a crash between the Guard's end and the history line still frees one slot. That window is a few file writes.

## M30: the chat check reads the run halt only after its cheap checks
- `runHalted` now comes after the day rule, the secrets, `guardState` (a live commit) and `guardBusy`.
- In `outcomeTick` the ordering was already right. It reads the halt only right before a measure would start: after outcomes.jsonl, the went-live record, the done check, the skip rules and the diff. All of those are file or git reads; none starts a container.

## Covering tests (loop.test.ts)
- `I1: appendOutcome throws on the chat check, and the next tick does not measure again (the history line is the day rule)`: 3 ticks, 1 measure; the next UTC day runs again.
- `I1: appendOutcome throws on a persona A/B run, and the cap still counts it (its history outcome line carries personas)`:
  - 3 slots used plus a 4th run whose record append fails → `personaRunsLeft` = 0;
  - the next chat change is measured without `--personas`;
  - the chat-break demo is refused.
- `I1: the same for manualMeasure: a failed append still uses the slot (its manual history line), and that line never counts as the change's verdict`: 4 runs whose appends fail; the 5th is refused before the Guard runs.
- `I1: personaRunsLeft counts a run once whether outcomes.jsonl, runner-history or both hold it (per run kind and commit)`.
- `M30: with no live commit, or a busy Guard, an idle tick reads no run halt (the chat check's cheap checks come first)`: 0 `halted` calls. Also: a tick with nothing pending for the outcome check reads no halt.

## TDD
- **RED:** the 5 new tests, run against the previous outcome-tick.ts, loop.ts and cli.ts (7485f118) in a scratch copy, with `personaRunsLeft` stubbed to the old outcomes.jsonl-only rule. All 5 failed (`✖ I1 …` ×4, `✖ M30 …`). Result: `ℹ tests 179, ℹ pass 174, ℹ fail 5`.

## Commands and output
- `node --test evolve/runner/*.test.ts` → `ℹ tests 540 ℹ pass 540 ℹ fail 0`
- `node --test evolve/guard/*.test.ts evolve/outcomes/*.test.ts` → `ℹ tests 285 ℹ pass 285 ℹ fail 0`
- `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts test/evolve2-runner-bodies.test.ts test/evolve6-outcome-cli.test.ts test/evolve6-outcome-api.test.ts` → `Test Files 3 passed (3), Tests 49 passed (49)`
- `npx tsc --noEmit -p .` in server/ → exit 0; in web/ → exit 0
