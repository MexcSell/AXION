# Step 16 final review: fix wave report

Worktree `/home/luca/AXION-s16-fix`, branch `s16-fix`, from evolve-step16 `9104b874`. 14 commits, `0ec1b096..ede08aec`. Every finding in the controller's list is fixed, and nothing outside the list. Outside the pinned files, the fixes also touch `evolve/runner/effects.ts` and `evolve/runner/bench.ts` (the `transient` mark, for M8) and the shared contract `StepRequestDto` (optional `phase` and `attempt`, for M6).

Line numbers below are at `ede08aec`, from `git diff -U0 9104b874..HEAD`.

The fixes add no migration: everything is in code. The step 15 rules hash is untouched (`canonicalJson` is unchanged, and `evolve16-contract` passes). No allowlist line was added.

## Commits

| sha | finding |
|---|---|
| 0ec1b096 | M1: RuntimeMaxSec on the build unit |
| fe1bad5c | I-1 (runner side), M2 and the Task 8 minor (plan.ts) |
| 2866a7d1 | M8 and the Task 4 minor (screen.ts, effects.ts, bench.ts) |
| 757096a0 | I-2 (select.ts) |
| fd904dc2 | M9 (rules.test.ts) |
| a6c7a63f | I-1 (server side), I-3 (server route and CLI), and phase/attempt on StepRequestDto for M6 |
| 1f767e0f | M5, and the runner side of I-3 (tick.test) |
| 76bff3e2 | coverage.test setup: the running build gets a claimed F2 (follows I-1) |
| 4cb8cdd0 | M6 (web, browser script stub) |
| f0c27212 | M3 (install.sh, install-lib.sh) |
| 782c3d29 | Task 10 minor (rehearse.ts) |
| 3a34f14a | the M6 browser check reads the view field by field |
| 6a744f84 | M8 at select: a transient build pool read waits before the select claim (plan.ts) |
| ede08aec | M1: the limit's comment names its sources (no code change) |

## Per finding

### I-1: a build can stay `running` with no owner action left

**Runner: `evolve/runner/steps/plan.ts` `advance()`, +546..563.**

New rule, checked before the existing "unmarked failed" rule. It catches a `running` phase that meets all of these conditions:
- the phase is build, select or report;
- it has a `start` mark at attempt k;
- its request at (phase, k) is `refused` or `done`;
- it has no open request at k.

Such a phase gets the failed mark with the new fixed reason `PLAN_REASONS.requestEnded` = "the phase request ended without a result" (plan.ts +73).

For build, the unit is handled first, as `build()` does:
- systemd is asked; no answer is a Wait, and nothing is marked;
- an active unit is stopped, and one that stays is asked again next tick;
- the trial leftovers are removed, and the mark carries `left`.

**Write order checked.** Every plan path writes the phase's done or failed mark before it closes the request: `fail()` (+294..297) marks, then finishes; the select, report and build ends mark done, then finish; `claimed()` answers a restart from the mark. `mark()` throws on a refused write, so the request is never closed without its mark. The other request writers are tick.ts's stale-claim refusal, which skips plan requests, plan.ts's no-plan refusal, which runs only on a step that is not frozen, and endStep, which ends the step. So "start mark, request closed, no mark" only arises from a hand outside the runner or a crash between the two writes of a refusal, which is what the rule is for.

**Decision: batch phases are excluded.** Their request is `done` at the start by design (`pending()` case `plan` and `claimed()`), and their end comes from batchStatus. Including them would fail every retried batch.

**Server: `server/src/evolve-loop/steps.ts` `planView`, +132..145.** `buildRunning` now also needs an F2 request with phase `build` at the running attempt in `pending` or `claimed`. So Abandon is allowed, and Stop is refused as not running, for a start whose request ended.

**Tests:**
- plan.test.ts: "final review I-1: a running build whose request ended …", which covers:
  - systemd down: wait, no mark;
  - the stop, the leftovers and the mark, in that write order;
  - once only;
  - Retry then claims attempt 2;
  - a unit that sticks: no mark until it is gone.
- plan.test.ts: "final review I-1: a select or report that started …", which covers:
  - select and report fail once;
  - batch A attempt 2, with its request done and only a start mark, keeps running and then ends done.
- evolve16-steps.test.ts, "final review I-1: a build start whose F2 request ended runs nothing":
  - F2 refused or done: stop 409, abandon 200;
  - a start at attempt 2 with only an attempt 1 F2: stop 409;
  - a pending F2: abandon still 409.
