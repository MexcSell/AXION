# Task 10 report: the step tick and the separation tests (S15-R1, R3, R9)

Status: DONE_WITH_CONCERNS
Branch evolve-step15, base 27aad191. Commits:
- f2625834: the CLI additions (claimed requests in step-state, the read-only step-events command), their wrappers, F4's event-counted cap, and F6's default --since.
- 239a7977: the step tick, its wiring into populationTick, and the separation tests.
- 5c65e7f8: a tick test that drives the real step functions, and the quiet window widened to 5 minutes.

## What I built

### Mission CLI (server/src/cli/evolve-missions.ts)
- `step-state` also answers `claimed: [{id, fn, claimedAt}]` (ruling R9). These are the step's requests in state `claimed`, oldest claim first. `claimedAt` is `updated_at`, which `step-request` sets on the claim. No params and no reason are returned. With no step it answers `claimed: []`.
- `step-events` is a new read-only command. stdin is `{number, kind?: F1..F6|note, since?: ISO}`. The answer is `{events: [{id, kind, at, actor, summary}], firstAt}`:
  - events are newest first, at most 500, with `at >= since`;
  - `id` is the bigserial as a string (`id::text`);
  - `firstAt` is `min(at)` over all of the step's events, with neither filter applied (null when there are none);
  - an unknown step is exit 1 `{error:'no_such_step'}`, and bad input is exit 2. The zod 4 messages do not quote the input; I checked this.
  - No text body is ever returned. It reads stdin, and it is listed in COMMANDS and STEP4_STDIN.

### Runner host types and wrappers
- `stepcli.ts` adds:
  - `StepClaimedRequest`, and `StepStateAnswer.claimed`;
  - `StepEventRow`, `STEP_EVENTS_MAX`, and the host copies `STEP_ACTOR_NAMES` and `STEP_EVENT_FN_NAMES`. These are pinned to the contract in evolve15-runner-copies, a non-DB test that passes.
  - `StepCli.stepEvents`.
- `effects.ts`:
  - `stepState` reads `claimed` (an absent key reads as `[]`; a bad row throws). It also refuses claimed requests when there is no step.
  - `stepEvents` checks every row: id digits, kind, actor, an ISO time, exactly the five keys, and the summary through `checkStepSummary`. It allows at most 500 rows and an ISO-or-null `firstAt`. Any failure throws a text that names only the command and its keys.

### F4 (ruling T6)
- The day's model-review cap is now `max(model-review events of today, local ledger)`:
  - The events are F4 events from `step-events` with `kind: 'F4'` and `since` set to 00:00 UTC, and `summary.model === true`.
  - They are read once for the up-front check, then again before each charge. `chargeCall` checks the ledger and that floor under its lock.
- If `step-events` fails, the run refuses: an event `{model:false, refused:'count'}` and exit 1, with no call and no charge.
- A run without `--model`, or with every part already reviewed, never reads the events.

### F6 (ruling T8)
- In live mode `--since` is optional. When it is left out, F6 uses `firstAt` from `step-events`, and the flag still overrides it.
- If there is no event yet, or the read fails, F6 refuses with exit 1 and a fixed text, and writes nothing.

### The tick (evolve/runner/steps/tick.ts)
`stepTick(fx, deps?)` returns `'none' | 'served' | 'published'` and never throws. The optional `deps` holds `steps`, `root`, `stepsDir`, and `fns` for test fakes.

When it runs:
- If the steps flag is not true, it returns `none` and makes no CLI call. When `steps` is not passed, the flag is read from config, and that is the only call.
- A memo makes a `none` known for `STEP_TICK_QUIET_MS` (5 min), during which there is no CLI call. A due F5 refresh is never covered by the memo.

On each tick:
- **Ruling R9.** Any claimed request whose `claimedAt` is more than an hour old is refused with "the runner restarted while serving it". This does not use up the tick's one action.

It then does at most one of these:
- **Publish.** A `pending-scrub` draft is published: the design, title and goal go through `stepScrubber`, are cut to their caps without splitting a surrogate pair, and are sent with `stepPublish`. If the scrubber cannot be built or the design is empty, nothing is published, a fixed line is logged once a day, and the requests are still served.
- **Serve the oldest pending request.**
  - F2 is refused: "F2 runs from the command line only".
  - Otherwise `parseStepRequest({...params, fn})` checks the request again. A stored `params.fn`, or a parsed fn that differs from the row's, is invalid. An invalid request is refused unclaimed with the fixed `TICK_REASONS.invalid`, and nothing runs.
  - A valid request is claimed, and the claim's own fn and params are parsed again.
  - **F1 (ruling R6):** the pool is resolved from the installed tree, its hash and count are compared with the rules, the reserve base is checked, `codePins(root)` is computed, and `stepFreeze` is called with `by` set to the requesting owner. Each failure has its own fixed reason.
  - **F3 to F6** run in process, with arguments built only from the parsed values. F3 gets `--base --n`. F4 gets `--from --to` when both are present, and `--model` when model is set. F5 and F6 get nothing.
  - The exit code becomes the mark: 0 is done; 1, 2, any other code, or a throw is refused, each with a fixed reason per function. The functions' out and err lines are dropped.
