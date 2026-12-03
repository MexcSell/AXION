# Step 8 final fix wave: report

**Status:** DONE_WITH_CONCERNS. The concerns are small and listed at the end.
**Base:** 6a6eb83a. **Branch:** evolve-step8 (/home/luca/AXION-s6).

**Commits:**
- 348ea552 `evolve(8): final review: the re-judge always ends (F1-F3), redacted rewriteStored (F5), stopped repeat runs count for S7-R12 (F6), the race against a non-whole mean (F7), stale texts (F10)`
- d6376f2d `evolve(8): final review: the population-path bodies test expects the sequential cycle's repeat run and decision (F4)`
- 88d9387f `evolve(8): final review: a re-judge reason is labelled once in axion-evolve population and the pool chip tooltip (F8)`
- 042c7cd4 `evolve(8): final review: the evidence collector counts closer (F9)`
- c5c570db `evolve(8): final review: tests: the active's own rejudge holdout is reused within the day (F3); a give-up counts 2 done runs and names their ids (F2)` (test only, after self-review)

## Per item

### F1: "started" from runner-history; started members first
**What changed (`evolve/runner/rejudge.ts`):**
- New `rejudgeStarts(h, base)` returns the first `bench` start line of purpose `rejudge` for each version on the base, in any outcome. The bench's start line has no `base` field, so it is matched by its reason suffix ` on <base[0..12]>` (`<n> tasks on <base12>`).
- A member is **started** when such a line exists **or** it has ≥ 1 done rejudge run. The second condition keeps the existing "a started member (a done rejudge run, no history line) runs whatever the budget" case.
- `started` is computed for every queued member. The started members go first, in d1 order, then the others. `rejudgeBudget` gets `started` for the head member.
- The history is read once per call and reused for the cap line's dedup and `stoppedToday`.

**Tests (`selfimprove.test.ts`):**
- `step 8 (final review F1): two stopped rejudge runs past 15 minutes never cut the started member: the next day it continues and is decided`. This uses real stopped runs: a mission becomes claimable mid-run, 8 min a task, 16 rejudge minutes in total. The same day it waits. The next day v1 is decided `active` (runs 2, mean 4) and no `rejudge-ended` line is written.
- `step 8 (final review F1): a started member is taken first and never cut by a budget, even when another has the higher d1; a start line on another base does not count`. v3 has a start line yesterday, and the week is at 230 and the cap at 16. v1 has a start line on another base. v3 is re-judged first and only v3 runs.

**RED (before the fix):**
- `two stopped today: it waits`: actual `undefined`. The cap already cut v1 on the same day, because the budget is checked before S7-R12.
- `+ 'budget' - 'rejudge'`.

### F2: every failure route ends
**What changed (`rejudge.ts`):**
- **(a) A throw anywhere in `step`.** `rejudgeStep`'s catch now sets the base's wait day: `waitDay` was lifted to module level as `waitForTomorrow(fx, base)`. The log reads "…; the re-judge waits for tomorrow", replacing "tried again at the next idle tick".
- **(a) A run that errors before its start line.** `runBench` and `cachedOrRun` get `onStart`; `cachedOrRun` gained an optional `onStart` passthrough in `selfimprove.ts`. `notDone` waits for the next UTC day when `error` comes without a start, with the log "… failed before it started; the re-judge waits for tomorrow".
- **The read-back throw.** It now just throws, and the catch waits. Its message dropped the duplicated "waits for tomorrow".
- **(b) The give-up.**
  - `REJUDGE_GIVE_UP_DAYS = 2`. A started member with a start line is given up when `floor(now/day) − floor(firstStart/day) ≥ 2`, so it gets the start day and the next.
  - This is checked before the budget and before S7-R12, so no run starts.
  - It writes `strategy-rejudge` `refused` with the reason `re-judged: refused: the re-judge could not be completed in 2 days (<k> of up to 3 runs done)`, where k = `ms.runs`. It also writes the pool row and one `population` line `rejudge`. `rejudged_at` is set, so it is durable.
  - If the give-up write throws or is refused (any refusal), the log reads `v<v> could not be given up (strategy-rejudge refused: <code>); skipped for today`. The member is skipped for the UTC day in memory (`skipDay`), and the queue moves on in the same call: the next member, or `none`, after which cycles run.