- The existing stop and close tests now insert the claimed F2 (helper `f2()`).
- coverage.test.ts: the step that is stopped (903) gets a claimed F2 row. This is test setup, not an allowlist line.

### I-2: select checks neither the pool nor the pins

**Where:** `evolve/runner/steps/select.ts`: imports +10, reasons +17..18, the checks +205..214, the pool +231..245.

**The checks run in screening's order, before anything is read:**
1. A raw schema that is not 2 still gives `notPlan`.
2. The stored rules parse (frozen form, else pinned, as screen.ts `governingStep` does). They must hash with `rulesSha256` to `s.rules.sha256`, else `SELECT_REASONS.rules`.
3. `checkPins(s.rules.codePins, root)` must be empty, else `SELECT_REASONS.pins`.

**The pool, after the current-set and run checks as before:**
- A build pool is read through `fx.stepPool(n)`, then `resolveBuildPool(rules, file)`. That compares poolSha256, poolCount and poolFileSha256 with the pinned version, and refuses an unpinned pool.
- A reserve pool now also needs `checkPool(...) === 'ok'`.
- Anything else gives `SELECT_REASONS.pool`.
- New fixed texts: `rules` "the rules hash differs from the stored version", `pins` "a code pin differs from the installed tree".

**Decision: an unreadable pinned file refuses (`pins`).** `checkPins` reports it as a mismatch, as screening does. The code pins are read from the installed tree, and a file that cannot be read there is not the tree that was pinned.

**A transient pool read at select waits (6a744f84, plan.ts `pending()` +464..470, text +91).** select is in-process and claimed with its start mark before it runs, so a refusal inside it spends an attempt. Before the F3 claim of a build-pool plan, the plan reads `fx.stepPool(n)` once. A `transient` throw (the M8 IO mark) is a wait: one log line a day, no claim, no start mark. A missing or torn file goes on to select, which refuses it as `pool`. A read that turns transient between this check and select's own read still refuses there; the window is one tick.

- Test: plan.test.ts "final review M8 at select". An IO throw: 3 ticks, nothing runs, no start mark, the request still pending. A torn file then: select runs once.

**Tests (select.test.ts):**
- The fixture now writes a real v3 pool file, its pins, `codePins(root)` and the true hash. The ids are the same as before.
- The Task 6 fixture test is still green: picked 3, confirmed 1, constant 9, plus015 as before.
- New test "final review I-2: selectPhase refuses …", one case each:
  - a stored hash of other rules;
  - a pinned module changed;
  - the pool file's bytes changed;
  - a task dropped;
  - a build pool that is not pinned.

  Each gives one event with the fixed reason and no count read; the rules and pins refusal comes before any run or set is read.

### I-3: a mid-build amendment gets the pool pinned under other rules

**Where:** `server/src/evolve-loop/steps.ts`:
- `poolFixedByBuild` and the `building` result, +217..231: true when a plan event with build `start` exists and the new rules' pool (`withoutPin`) differs from the current version's;
- `freezeRules`, +247 and +249: answers `{kind: 'building'}` and writes nothing;
- `requestFreeze`, +260 and +279..280: the same early answer;
- the route, +485: 409 `STEP_POOL_FIXED_TEXT` (+363..365), "The build has started, so the pool rules are fixed; other rules can still change until the pin.";
- the CLI `step-freeze` (`server/src/cli/evolve-missions.ts`, +1138..1139, docs at +152..153 and +195): maps it to `build_started`.

The binding check is in `freezeRules`, which the CLI freeze runs under the step row's lock. An F1 filed before the build starts is served by the tick after it starts, so a route-only check would miss it. The route check is the early 409. Amendments that leave the pool alone stay open until the pin, as S16-R2 says.

**Decision: the optional pin-time compare in plan.ts is not done.**
- plan.ts sees only the top rules version, so it could only compare whole-rules hashes. That would fail a finished build (hours of work and an attempt) over a non-pool amendment the spec still allows.
- A pool-only compare would need a new allow-listed summary key in the three contract copies, plus an F2 change.
- The CLI is the only writer of human versions; the trigger refuses anything after a runner version. So the CLI and route refusal closes the hole.

**Tests:**
- evolve16-steps.test.ts "final review I-3":
  - route: a pool change is fine before the start; after it, 409 with the fixed text and nothing filed; a non-pool change is filed.
  - store: `freezeRules` and `requestFreeze` answer `building`, and no version or F1 event is written; a reserve pool counts as another pool; a screening change is stored; another step's start mark does not count.