- **F5 refresh.** When the step has a `golive` record, F5 runs at most every `F5_REFRESH_MS` (10 min). The timer is stamped even when F5 fails, and also when F5 runs for a request.

Logging:
- Every log line and reason is a fixed text: a step number, a function name and an exit code at most. No ids and no error texts.

### Wiring (selfimprove.ts)
- `populationTick` calls `stepTick(fx, {steps: true})` after the screening and before the re-judge, only when `steps`. Any result other than `none` ends the tick with the new outcome `{kind:'self-improve', outcome:'step', step}`.
- Both idle early returns, the day-cap one and the budget one, also require `stepTickKnown(fx) === 'none'` when `steps` is true. Without this they hold for up to an hour, and the tick would never serve a request or refresh F5 while the day's cycles are used.
- `self-improve --now` prints a step result and exits 0. No change to cli.ts was needed.

## Tests

### Runner tests
- Command: `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts`
- Result: **1021 tests, 1020 pass, 0 fail, 1 skipped** (the root skip). The base was 996 with 1 skip.
- **tick.test.ts (14):**
  - no `steps` gives `none` with no call, or only the config call;
  - no step, and an unreadable step state (logged once, no error text);
  - a pending draft published scrubbed, with nothing else done that tick;
  - a scrubber that cannot be built publishes nothing, and requests are still served;
  - 12 hostile requests (a path, `;`, a 2 MB string, a negative count, a number as a string, an own `fn`, extra keys, a non-boolean model, a lone `from`, out-of-range n, bad F1 rules), each refused unclaimed with nothing run;
  - an F2 request refused;
  - valid F3, F4 (twice), F6 and F5 requests in order, with exact argv;
  - exit 1, exit 2 and a throw give fixed reasons;
  - a refused claim runs nothing;
  - an F1 request frozen with the pool and pins by the owner, and an F1 with a mismatched pool refused;
  - R9 at 61 minutes refused and 59 minutes left, then refused once past the hour;
  - F5 at most once per 10 minutes, including a failing F5, and never without golive;
  - the `stepTickKnown` memo;
  - the real function table, with no fakes, behind the tick. F3, F4 (`--from --to --model`) and F5 parse the tick's arguments and stop at their own step gates (exit 1, before any file, git, tmux or Guard access). F6 exits 2 for its missing flags. This shows the built argv is accepted by the real parsers.
- **separation.test.ts (3):**
  - One test feeds a fixture through the real writers: the 9xx ids sit in a committed set, a reserve, a qualified file in steps/915, and an F2 build output, with their missions, check names and judge paths. The writers are F2's build (fake child and docker), F3 (8 runs × 12 tasks), F4 (scope report and model review on a temp bare repo), F5 (one gitDir naming an id, which is never stored, and one clean gitDir), F6 (live, with ids in the title, an item and a failed check) and the tick (publish plus a hostile request). The test asserts that no id remains in any stored summary or text, shown line, publish body, reason or log. It also includes positive controls (`[task]` present) and a negative control on the checker. F3's summary has no `rates` key and no list longer than 5. F5's summary has exactly its 7 keys, including `changed`.
  - The pinned table lists come from SQL extracted from the source text, with each function body asserted non-empty:
    - signals reads `[mission_revisions, missions, run_halts]`;
    - strategy-evidence (`evidence` plus store `strategyEvidence`) reads `[mission_revisions, missions]`;
    - the idea context (`config` plus store `readSettings` and `revertRequests`) reads `[evolve_reverts, evolve_settings, evolve_thumbs, mission_revisions, missions]`.
    - None of them names `evolve_step`.
  - ideas.ts, signals.ts, strategy.ts and prompts.ts call no step wrapper or command.
- **selfimprove.test.ts (+3):**
  - with `steps: true` a served request ends the tick before the re-judge, and the next tick runs the re-judge;
  - without the flag there is no step call;
  - the early returns wait for `stepTickKnown`: there is no CLI call within the window, and after it a request is served;
  - `--now` exits 0 for a step result.
- **effects.test.ts (+2), f4-review.test.ts (+2), f6-release.test.ts (+1):** These cover the new wrappers, the event-counted cap (including a lost ledger, the ledger above the events, and a failed read that refuses while a scope-only run reads nothing), and F6's default `--since`. The existing F4 fake gained `stepEvents`, and the existing effects `stepState` test now expects `claimed: []`.