- `write` takes the version and the score as arguments, so the give-up and the decision share it. The decision path's refusal handling is unchanged.

**Tests:**
- `step 8 (final review F2): a throw in a re-judge call waits for the next UTC day (no CLI read until then); the next day it runs`. bench-usage throws.
  - RED: the log said "tried again at the next idle tick".
  - Mutation RED for the wait itself: with `waitForTomorrow` removed from `rejudgeStep`'s catch, the test fails at `a waiting tick reads no population command` (actual 28, expected 21). Restored, and `git diff` showed it clean.
- `step 8 (final review F2): a run that fails before bench-start (no start line) waits for the next UTC day; the next day it runs`. There are no secrets, so the bench refuses before its start line.
  - RED: the log had no "failed before it started", and the old code retried every tick.
  - Mutation RED for the wait: with `waitForTomorrow` removed from `notDone`, the second tick the same day returns `'stopped'` instead of `'skipped'`, because it tries again. Restored, and `git diff` showed it clean.
- `step 8 (final review F2): a run missing from its read-back waits for the day; 2 UTC days after its first start the member is given up durably; the queue moves on and cycles run`.
  - On day D it is skipped and a waiting tick reads nothing.
  - On D+1 it tries once more.
  - On D+2 it is given up with no bench run: refused, `GIVE_UP(1)`, `rejudgedAt` set, one `rejudge` line.
  - The next tick runs the cycle.
  - RED: `+ rejudge: 'skipped' - rejudge: 'decided'`.
- `step 8 (final review F2): a member whose runs keep failing is given up 2 UTC days after its first start; a failed give-up write skips it for that day only`.
  - Guard errors give 2 a day on two days, and cycles wait.
  - On D+2 the give-up write is refused `internal`. That is logged, and the cycle runs the same tick.
  - On D+3 the give-up is written. No v1 run happens after its 2 days.
  - RED: `{"rejudge":"stopped"}` on D+2. The old code keeps running v1, bypassing the cap.
- Anti-gaming: `step 8: no task id, per-task result or repeat subset in any reason` gains a 7th re-judge fake, the give-up: v1's start line is 2 UTC days old. The test checks the exact give-up reason, no bench run and one `rejudge` line. The existing loop checks history lines, `strategyRejudge` bodies, pool rows, re-judge logs and the reason through `proposerPrompt`/`decisionsOf`.
  - Mutation check: I appended a task id to the give-up reason, and the test failed (`t202 in {"…outcome":"rejudge"…`). The file was then restored, and `cmp` confirmed it.
- `step 8 (final review F3, F2): the active's own rejudge holdout is reused within the day too; a give-up counts the done runs and names their ids` (commit c5c570db), second part: a stored done run 2 and a start line 2 UTC days old. The give-up runs nothing and writes `GIVE_UP(2)` = `(2 of up to 3 runs done)`, with runs 2, mean 3.5 and `runIds` `[seed run, run 2]`.

### F3: re-judge holdouts reused within the UTC day
**What changed (`rejudge.ts`):**
- `holdMemo` is keyed `base|version|UTC day` and stores done holdout outcomes for both the member and the active, run id included.
- The next call that day reuses an outcome ("… holdout of today is reused (<run id>)"), so `bench.runIds` keeps the holdout run id. Entries from other days are dropped on each set.
- This is in memory, so a restart may still rerun a holdout. That is disclosed, as ruled; there is no server change.

**Test:** `step 8 (final review F3): the re-judge holdouts are reused within the UTC day: an owner stop after both holdouts, then the next call runs no holdout and writes`.
- The switch goes off once, during the member's holdout; the active's holdout is cached. The first call returns `skipped` with no write.
- The next call the same day starts no bench run and writes `active` with holdout 1/1, and `runIds` includes the holdout's id.
- RED: `no holdout run again: + [[1,'holdout','rejudge']] - []`.