- evolve16-step-cli.test.ts: `step-freeze` gives exit 1 `build_started`, also with `by` (the owner's path through the runner); nothing is written, and a non-pool change is stored.
- tick.test.ts (runner): an F1 refused with `build_started` is refused with the fixed `TICK_REASONS.freezeRefused('build_started')`.

### M1: no wall-clock limit on the build unit

**Where:** `evolve/runner/steps/unit.ts` +27..34: `BUILD_RUNTIME_MAX_SEC = 86_400`, added as `--property=RuntimeMaxSec=86400` to the systemd-run argv (+68). This is the same `--property=` form as the existing two, equivalent to `-p`.

**Decision: 24 h, not the brief's 12 h fallback.** The step 16 design gives no wall bound. A bound can be derived from the earlier designs' build estimates and step 16's own rules:
- `web/docs/evolve/2026-12-04-step12-design.md` §6 (line 170): the task build takes 4 to 8 h for about 90 candidates, so at most about 5.3 min a candidate;
- `web/docs/evolve/2026-12-10-step15-design.md` (line 367): the trial build takes 3 to 4 h; `step15-report.md` (line 53): it had 54 candidates, so at most about 4.4 min;
- `web/docs/evolve/2026-12-11-step16-design.md` S16-R12 (line 417): step 16's maxCandidates is 200, so a build takes up to about 18 h.

These are design estimates, not host measurements. At this pace, 12 h could stop a healthy build and burn all three attempts in a file that cannot change after the freeze; 24 h leaves a margin.

The contract allows maxCandidates up to 400 (about 35 h at the same pace). A later step with rules above about 270 needs a larger limit; unit.ts can change once step 16 is ready.

A flip to 12 h touches the constant (`unit.ts` +34), the argv in `unit.test.ts`, the limit test (which asserts 24 h and > 200 × 5.4 min), the `plan.test.ts` systemd-run regex, and the fake host regex in `rehearse.ts` (+242).

A unit stopped by the limit gets SIGTERM, as `systemctl stop` sends it. F2 writes its end with `ok` false, so the phase fails as "the build ended without a pool". With no end it fails as "stopped without finishing". Both are existing paths.

**Tests:**
- unit.test.ts: the exact argv, and a new test: `BUILD_RUNTIME_MAX_SEC` is 24 h and above 200 × 5.4 min.
- The argv matchers in plan.test.ts and in rehearse.ts's fake host are updated. The rehearsal passed with them.

### M2: a stale `f2.lock` blocks every attempt

**Where:** `evolve/runner/steps/plan.ts` `pending()`, +454..456. Right after `buildUnitBusy` answers false, before the claim, the plan removes `<step dir>/f2.lock`. A removal that fails gives one log line a day and a Wait.

**Decision: the systemd fact, not pid inspection.**
- KillMode=mixed kills the unit's whole cgroup when the unit ends, so no unit-run F2 survives an inactive unit. "No build unit on the host" therefore proves the lock is stale.
- Reading `/proc/<pid>/cmdline` in the pinned f2-build.ts would rest on parsing a command line, and would add host-specific test fakes.
- Only a hand-run `step run F2 build --step` outside a unit could be cut. That is root misuse, and the usage says the form is run as a unit by the runner.

**Test:** plan.test.ts "final review M2". While another unit is busy, the lock stays. Once it is free, the lock is removed and the unit starts.

### M8: a transient read error fails a batch

**Where:**
- `evolve/runner/effects.ts` `stepPool`: an IO error now throws its fixed text with `transient: true`. A missing file still answers null, and a file that is not JSON still throws unmarked.
- `effects.ts` +2257..2258; the contract is documented at `evolve/runner/bench.ts` +248..249.
- `evolve/runner/screen.ts` `readStepPool`, +174..181: a `transient` throw becomes a thrown fixed text (`POOL_READ_WAIT`). Every caller already reads a throw as a wait: `screeningStep` answers none with the "unread" line, and plan.ts `advance()` waits a tick around batchStatus. No type changed.
- Anything unmarked (not JSON, missing) and every hash or count mismatch still refuses `pool`.

**Tests:**
- screen16.test.ts "final review M8": an IO throw makes `screeningState` reject; `screeningStep` answers none with no event and no run; `batchStatus` rejects; the next good read runs. An unmarked throw (not JSON) refuses in both.
- bench.test.ts: the real `stepPool` marks EISDIR as transient and the torn file not.

### Task 4 minor 1: the screening source comes from poolFile's presence

**Where:** `evolve/runner/screen.ts`:
- `readState` returns an internal `build` flag from the governing rules (+341..348). The exported `ScreeningState` is unchanged, so screen16:160 `deepEqual` holds.
- `step()` takes `source: build ? 'pool' : 'reserve'` (+528).
- A build step without a pool file gets the `pool` refusal event (+506..514). This cannot happen today: readStepPool refuses first.
- `readStepPool` returns the pinned `poolFileSha256`, not the read one (+185..187). resolveBuildPool has checked that the two are equal.

**Test:** screen16.test.ts "Task 4 minor": the state's poolFile is the pin, the run never reads the reserve, and the run re-reads the pool file to check it against the hash it was given.

### Task 8 minor: NaN date compare

**Where:** `evolve/runner/steps/plan.ts` `stop()`, +337..342. The build's end wins only when both times parse and end ≤ filed. A time that does not parse means the owner's stop wins.

**Test:** plan.test.ts "final review (Task 8 minor)". A stop with an unparseable time against an ok end gives: failed, "stopped by the owner", nothing pinned.

### M3: install.sh does not refuse while a build unit runs

**Where:**
- `evolve/install-lib.sh`: `build_unit_running` (+269..279; header doc +49..51). It runs `systemctl list-units --state=active,activating,deactivating --plain --no-legend 'axion-step*-f2-*'`. Rows, or systemctl failing (fail closed), give rc 0 with a fixed reason; otherwise rc 1.
- `--no-legend` matters: without it, bare `list-units` prints a legend even when nothing matches.
- `evolve/install.sh` +32..33 (header +7..8): `if why=$(build_unit_running); then echo "install: refused: $why" >&2; exit 2; fi`, before anything changes, in the style of `guard_deploying`. The header text is updated too.

**Test:** evolve/guard/install-lib.test.ts. The fake systemctl now answers `list-units` (glob, states, and a legend only without `--no-legend`; `listFails`). The new test covers:
- active, activating and deactivating: busy;
- none, an inactive one, or another unit: free;
- a failing list: busy;
- install.sh's exact line, placed before `retire_native_units`.

### M5: a refused draft publish starves the plan

**Where:** `evolve/runner/steps/tick.ts` +90 (the text) and +221..231. When the publish is refused, or throws (caught now, with one fixed log line a day, `TEXTS.publishFailed`), planTick runs in that tick, and its answer is the tick's. Unphased requests still wait for that tick, which keeps step 15's review M7 rule.

**Test:** tick.test.ts "final review M5". For both a refused and a throwing publish, a pending `stop` is served by planTick in the same tick, and the unphased F5 does not run.

### M6: the page hides a filed Retry

**Contract:** `StepRequestDto` gets optional `phase` and `attempt` (`shared/contracts/src/evolve-steps.ts` +126..127). The server fills them for plan requests only, and leaves them absent (not null) otherwise (steps.ts +154 and +175..177). The validator gets `opt(...)` for both. No allowlist was touched; coverage, inventory, c65 and c66 pass, so the optional nodes are exercised by a real response.

**Web: `web/src/features/evolution/StepPhases.tsx` (+23..40, +84, +92, +132..133, +164, +195..197):**
- `retryWaiting(step)`: the failed phase has a pending or claimed request at a higher attempt.
- `RETRY_WAITING_TEXT`, a fixed text: "Retry filed. It waits for the runner (a build: the next UTC day or a free build unit)."
- `needsOwner` is false for an owner-retry step whose Retry is filed, so the list dot, the toolbar count and the card chip agree.
- The Retry button is disabled with that text.
- The strip says "Waiting on runner", with the hourglass icon.
- A status line `[data-retry-waiting]` shows the text.
- `web tsc` gives 0.

**Script: `web/scripts/api-evolve-steps.mjs`.** The stub's retry now does what the server does: the phase stays failed, and a pending request names the phase and the attempt. New checks:
- Retry is off and its title gives the text;
- the line shows, the strip says runner, and there is no chip, card attention or list dot;
- the runner then claims it, and the node runs as attempt 2.

**Server test:** evolve16-steps.test.ts "final review M6": a plan request carries phase and attempt; an F5 has neither key.

### M9: no test that the PINNED files exist

**Test:** `evolve/runner/steps/rules.test.ts` "final review M9", run against the real repository root. It checks that every PINNED path:
- is a file;
- is under `evolve/` (install.sh exports evolve/ only);
- is not in install.sh's `rm -f` list.

It also checks that `codePins(repo)` covers exactly PINNED and that `checkPins` is clean.

### Task 10 minor: rehearse.ts uses `resolve(raw)`

**Where:**
- `evolve/runner/steps/rehearse.ts`: new exported `rehearsalRoot(env)` (+92..100), which gives the checked real path, or null when refused.
- `main` (+143..146) uses it after the check and sets `process.env.AXION_GUARD_ROOT` to it before `runnerPaths`. So its own paths and the in-process defaults (plan, select, effects `stepPool`) all use the real path.

**Test:** rehearse.test.ts:
- a link to a fresh directory gives its realpath;
- a new root under it gives the real parent plus the name;
- a link to the forbidden root gives null;
- a non-e2e database gives null.

## Commands run, with counts (final state, `ede08aec`)

- **Runner:** `cd evolve/runner && node --test --experimental-strip-types *.test.ts steps/*.test.ts`: 1172 tests, 1171 pass, 0 fail, 1 skipped (the skip was there before).
- **Bench:** `cd evolve/bench && node --test --experimental-strip-types *.test.ts`: 87 pass, 0 fail.
- **Guard:** `cd evolve/guard && node --test --experimental-strip-types *.test.ts`: 321 pass, 0 fail.
- **tsc:** `npx tsc --noEmit` in server/ and in web/: both 0 errors (at 3a34f14a; nothing in server, web or shared changed after it).
- **Server** (the 14 files named in the brief, `--maxWorkers=4`, re-run at 6a744f84): 14 files, 209 tests, all pass. A grep of `server/test` for other tests that use a build start mark found only files in these 14 (evolve16-steps, evolve16-step-cli, evolve16-contract, evolve2-runner-bodies, evolve15-runner-copies, coverage).
  - The first run, before the coverage setup fix, had 2 failures in coverage.test.ts: the stop route answered 409 because the running build had no open F2.
- **Rehearsal:** `DATA_MODE=api ./scripts/api-e2e.sh api-evolve-step-rehearsal.mjs api-evolve-steps.mjs` from web/, with E2E_API_PORT=5872, E2E_WEB_PORT=5873 and E2E_DATABASE_URL on axion_e2e27 (credentials not printed). Results at ede08aec: rehearsal 54/54 PASS, Steps 106/106 PASS, exit 0.
  - The first run at ede08aec had rehearsal 54/54 but stopped the Steps script after its Run F5 check (a 15 s wait for `[data-freeze]`). The Steps script alone then passed 106/106, and the combined run again passed 54 + 106. Nothing in web changed after 3a34f14a, so this is a timing flake in an old check, not a fix-wave change.
  - An earlier run failed one new M6 check: the strip's label is styled, so a regex over the whole strip text missed it. The check now reads the value element; fixed in 3a34f14a.
- After the runs, ports 5872 and 5873 were free, and the `server/.env` symlink was removed (never committed).

## Concerns

1. **M1 is 24 h, not the brief's 12 h fallback.** It is derived from the step 12 and 15 design estimates and S16-R12's maxCandidates 200 (about 18 h at most). If the controller prefers 12 h, the flip list is in the M1 section, and it must happen before the freeze. The contract's cap of 400 candidates would need a larger limit in a later step.
6. **Select's transient pool read.** It waits only through the pre-claim read; a read that fails between that check and select's own read still spends the attempt (`pool`).
2. **The page's two-press Abandon during a stuck build.** Abandon files a stop first while the build node shows `running`, and that stop now answers 409 (not running) until the runner writes the I-1 failed mark (the next plan tick). After that, Abandon works. The runner clears it on its own, but only while the runner ticks. If the runner is down, the page's stop-first Abandon stays at 409 even though the server now allows the abandon directly. web is not pinned, so the page can be changed after the freeze (abandon without the stop when the build is not running).
3. **The I-3 runner-side pin compare was not added.** Reasons above. The protection rests on the CLI freeze and the route. A hand-written SQL version bypasses both; that is root misuse, as before.
4. **The M2 lock removal trusts systemd's answer.** An F2 started by hand outside a unit at the same moment would lose its lock. The usage reserves the `--step` form for the runner's unit.
5. **Smoke RuntimeMaxSec on the host before the freeze.** systemd-run is faked in every test. The review's go-live recommendation 2 (a smoke run of the build unit on the host) should now include the RuntimeMaxSec property.