### Other checks
- `cd server && npx tsc --noEmit -p .` exits 0.
- These non-DB vitest files ran and pass (9 tests):
  - server/test/evolve15-runner-copies.test.ts
  - server/test/evolve15-runner-imports.test.ts
- Each entry module loads without an import-cycle TDZ error: cli.ts, loop.ts, selfimprove.ts, steps/tick.ts, steps/scrub.ts, screen.ts.

## DB tests the controller must run (I could not)
- `server/test/evolve15-step-events.test.ts` (new): claimed requests in step-state, the refusal of a claimed request, step-events (shape, order, kind and since filters, firstAt, the 500 cap via generate_series, no_such_step, bad input).
- `server/test/evolve15-step-cli.test.ts`: changed. The exact `step-state` shapes gained `claimed: []`, and the stdin command list gained `step-events`.
- `server/test/evolve2-runner-bodies.test.ts`: a type-only change, adding `stepEvents` to its unused-step stub.
- Suggested again because they read the same CLI: `server/test/evolve15-steps.test.ts`, `server/test/evolve15-screen-counts.test.ts`.

## Deviations
1. **`step-events` has no `outcome` field.** `evolve_step_events` has no such column. Deriving one from the summary would invent meaning, so the answer carries id, kind, at, actor and summary. Neither consumer needs an outcome: F4 reads `summary.model`, and F6 reads `firstAt`.
2. **`step-events` answers `firstAt`.** This is an unfiltered `min(at)`. With F5 refreshing every 10 minutes (about 144 events a day), the newest-first window of 500 loses the first event within days, so F6 could not otherwise find it.
3. **The tick serves F1 requests.** The brief lists F3 to F6, but ruling R6 in progress.md assigns the site freeze's F1 request to this tick.
4. **The F5 refresh follows the brief, not the older Task 7 ruling.** It runs every 10 minutes while golive is set, rather than "while the newest go-live request is open".
5. **stepTick takes an optional second parameter.** `deps` carries `steps`, `root`, `stepsDir` and `fns`. `stepTick(fx)` alone still matches the brief: it reads the flag from config.
6. **The populationTick early returns wait for `stepTickKnown`.** This is required for requests and the 10-minute refresh to happen while the day's cycles are used.