**Second test** (commit c5c570db), first part: the active's side. There is no cached holdout of the active (v2's seed holdout row is dropped), so its holdout is a `rejudge` run. The switch goes off once while that run is judged. The next call the same day starts no bench run and writes `active`.
- Mutation RED: limiting the reuse to the member (`kept && s.version === v`) fails it with `neither holdout runs again`. Restored, and `git diff` showed it clean.

### F4: server bodies test
**What changed (`server/test/evolve2-runner-bodies.test.ts`, "promote, rollback, and a cooling-off at the decision (the population path)"):**
- The expected run rows include the child's `repeat` train run (solved 2, total 2) between its train run and its holdout.
- The decide body's bench has `[runs, meanSolved, againstMean] = [2, 3, 1]`. The stored bench (`evolve_strategies.bench`) is checked the same way, plus `againstVersion` 1. The runner's parsed `strategy-list` view drops these keys, so the DB row is read.
- The decision reason is now exact: `promoted: mean 3.0 over 2 runs vs 1.0 (+2 needed); holdout 1 vs 0, engineer 0 vs 0 min`. It replaces the step 7 `2 wins, 0 losses`, which was the next failure after line 1002.
- The comment is updated to the sequential rule.

RED: line 1002 `+ "purpose": "repeat" …`, then line 1012 `expected 'promoted: mean 3.0 over 2 runs vs 1.0…' to match /^promoted: 2 wins, 0 losses…/`.

### F5: rewriteStored redacts inside
**What changed (`popcycle.ts`):** the catch reads `fx.secrets()` and logs `capGuidance(msg(e), secrets)`. With no secrets it logs "details withheld: no secrets to redact them with", as bench.ts does.

**Test:** `step 8 (final review F5): rewriteStored redacts what it logs, whatever log it is given`. It calls `rewriteStored` directly with a non-redacting log and a `populationSet` that throws a text holding the secret, then checks `noSecret(logs)`.

RED: `a form of the secret leaked`.

### F6: a stopped repeat run counts as a stopped cycle run
**What changed (`selfimprove.ts` populationTick):**
- `stopped = stoppedToday(h, 'cycle') + stoppedToday(h, 'repeat')`.
- The log line now reads "… cycle runs stopped or failed today (a repeat run counts as its cycle's; at most 2, S7-R12)". The step 7 test's regex still matches.

**Test:** `step 8 (final review F6): a stopped repeat run counts as a stopped cycle run (S7-R12): one of each today waits for tomorrow; one alone does not`.
- It uses bench lines only, with no self-improve line, and asserts that `cyclesToday` is 0, so the day cap is not what stops it.
- RED: `+ { outcome: 'refused', version: 4 } - null`.

### F7: the race against a non-whole mean; activeJoinsPool with a scored active
**Test only** (existing behaviour): `step 8 (final review F7): the race against a mean that is not whole (5.5 → floor 5): …`.
- **Fixture.** The fixture has 8 train tasks. With N = 6 the bar is 3 under floor, round and unfloored alike, so N = 6 could not tell them apart. The active's A/A runs solve 5 and 6 (mean 5.5, floor 5), so the bar is min(4, 3) = 3.
- **Race results.**
  - A child solving nothing is raced out after 6 judged: "raced out: 0 solved with 2 left can no longer reach 3 of 8".
  - A child solving one is raced out after 7.
- **activeJoinsPool.** A rowless active v1 with its own seed run (4 of 6) joins in the cooling-off with `[1, true, 4/6, 4, 1, 4]` and the reason "… (mean 4.0 over 1 run)".
- **RED by mutation.** The test passes on the current code, so RED comes from mutating `popcycle.ts:450`, one file mutated twice. It was restored, and `git diff` showed popcycle.ts clean.
  - `Math.round(A.mean)` gives `[5, 'raced out: 0 solved with 3 left can no longer reach 4 of 8']`, and the test fails.
  - Unfloored `A.mean` gives `[5, '… reach 3.5 of 8']`, and the test fails.

### F8: the doubled "re-judged: " prefix
**What changed:**
- `evolve/runner/cli.ts` (`rejudgedText`) and `web/src/features/evolution/Population.tsx` (the chip tooltip) add the `re-judged: ` label only when the reason does not already start with `re-judged`.
- The CLI cuts the labelled text to 120 characters.

**Tests:**
- `cli.test.ts` "population prints each member's mean …" uses a real-shaped reason, `re-judged: refused: mean x…`. It expects one label and asserts `!/re-judged: re-judged/`.
  - RED: `… re-judged: re-judged: refused: mean xxx…`.
- `web/scripts/api-evolve-population.mjs` expects `· re-judged on 2 more runs` (the e2e fixture's reason once) and `!/re-judged: re-judged/` on v3's title.
  - E2E PASS line: `Pool: v3 carries data-rejudged with its reason in the tooltip, v1 does not — v3 · … · live changes: 0 built · 0 kept · 0 reverted · re-judged on 2 more runs: mean 8.5 of 12 …`.

### F9: evidence collector (`web/docs/evolve/step8-evidence/collect.mjs`)
- **M8-1.** The lookbehind is now `(?<![A-Za-z0-9])`, so "-t153" is counted. The right boundary still excludes `-`, so `t148` inside `t148-151` is that id. I checked this with a scratch snippet: `B-t153` gives 1, `t148-151` gives 1, `xt148` gives 0 and `t1480` gives 0.
- **M8-2.** A note prints how many tasks.json ids do not match the pattern. It never names them.
- **M8-4.**
  - `merge-base --is-ancestor` runs through `execFileSync('git', [...])`, and exit 1 ("NO") is told apart from a failure.
  - Only commit-id-shaped values reach git; any others are counted as "not a commit id: not checked, CHECK".
  - The `sh -c` call is gone.
- **Check 6.** It adds `evolve_strategies.bench` (`bench::text`) and the `evolve.strategy.rejudge` audit `detail::text`, a superset of previousReason and bench. Both are counts only. `dbField` takes an optional "missing" text for these two (they exist before go-live).
- **Verification:** `node --check web/docs/evolve/step8-evidence/collect.mjs` gives `check-ok`. Not run, because it reads /srv.

### F10: stale texts
- `cli.ts` header: "(a cycle counts toward it; the one-off work and a re-judge never do)".
- `bench.ts`: the stray JSDoc above `BENCH_PURPOSES` is merged into `SELF_IMPROVE_PURPOSES`'s JSDoc, which now names repeat and rejudge too.
- `population.ts`: the `FULL_PURPOSES`/`SUBSET_PURPOSES` comment no longer says "gains the subset values in a later task".
- These are comments only and are covered by the full suite.

## Verification
After the first four commits:
- `node --test evolve/runner/*.test.ts`: `ℹ tests 699`, `ℹ pass 699`, `ℹ fail 0`, exit 0. Grepping for warning or deprecat finds 0 lines.
- `cd server && npx tsc --noEmit -p .`: exit 0. `cd web && npx tsc --noEmit -p .`: exit 0.
- An ad-hoc tsc (the server's options, including `selfimprove.test.ts`, `rejudge.ts`, `cli.ts` and `cli.test.ts`) exits 0. It first caught `never` narrowing from `assert.deepEqual(f.rejudges, [])` in two new tests; those were replaced with `.length` checks.
- `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve2-runner-bodies.test.ts test/evolve8-judge-store.test.ts test/evolve8-judge-cli.test.ts`: `Test Files 3 passed (3)`, `Tests 43 passed (43)`.
- `cd web && ./scripts/api-e2e.sh api-evolve-population.mjs`: rc 0, 75 PASS, 0 FAIL, "all checks passed", "PASS no page errors".
- GREEN for the new tests: the pattern `final review F[1-7]|no task id…` matched 14 tests, all passing (`ℹ pass 14`, `ℹ fail 0`). They are the 10 new step 8 final-review tests, the anti-gaming test, and 3 older step 7 tests whose names also match "final review F".

After the fifth commit (c5c570db, test only):
- `node --test evolve/runner/*.test.ts`: `ℹ tests 700`, `ℹ pass 700`, `ℹ fail 0`.
- The ad-hoc tsc exits 0.
- No other file changed, so the server, web and e2e results above stand.

Self-review greps:
- `stoppedToday(` outside tests is called only in `oneoff.ts` (aa/seed, per purpose), `selfimprove.ts` (now cycle + repeat) and `rejudge.ts`. No other place counts `cycle` alone.
- `rejudgeReason` is rendered only in `cli.ts` and `Population.tsx`, and both now use the label helper. The rest are parsers and DTOs.

## Files changed
- `evolve/runner/rejudge.ts`
- `evolve/runner/selfimprove.ts`
- `evolve/runner/popcycle.ts`
- `evolve/runner/bench.ts`
- `evolve/runner/population.ts`
- `evolve/runner/cli.ts`
- `evolve/runner/selfimprove.test.ts`
- `evolve/runner/cli.test.ts`
- `server/test/evolve2-runner-bodies.test.ts`
- `web/src/features/evolution/Population.tsx`
- `web/scripts/api-evolve-population.mjs`
- `web/docs/evolve/step8-evidence/collect.mjs`

## Concerns and disclosures
1. **A member with no start line has no 2-day clock.** This covers a persistent pre-start error, a throw before its first run, or an empty repeat subset whose write keeps failing. Ruling (b) is keyed on the start line, so such a member still waits one UTC day at a time and holds cycles on each of those days. It does end daily, but nothing records it durably. I implemented the ruling as written and did not widen it.
2. **F3 is in memory.** A restart between the holdouts and the write runs the member's holdout again, as ruled (no server change).
3. **"Started" depends on the start line's reason text.** It matches the bench start line's reason suffix (` on <base12>`), because the start line has no `base` field. I did not add `base` to the bench line, to keep bench.ts behaviour unchanged. If that reason text ever changes, `rejudgeStarts` must change with it. A test pins it: a start line from another base does not count.
4. **A give-up write fails on any refusal, including `cooling_off`/`active_changed`.** Each skips the member for the UTC day, as ruled ("if that write itself fails"), instead of retrying at the next tick.
5. **F6's log text** now adds "(a repeat run counts as its cycle's; …)". The step 7 test's regex still matches.
6. **TDD order.** I wrote and saved RED for F1, F2, F3, F5, F6 and F8 before each fix. F7 is existing behaviour, so its RED is by mutation. F4 was a failing test fixed by updating its expectations.

---

## Addendum: the controller's clarification of F2 (commit 67f9bd33)

**Commit:** 67f9bd33 `evolve(8): final review: a re-judge failure pauses the re-judge for the UTC day without holding cycles; 2 failing days give the member up durably (F2, clarified)`. It changes `evolve/runner/rejudge.ts` and `evolve/runner/selfimprove.test.ts`.

### What changed
- **The re-judge pauses without holding cycles.** "Waits for the next UTC day" now means the re-judge pauses and cycles still run. `waitDay` keeps `{ day, hold }`. While a pause lasts (`hold` false), the call answers `none`, so the day's cycle may run under its own rules.
  - **Pause causes:** a throw (before or while a member is judged), a run that fails before its start line, and a failed or unknown `strategy-rejudge` write on the decision path.
  - **The one wait that still holds:** S7-R12's 2 stopped or failed rejudge runs today (`hold` true) still answer `skipped`, so cycles wait, as the Task 6 brief says.
  - **The failing call itself** still returns its own result: `skipped` for a throw, `stopped` for a pre-start error. Later calls that day return `none`.
- **A durable end for a member that never starts.**
  - Every failure that pauses the re-judge once a member is chosen writes one `population` line `{ outcome: 'rejudge-error', version, reason }`. The reason is fixed and counts-only and never holds an error text, for example:
    - `v1's re-judge run failed before it started; the re-judge waits for tomorrow`
    - `the re-judge of v1 stopped on an error; the re-judge waits for tomorrow`
  - The error text goes only to the redacted log.
  - A member with such lines on 2 distinct UTC days (read from runner-history, so it survives a restart) is given up with the same durable F2(b) refusal: `re-judged: refused: the re-judge could not be completed in 2 days (<k> of up to 3 runs done)`.
  - This happens at once on the second failing day, from inside the failing call. It is also checked in the head-selection loop next to the started-2-days rule.
  - If the give-up write fails, the member is skipped for the day, as before.
- **Code shape.** The head member's work is now `judge(v)` inside `step`, wrapped in `try/catch`, which routes a member's throw to `failed(v, …)`. `notDone` became a closure. Inside the `try` every `return` awaits.
- **Started match.** The match is unchanged; a test now pins the reason format it depends on.

### Tests
**Rewritten for the new semantics** (`selfimprove.test.ts`):
- `… a throw in a re-judge call pauses the re-judge for the UTC day: the day's cycle runs; the next day it runs`.
- `… a member that fails before any start pauses the re-judge (the day's cycle runs); on its second failing UTC day it is given up durably, then cycles run`. There are no secrets, so the bench refuses before its start line.
  - On day D: `stopped`, then one `rejudge-error` line, then the same day's cycle runs (`propose`).
  - On D+1 it fails again and is given up at once, with `decided`, `GIVE_UP(1)`, `rejudgedAt` set, 2 error lines and never a rejudge bench run.
  - Then the next cycle runs.
- `… a run missing from its read-back pauses the re-judge (the day's cycle runs); its second failing UTC day gives it up durably; then cycles run`. This is now given up on D+1, its second failing day, instead of D+2.

**New:** `step 8 (final review F1): the bench start line names its base the way rejudgeStarts reads it`. The start lines are `3 tasks on <base12>` and `1 tasks on <base12>`, `rejudgeStarts` finds v1 on the base and nothing on another base.
- It passes on the old code, because it is a pin. Mutation check: changing bench.ts's start reason to `…tasks, base <base12>` makes it fail (`ℹ fail 1`). Restored, and `git diff` showed it clean.

**Anti-gaming test:** an 8th re-judge fake covers this route. It has yesterday's `rejudge-error` line for v1 and fails before starting today. Expected: `refused` with `GIVE_UP(1)`, 0 bench starts and 2 error lines. The loop checks every population line, body, row, log and prompt for task ids.

**RED:** the new and changed tests were run against the previous `rejudge.ts` (`git show c5c570db:…`), and the file was then restored and checked with `cmp`.
- The anti-gaming test failed with `actual [..., 'refused', ''] expected [..., 'refused', 'refused']`.
- The throw test failed: the log had no `(cycles may run)`.
- The pre-start test failed: the old code had no such log text and no error line.
- The read-back test failed: `actual [] expected [[1, 'the re-judge of v1 stopped on an error; …']]`.

**Typecheck:** a hoisted function lost TypeScript's narrowing of `A`, so it is now an explicitly typed `const A: MeanScore`.

### Verification
- `node --test evolve/runner/*.test.ts`: `ℹ tests 701`, `ℹ pass 701`, `ℹ fail 0`. Grepping for warning or deprecat finds 0 lines.
- `cd server && npx tsc --noEmit -p .`: exit 0. `cd web && npx tsc --noEmit -p .`: exit 0. The ad-hoc tsc including the runner test files: exit 0.
- `cd server && node node_modules/vitest/vitest.mjs run --config vitest.config.ts --maxWorkers=4 test/evolve2-runner-bodies.test.ts test/evolve8-judge-store.test.ts test/evolve8-judge-cli.test.ts`: `Tests 43 passed (43)`.
- I did not rerun the e2e: no web or UI file changed.

### Concerns (updated)
- **Concern 1 is resolved.** A member that fails before any start no longer holds cycles, and its second failing UTC day ends it durably.
- **A throw before any member is chosen** (a history read, a CLI read before the queue) pauses the re-judge for the day without a line. That pause does not hold cycles. A population load that throws already answers `none` (the cycle decides).
- **A failed or unknown decision write** is treated as a pause (`none` afterwards), like the other failures of ruling (a). It also writes a `rejudge-error` line that counts toward the 2 days.
- **S7-R12's 2 stopped or failed started runs still hold cycles for the day,** as in the Task 6 brief. A started member is bounded by the started-2-days give-up.