## Concerns
0. **The idle load is higher with steps on.** A fully idle runner (the day's cycles used, the re-judge and screening known none) now passes populationTick's early returns once per 5-minute window instead of about hourly. That costs one config read and about 8 mission CLI calls per window, observed in the fake as claimable, strategyActive, benchMargin, populationList, benchResults ×3 and stepState. I widened the window from 2 to 5 minutes to keep this low, so a request waits up to about 5 minutes in that state. The F5 refresh forces a pass every 10 minutes while golive is set.
1. **An F6 request from the site cannot succeed in step 15.** The contract gives F6 no parameters, and live F6 needs `--version`, `--next` and `--checks`. The tick runs it, and the exit 2 is refused with "F6 refused the arguments a request can carry (exit 2); run it from the command line". The Steps tab offers the F6 button anyway.
2. **The call site waits behind many gates**, as the brief places it. Self-improvement off or paused, the usage courtesy, the cooling-off, any bench stop (including a claimable mission), an open one-off, and every open screening chunk all come first. While batches A and B run (hours), drafts, requests and the F5 refresh wait.
3. **The F5 refresh adds about 144 F5 events a day while golive is set.** The Steps tab shows the newest 200 events, so other events scroll off quickly during that window.
4. **The publish step writes no event.** It only logs one line. The design does not ask for one.
5. **The F2 screening refusal event was not driven through the separation test.** It is a constant `{refused: 'pins'|'pool'|'rules'}` with no text, so no input can reach it. Its harness lives in screen.test.ts.

## Fix round 1
Base: HEAD 2a63f824 (the coordinator merged live evolve/main). Commits:
- 37a50e4e: I1, the F5 digest.
- a32d2d0e: I2, the split, plus M1, M2, M3, M5 and M7.
- d4a06d40: M10, CLI and DB test.
- ae953908: follow-ups.

- **I1 (ruling T10 c6)**
  - `f5-golive.ts` gains an internal option `F5Options = { onlyOnDifference?, wrote? }`. It is not an argv flag, and the argument parser never sets it.
  - `refresh(fx, io)` is the only caller that passes `onlyOnDifference: true`. It returns `{code, wrote}`.
  - `golive.state` now keeps `digest`. The digest is the event summary without `changed` (sorted key/value JSON), then `#`, then the first 12 hex of sha256 of the line (or of '' when there is no line).
  - The timed refresh writes an event only when `changed` is true or the digest differs. Otherwise there is no event and no per-run log line.
  - F5 from a request or the CLI always writes.
  - When a value is unreadable, the state keeps the previous triple (or an empty one) together with the new digest. The baseline does not move, and an unreadable state writes once, not every 10 minutes.
  - Tests:
    - three identical refreshes give one event;
    - a moved triple gives a new event with `changed: true`, and the next refresh gives none;
    - a check flip gives a new event, and flipping back gives another;
    - a line letter change gives a new event;
    - a CLI or request run with nothing changed still writes;
    - the unreadable-triple case;
    - a realIo round-trip of a digest-only state and of a full state.
- **I2 (ruling T10 I2)**
  - `stepTick(fx, {part: 'early'|'late'|'all'})` (default `all`, which runs early then late) keeps a separate quiet memo per part. `stepTickKnown(fx, part)`.
  - **Early part:** each stale claim is refused on its own. Then at most one of:
    - publish a pending draft;
    - the oldest early-class request: F2, F6 and invalid requests are refused unclaimed (F6 with the new `TICK_REASONS.f6` "F6 runs from the command line in this step", M5); an F1 freeze or an F5 request is claimed and served;
    - the timed F5 refresh, via `f5.refresh`. It counts as `served` only when it wrote; otherwise it is `none` with no log line. A non-zero exit that wrote nothing logs one fixed line a day.
  - **Late part:** the oldest F3 or F4 request.
  - **Wiring:**
    - `selfImproveTick` runs the early part right after the inject check whenever `config.steps === true`, before the switch, the Settings pause, the courtesy and everything in populationTick. A spent tick returns `{outcome: 'step'}`.
    - populationTick runs the late part where the whole tick used to run, so F4 keeps the courtesy.
    - The early returns wait on `stepTickKnown(fx, 'late')`.
    - F6 is no longer in the tick's function table (the f6 import is dropped).
  - **Test-only hook:** `setStepTickTestDeps(fx, deps)` is a WeakMap keyed by fx, which production never sets. It lets the selfimprove tests inject a temporary root and steps dir, the fake functions and the fake refresh, so nothing under /srv is read.
  - **Tests:**
    - with self-improvement off, and separately paused: a draft is published, then an F1 request is claimed and answered (the freeze path ran), and the F3 request is never served;
    - during the cooling-off the F5 refresh runs twice, 10 minutes apart, and the F3 request waits;
    - the late part runs after screening and before the re-judge (F4 request);
    - a part-isolation test: the late part does no publish, F5, refresh or stale claim, and the early part never runs F3 or F4;
    - the real-functions test now runs per part.
- **M1:** with no step, both parts are known `none` for `STEP_NONE_QUIET_MS` (1 h). Tested at 1 h - 1 ms and 1 h.
- **M2:** a step-events answer of `STEP_EVENTS_MAX` (500) rows counts as unreadable, so F4 refuses the model call and writes the `count` refusal event. Tested with 500 rows (refused) and 490 rows (runs). The F4 test's fake now caps at 500 like the CLI.
- **M3:** a try/catch around each stale claim, with one fixed onceADay line. Test: a throwing refusal of the first claim still refuses the second, and the tick still serves.
- **M7:** a publish the CLI refuses ends the early part with `none`, and no request is served in that part.
- **M10:**
  - step-events `since` now uses the CLI's strict `isoTime` (ISO-8601 UTC with milliseconds, a valid date). Any other form is bad input (exit 2).
  - DB test cases are added: no millis, a date only, a `+01:00` offset, 02-30 and an RFC 1123 date are each exit 2; `2026-12-10T00:00:00.000Z` is accepted.
  - The runner's callers already send the strict form. No other caller of step-events exists in server/src or web/src.
- M4, M6, M8 and M9 are left as instructed.

**Tests (me):**
- runner `node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 1030 tests, 1029 pass, 0 fail, 1 skipped (root);
- `cd server && npx tsc --noEmit -p .`: 0;
- non-DB vitest `evolve15-runner-imports` and `evolve15-runner-copies`: 9/9.

**DB test files for the controller to run:**
- `server/test/evolve15-step-events.test.ts` (changed this round: M10);
- `server/test/evolve15-step-cli.test.ts`;
- `server/test/evolve15-steps.test.ts`;
- `server/test/evolve15-screen-counts.test.ts`;
- `server/test/evolve2-runner-bodies.test.ts`;
- `server/test/evolve3-api.test.ts` and `server/test/evolve4-strategy-store.test.ts` (both import runner code; unchanged this round, listed for completeness).

**Concerns updated:**
- Concerns 1 to 3 above are resolved by I1, I2 and ruling c3: F6 is refused unclaimed, the early part runs before every gate, and the refresh writes only on a difference.
- Concern 0 is reduced. A part with no step is quiet for 1 h, and the early part asks only `step-state` once per 5-minute window. The late part's pass through populationTick's early returns is unchanged.
- **New:** both parts read `step-state` in a tick where the early part did nothing, so there are two reads per window.
- **New:** a step created from the CLI while no step existed is noticed within the hour (M1).
